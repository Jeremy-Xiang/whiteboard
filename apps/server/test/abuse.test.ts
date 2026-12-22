import { LIMITS, encodeStep1, encodeUpdate, validateShape } from '@whiteboard/protocol';
import { evictDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { RawClient, board, roomFor, sleep, until } from './helpers';

const MAX = LIMITS.maxStrokePoints;

const stroke = (points: number) =>
  new Y.Map<unknown>(
    Object.entries({
      kind: 'stroke',
      pos: [0, 0],
      color: 'ink',
      size: 'm',
      z: 1,
      points: Array.from({ length: points * 3 }, (_, i) => (i % 100) + 0.5),
    }),
  );

const ids = (c: RawClient) => Object.keys(c.content()).sort();

describe('stroke point limit', () => {
  it('removes a 3,000-point stroke from every copy, the sender included, and keeps the socket', async () => {
    const id = board();
    const a = await RawClient.open(id, 'a');
    const b = await RawClient.open(id, 'b');
    // One change carrying a good stroke and a bad one: only the bad one goes.
    a.doc.transact(() => {
      a.set('good', stroke(MAX));
      a.set('bad', stroke(3000));
    });
    await until(() => expect(ids(a)).toEqual(['good']));
    await until(() => expect(ids(b)).toEqual(['good']));
    expect(validateShape('good', a.content().good)).not.toBeNull();

    // Nothing is out of step: later changes flow both ways on the same sockets.
    a.set('after', 1);
    b.set('reply', 2);
    await until(() => expect(ids(a)).toEqual(['after', 'good', 'reply']));
    await until(() => expect(ids(b)).toEqual(['after', 'good', 'reply']));
    expect(a.closed).toBeNull();

    await evictDurableObject(roomFor(id));
    const late = await RawClient.open(id);
    expect(ids(late)).toEqual(['after', 'good', 'reply']);
    expect(Y.encodeStateAsUpdate(late.doc).byteLength).toBeLessThan(Y.encodeStateAsUpdate(a.doc).byteLength + 1024);
  });

  it('removes a stroke that grows past the limit after it was stored', async () => {
    const id = board();
    const a = await RawClient.open(id);
    a.set('s', stroke(10));
    await until(() => expect(a.acks).toBe(2));
    a.doc.getMap<Y.Map<unknown>>('shapes').get('s')!.set('points', Array((MAX + 1) * 3).fill(1));
    await until(() => expect(ids(a)).toEqual([]));
    expect(ids(await RawClient.open(id))).toEqual([]);
  });

  it('does not resurrect the stroke when its sender sends everything again', async () => {
    const id = board();
    const a = await RawClient.open(id);
    a.set('bad', stroke(3000));
    const everything = Y.encodeStateAsUpdate(a.doc);
    await until(() => expect(ids(a)).toEqual([]));
    a.ws.send(encodeUpdate(everything));
    await until(() => expect(a.acks).toBe(3));
    expect(ids(await RawClient.open(id))).toEqual([]);
  });
});

describe('presence rate', () => {
  const move = (i: number) => ({ t: 'presence', cursor: [i, 0], draft: null });

  it('drops presence past the burst without closing the sender', async () => {
    const id = board();
    const a = await RawClient.open(id, 'a');
    const b = await RawClient.open(id, 'b');
    // Two clumps under two seconds apart stay inside the general limit but not this one.
    for (let i = 0; i < 50; i++) a.send(move(i));
    await sleep(1800);
    for (let i = 50; i < 100; i++) a.send(move(i));
    await sleep(200);
    const relayed = b.ofType('presence').length;
    expect(relayed).toBeGreaterThanOrEqual(LIMITS.serverPresenceBurst);
    expect(relayed).toBeLessThan(95);
    expect(a.closed).toBeNull();
    // Document changes are unaffected.
    a.set('x', 1);
    await until(() => expect(b.content()).toEqual({ x: 1 }));
  });

  it('relays a hello only when the name or color changes', async () => {
    const id = board();
    const b = await RawClient.open(id, 'b');
    const a = await RawClient.open(id, 'a');
    for (let i = 0; i < 10; i++) a.send({ t: 'hello', name: 'a', color: 'ink' });
    a.send({ t: 'hello', name: 'a', color: 'red' });
    await until(() => expect(b.ofType('peer-join').at(-1)?.color).toBe('red'));
    expect(b.ofType('peer-join')).toHaveLength(2);
  });
});

describe('state requests', () => {
  it('closes a socket that keeps asking for the whole board with 4002', async () => {
    const a = await RawClient.open(board());
    for (let i = 0; i < LIMITS.serverStateRequestBurst + 1; i++) a.ws.send(encodeStep1(new Y.Doc()));
    await until(() => expect(a.closed).toBe(4002));
  });
});

describe('malformed input', () => {
  it.each<[string, string | Uint8Array]>([
    ['text that is not JSON', '{'],
    ['deeply nested JSON', '['.repeat(8000)],
    ['an empty binary frame', new Uint8Array()],
    ['an update that claims more bytes than it has', new Uint8Array([0, 2, 0xff, 0xff, 0xff, 0xff, 0x0f])],
    ['an update with a huge client count', new Uint8Array([0, 2, 5, 0xff, 0xff, 0xff, 0xff, 0x0f])],
  ])('closes only the sender on %s', async (_label, frame) => {
    const id = board();
    const other = await RawClient.open(id);
    const a = await RawClient.open(id);
    a.ws.send(frame);
    await until(() => expect(a.closed).toBe(4000));
    other.set('still', 1);
    await until(() => expect(other.acks).toBe(2));
    expect(other.closed).toBeNull();
  });
});
