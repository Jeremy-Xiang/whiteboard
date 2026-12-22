import { LIMITS, encodeUpdate } from '@whiteboard/protocol';
import { evictDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { RawClient, board, connect, inRoom, roomFor, rowCounts, sleep, until } from './helpers';

const errorOf = (c: RawClient) => c.ofType('error').at(-1);

describe('connections', () => {
  it(`refuses connection ${LIMITS.maxConnections + 1} with 4004, and admits one when a place frees up`, async () => {
    const id = board();
    const clients: RawClient[] = [];
    for (let i = 0; i < LIMITS.maxConnections; i++) clients.push(await RawClient.open(id));

    const refused = (await connect(id)).webSocket!;
    const code = new Promise<number>((resolve) => refused.addEventListener('close', (e) => resolve(e.code)));
    refused.accept();
    expect(await code).toBe(4004);

    clients[0]!.close();
    await until(() => expect(clients[0]!.closed).not.toBeNull());
    await RawClient.open(id);
  });
});

describe('message rate', () => {
  it('closes a socket that sends far more than the burst with 4002', async () => {
    const id = board();
    const a = await RawClient.open(id);
    const other = await RawClient.open(id);
    for (let i = 0; i < LIMITS.serverBurst * 2; i++) a.send({ t: 'presence', cursor: null, draft: null });
    await until(() => expect(a.closed).toBe(4002));
    expect(errorOf(a)).toMatchObject({ code: 4002 });
    expect(other.closed).toBeNull();
  });

  it('allows the burst', async () => {
    const a = await RawClient.open(board());
    // The handshake used two messages.
    for (let i = 0; i < LIMITS.serverBurst - 5; i++) a.send({ t: 'presence', cursor: null, draft: null });
    await sleep(100);
    expect(a.closed).toBeNull();
  });
});

describe('message size', () => {
  it.each<[string, string | Uint8Array]>([
    ['text over 16 KiB', JSON.stringify({ t: 'hello', name: 'a', color: 'ink', pad: 'x'.repeat(LIMITS.maxTextBytes) })],
    ['multi-byte text over 16 KiB', JSON.stringify({ t: 'x', pad: '€'.repeat(6000) })],
    ['binary over 3 MiB', new Uint8Array(LIMITS.maxBinaryBytes + 1)],
  ])('closes with 4005 on %s', async (_label, frame) => {
    const a = await RawClient.open(board());
    a.ws.send(frame);
    await until(() => expect(a.closed).toBe(4005));
  });
});

describe('board size', () => {
  const blob = (bytes: number) => 'x'.repeat(bytes);

  it('refuses growth past 2 MiB with 4003, keeps the board, and still allows deletes', async () => {
    const id = board();
    const a = await RawClient.open(id, 'a');
    const b = await RawClient.open(id, 'b');
    a.set('one', blob(900 * 1024));
    a.set('two', blob(900 * 1024));
    await until(() => expect(a.acks).toBe(3));

    b.set('three', blob(400 * 1024));
    await until(() => expect(b.closed).toBe(4003));
    expect(errorOf(b)).toMatchObject({ code: 4003 });

    // a was not sent the refused change, and can delete.
    await sleep(30);
    expect(Object.keys(a.content()).sort()).toEqual(['one', 'two']);
    a.doc.getMap('shapes').delete('one');
    await until(() => expect(a.acks).toBe(4));
    a.set('small', 1);
    await until(() => expect(a.acks).toBe(5));
    await evictDurableObject(roomFor(id));
    expect(Object.keys((await RawClient.open(id)).content()).sort()).toEqual(['small', 'two']);
  });

  it('accepts a change near the limit that does not grow the board', async () => {
    const id = board();
    const a = await RawClient.open(id);
    a.set('one', blob(1024 * 1024));
    a.set('two', blob(1000 * 1024));
    await until(() => expect(a.acks).toBe(3));
    // A repeat of content the server already has, as a reconnect can send.
    a.ws.send(encodeUpdate(Y.encodeStateAsUpdate(a.doc)));
    await until(() => expect(a.acks).toBe(4));
    expect(a.closed).toBeNull();
  });
});

describe('hibernation', () => {
  it('can be evicted with sockets open and resumes where it was', async () => {
    const id = board();
    const a = await RawClient.open(id, 'Ada');
    const b = await RawClient.open(id, 'Bo');
    a.set('before', 1);
    await until(() => expect(a.acks).toBe(2));

    await inRoom(id, (room) => (room.marker = true));
    await evictDurableObject(roomFor(id));

    // Keepalive is answered by the runtime, without running the object's handlers.
    await inRoom(id, (room) => {
      room.handled = 0;
      const handle = room.webSocketMessage.bind(room);
      room.webSocketMessage = (...args: unknown[]) => (room.handled++, handle(...args));
    });
    a.ws.send('ping');
    await until(() => expect(a.pongs).toBe(1));
    expect(await inRoom(id, (room) => room.handled)).toBe(0);
    await evictDurableObject(roomFor(id));

    a.set('after', 2);
    await until(() => expect(b.content()).toEqual({ before: 1, after: 2 }));
    await until(() => expect(a.ofType('ack').at(-1)?.n).toBe(3)); // the count carried over
    b.send({ t: 'presence', cursor: [1, 2], draft: null });
    await until(() => expect(a.ofType('presence')).toHaveLength(1));
    expect(await inRoom(id, (room) => room.marker)).toBeUndefined();
    expect(await rowCounts(id)).toEqual({ log: 2, snapshot: 0 });

    b.close();
    await until(() => expect(a.ofType('peer-leave')).toHaveLength(1));
  });
});
