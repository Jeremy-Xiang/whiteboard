import { encodeStep2, encodeUpdate } from '@whiteboard/protocol';
import { evictDurableObject, runDurableObjectAlarm } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { RawClient, board, connect, inRoom, roomFor, rowCounts, sleep, until } from './helpers';

describe('sync', () => {
  it('two clients converge and another board receives nothing', async () => {
    const id = board();
    const a = await RawClient.open(id, 'a');
    const b = await RawClient.open(id, 'b');
    const other = await RawClient.open(board(), 'c');
    const otherUpdates = other.updates;

    a.set('x', 1);
    b.set('y', 2);
    await until(() => expect([a.content(), b.content()]).toEqual([{ x: 1, y: 2 }, { x: 1, y: 2 }]));
    await sleep(50);
    expect(other.content()).toEqual({});
    expect(other.updates).toBe(otherUpdates);
    expect(other.ofType('peer-join')).toEqual([]);
  });

  it('gives a new client the full board after eviction', async () => {
    const id = board();
    const a = await RawClient.open(id);
    a.set('x', 1);
    a.set('y', 'two');
    a.doc.getMap('shapes').delete('x');
    await until(() => expect(a.acks).toBe(4));
    await evictDurableObject(roomFor(id));

    const late = await RawClient.open(id);
    expect(late.content()).toEqual({ y: 'two' });
  });
});

describe('storage', () => {
  it('writes one row per change and none for a sync that changes nothing', async () => {
    const id = board();
    const a = await RawClient.open(id);
    expect(await rowCounts(id)).toEqual({ log: 0, snapshot: 0 });
    a.set('x', 1);
    await until(() => expect(a.acks).toBe(2));
    a.ws.send(encodeStep2(a.doc, new Uint8Array([0])));
    await until(() => expect(a.acks).toBe(3));
    expect(await rowCounts(id)).toEqual({ log: 1, snapshot: 0 });
  });

  it('compaction preserves the document exactly', async () => {
    const id = board();
    const a = await RawClient.open(id);
    for (let i = 0; i < 6; i++) a.set(`k${i}`, new Y.Map([['pos', [i, i]]]));
    a.doc.getMap('shapes').delete('k0');
    await until(() => expect(a.acks).toBe(8));

    const decoded = (room: any) => room.load().doc.getMap('shapes').toJSON();
    const before = await inRoom(id, decoded);
    await inRoom(id, (room) => room.compact());
    expect(await rowCounts(id)).toEqual({ log: 0, snapshot: 1 });
    await evictDurableObject(roomFor(id));
    expect(await inRoom(id, decoded)).toEqual(before);
    expect(before).toEqual(a.content());

    // Later changes land in the log on top of the snapshot.
    const b = await RawClient.open(id);
    b.set('after', true);
    await until(() => expect(b.acks).toBe(2));
    expect(await rowCounts(id)).toEqual({ log: 1, snapshot: 1 });
    await evictDurableObject(roomFor(id));
    expect((await RawClient.open(id)).content()).toEqual({ ...before, after: true });
  });

  it('compacts by itself past the row threshold', async () => {
    const id = board();
    const a = await RawClient.open(id);
    await inRoom(id, (room) => (room.compactRows = 3));
    for (let i = 0; i < 4; i++) a.set(`k${i}`, i);
    await until(() => expect(a.acks).toBe(5));
    expect(await rowCounts(id)).toEqual({ log: 1, snapshot: 1 });
  });

  it('splits a large document into chunks of at most 1 MiB', async () => {
    const id = board();
    const a = await RawClient.open(id);
    a.set('big', 'x'.repeat(1.5 * 1024 * 1024));
    await until(() => expect(a.acks).toBe(2));
    expect(await rowCounts(id)).toEqual({ log: 0, snapshot: 2 });
    const sizes = await inRoom(id, (_r, state) =>
      state.storage.sql.exec<{ n: number }>('SELECT length(data) AS n FROM snapshot').toArray().map((r) => r.n),
    );
    expect(Math.max(...sizes)).toBeLessThanOrEqual(1024 * 1024);
    await evictDurableObject(roomFor(id));
    expect((await RawClient.open(id)).content()).toEqual(a.content());
  });

  it('keeps the log when compaction fails part way', async () => {
    const id = board();
    const a = await RawClient.open(id);
    a.set('x', 1);
    a.set('y', 2);
    await until(() => expect(a.acks).toBe(3));
    await inRoom(id, (room, state) => {
      const sql = state.storage.sql;
      const exec = sql.exec.bind(sql);
      sql.exec = ((query: string, ...args: any[]) => {
        if (query === 'DELETE FROM log') throw new Error('injected');
        return exec(query, ...args);
      }) as typeof sql.exec;
      expect(() => room.compact()).toThrow('injected');
      sql.exec = exec;
    });
    expect(await rowCounts(id)).toEqual({ log: 2, snapshot: 0 });
  });

  it('does not acknowledge or relay a change it could not store', async () => {
    const id = board();
    const a = await RawClient.open(id);
    const b = await RawClient.open(id);
    await inRoom(id, (room) => {
      room.persist = () => {
        throw new Error('storage full');
      };
    });
    a.set('x', 1);
    await until(() => expect(a.closed).toBe(1011));
    expect(a.acks).toBe(1);
    await sleep(30);
    expect(b.content()).toEqual({});
    await evictDurableObject(roomFor(id));
    expect((await RawClient.open(id)).content()).toEqual({});
  });

  it('deletes an idle board when the alarm fires, but not a connected one', async () => {
    const id = board();
    const a = await RawClient.open(id);
    a.set('x', 1);
    await until(() => expect(a.acks).toBe(2));
    expect(await runDurableObjectAlarm(roomFor(id))).toBe(true);
    expect((await rowCounts(id)).log).toBe(1);

    a.close();
    await until(() => expect(a.closed).not.toBeNull());
    const alarm = await inRoom(id, (_r, state) => state.storage.getAlarm());
    expect(alarm! - Date.now()).toBeGreaterThan(29 * 24 * 3600 * 1000);
    expect(await runDurableObjectAlarm(roomFor(id))).toBe(true);
    expect(await rowCounts(id)).toEqual({ log: 0, snapshot: 0 });
  });
});

describe('presence', () => {
  it('relays presence and drafts, stores nothing, and announces join and leave', async () => {
    const id = board();
    const a = await RawClient.open(id, 'Ada');
    const b = await RawClient.open(id, 'Bo');
    await until(() => expect(a.ofType('peer-join')).toHaveLength(1));
    expect(b.ofType('welcome')[0]!.peers).toEqual([expect.objectContaining({ name: 'Ada' })]);

    const draft = { id: 'd1', kind: 'stroke', color: 'red', size: 'm', from: 0, points: [1, 2, 0.5] };
    a.send({ t: 'presence', cursor: [1, 2], draft });
    const peerId = a.ofType('welcome')[0]!.peerId;
    await until(() => expect(b.ofType('presence')).toEqual([{ t: 'presence', peerId, cursor: [1, 2], draft }]));
    expect(a.ofType('presence')).toEqual([]);
    expect(await rowCounts(id)).toEqual({ log: 0, snapshot: 0 });

    a.close();
    await until(() => expect(b.ofType('peer-leave')).toEqual([{ t: 'peer-leave', peerId }]));
  });
});

describe('acknowledgement', () => {
  it('counts step 2 and update frames only', async () => {
    const id = board();
    const a = await RawClient.open(id);
    expect(a.ofType('ack')).toEqual([{ t: 'ack', n: 1 }]); // the handshake's step 2
    a.send({ t: 'hello', name: 'a', color: 'ink' });
    a.ws.send(encodeUpdate(Y.encodeStateAsUpdate(a.doc)));
    await until(() => expect(a.acks).toBe(2));
  });

  it('is sent only after the change is stored', async () => {
    const id = board();
    const a = await RawClient.open(id);
    await inRoom(id, (room) => {
      const persist = room.persist.bind(room);
      const send = room.send.bind(room);
      room.events = [];
      room.persist = (u: Uint8Array) => (persist(u), room.events.push('stored'));
      room.send = (ws: WebSocket, m: { t: string }) => (room.events.push(m.t), send(ws, m));
    });
    a.set('x', 1);
    await until(() => expect(a.acks).toBe(2));
    expect(await inRoom(id, (room) => room.events)).toEqual(['stored', 'ack']);
  });
});

describe('refusals', () => {
  async function closeOf(response: Response) {
    expect(response.status).toBe(101);
    const ws = response.webSocket!;
    const closed = new Promise<number>((resolve) => ws.addEventListener('close', (e) => resolve(e.code)));
    ws.accept();
    return closed;
  }

  it('closes a bad board ID with 4000', async () => {
    expect(await closeOf(await connect('short'))).toBe(4000);
    expect(await closeOf(await connect(`${'a'.repeat(21)}!`))).toBe(4000);
  });

  it('closes a wrong version with 4001', async () => {
    expect(await closeOf(await connect(board(), { query: '?v=2' }))).toBe(4001);
    expect(await closeOf(await connect(board(), { query: '' }))).toBe(4001);
  });

  it('rejects a wrong or missing origin with 403 and a plain request with 426', async () => {
    expect((await connect(board(), { origin: 'https://evil.example' })).status).toBe(403);
    expect((await connect(board(), { origin: null })).status).toBe(403);
    const { exports } = await import('cloudflare:workers');
    expect((await exports.default.fetch(`https://example.com/api/boards/${board()}/ws?v=1`)).status).toBe(426);
  });

  it.each<[string, string | Uint8Array]>([
    ['text that is not JSON', 'hello'],
    ['an unknown message', '{"t":"nope"}'],
    ['an unknown binary type', new Uint8Array([9, 0])],
    ['a truncated frame', new Uint8Array([2, 50, 1])],
    ['a garbage update', encodeUpdate(new Uint8Array([255, 255, 255, 255, 255]))],
    ['a garbage state vector', new Uint8Array([0, 2, 200, 200])],
  ])('closes only the sender on %s', async (_label, frame) => {
    const id = board();
    const good = await RawClient.open(id);
    const bad = await RawClient.open(id);
    bad.ws.send(frame);
    await until(() => expect(bad.closed).toBe(4000));
    good.set('still', 'works');
    await until(() => expect(good.acks).toBe(2));
    expect((await RawClient.open(id)).content()).toEqual({ still: 'works' });
  });

  it('refuses an update that depends on content it does not have', async () => {
    const id = board();
    const a = await RawClient.open(id);
    const source = new Y.Doc();
    const updates: Uint8Array[] = [];
    source.on('update', (u: Uint8Array) => updates.push(u));
    source.getMap('shapes').set('a', 1);
    source.getMap('shapes').set('b', 2);
    a.ws.send(encodeUpdate(updates[1]!));
    await until(() => expect(a.closed).toBe(4000));
    expect((await RawClient.open(id)).content()).toEqual({});
  });
});
