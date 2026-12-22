import { encodeStep1, encodeStep2, newBoardId, type ServerMessage } from '@whiteboard/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { RemoteBoard, type Tuning } from '../src/board';
import type { NewShape, SocketLike } from '../src';

class FakeSocket implements SocketLike {
  binaryType = 'blob';
  readyState = 0;
  readonly sent: { at: number; data: string | Uint8Array }[] = [];
  onopen: SocketLike['onopen'] = null;
  onmessage: SocketLike['onmessage'] = null;
  onclose: SocketLike['onclose'] = null;
  onerror: SocketLike['onerror'] = null;
  readonly createdAt = Date.now();

  send(data: string | Uint8Array): void {
    this.sent.push({ at: Date.now(), data });
  }
  close(): void {
    this.readyState = 3;
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
  receive(data: ServerMessage | string | Uint8Array): void {
    const wire =
      data instanceof Uint8Array ? data.slice().buffer : typeof data === 'string' ? data : JSON.stringify(data);
    this.onmessage?.({ data: wire });
  }
  drop(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  /** Completes the handshake as an empty server would. */
  sync(): void {
    this.open();
    const server = new Y.Doc();
    this.receive(encodeStep1(server));
    this.receive(encodeStep2(server, Y.encodeStateVector(server)));
    this.receive({ t: 'ack', n: 1 });
  }
  texts(type?: string): any[] {
    return this.sent
      .filter((m) => typeof m.data === 'string' && m.data.startsWith('{'))
      .map((m) => ({ at: m.at, ...JSON.parse(m.data as string) }))
      .filter((m) => !type || m.t === type);
  }
  binaries() {
    return this.sent.filter((m) => typeof m.data !== 'string');
  }
}

const rect: NewShape = { kind: 'rect', pos: [0, 0], dim: [1, 1], color: 'ink', size: 's' };
const peer = { t: 'peer-join', peerId: 'p2', name: 'Bo', color: 'red' } as const;
let sockets: FakeSocket[] = [];
let boards: RemoteBoard[] = [];

async function open(tuning: Tuning = {}, id = newBoardId()) {
  const board = new RemoteBoard(
    id,
    { name: 'a', color: 'ink' },
    {
      serverUrl: 'ws://test',
      persist: false,
      random: () => 1, // no jitter unless a test asks for it
      createSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      ...tuning,
    },
  );
  boards.push(board);
  await vi.advanceTimersByTimeAsync(0);
  return board;
}
const last = () => sockets.at(-1)!;
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => vi.useFakeTimers());
afterEach(async () => {
  await Promise.all(boards.map((b) => b.destroy()));
  boards = [];
  sockets = [];
  vi.useRealTimers();
});

/** Time until the next connection attempt after the current socket closes. */
async function retryDelay(code = 1006) {
  const count = sockets.length;
  const from = Date.now();
  last().drop(code);
  await vi.advanceTimersToNextTimerAsync();
  expect(sockets).toHaveLength(count + 1);
  return Date.now() - from;
}

describe('status', () => {
  it('goes connecting, syncing, saved, then tracks acknowledgements', async () => {
    const board = await open();
    expect(board.getStatus()).toEqual({ state: 'connecting' });
    last().open();
    expect(board.getStatus()).toEqual({ state: 'syncing' });
    last().receive(encodeStep1(new Y.Doc()));
    last().receive(encodeStep2(new Y.Doc(), Y.encodeStateVector(new Y.Doc())));
    expect(board.getStatus()).toEqual({ state: 'syncing' });
    last().receive({ t: 'ack', n: 1 });
    expect(board.getStatus()).toEqual({ state: 'saved' });
    board.addShape(rect);
    expect(board.getStatus()).toEqual({ state: 'syncing' });
    last().receive({ t: 'ack', n: 2 });
    expect(board.getStatus()).toEqual({ state: 'saved' });
    last().drop(1006);
    expect(board.getStatus()).toEqual({ state: 'offline' });
  });
});

describe('reconnect', () => {
  it('backs off exponentially up to a cap', async () => {
    await open();
    const delays = [];
    for (let i = 0; i < 8; i++) delays.push(await retryDelay());
    expect(delays).toEqual([500, 1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  });

  it('adds jitter between half and the full delay', async () => {
    await open({ random: () => 0 });
    expect(await retryDelay()).toBe(250);
    expect(await retryDelay()).toBe(500);
  });

  it('starts over only after a connection that stayed synced', async () => {
    await open();
    await retryDelay();
    await retryDelay();
    last().sync();
    expect(await retryDelay(), 'synced only briefly').toBe(2000);
    last().sync();
    await tick(10_000);
    expect(await retryDelay()).toBe(500);
  });

  it('waits longer when rate limited and much longer when the room is full', async () => {
    const board = await open();
    expect(await retryDelay(4002)).toBe(5000);
    expect(board.getStatus()).toEqual({ state: 'offline', reason: 'rate-limited' });
    expect(await retryDelay(4004)).toBe(30_000);
    expect(board.getStatus()).toEqual({ state: 'offline', reason: 'room-full' });
    last().open();
    expect(board.getStatus()).toEqual({ state: 'syncing' });
  });

  it.each([
    [4001, 'unsupported-version'],
    [4003, 'board-full'],
    [4005, 'message-too-large'],
  ] as const)('does not retry after %i', async (code, reason) => {
    const board = await open();
    last().sync();
    last().drop(code);
    await tick(10 * 60_000);
    expect(sockets).toHaveLength(1);
    expect(board.getStatus()).toEqual({ state: 'readOnly', reason });
  });

  it('tries again on request after 4003, and after a local removal', async () => {
    const board = await open();
    last().sync();
    const added = board.addShape(rect);
    last().drop(4003);
    expect(board.addShape(rect)).toEqual({ ok: false, reason: 'read-only' });
    board.reconnect();
    expect(sockets).toHaveLength(2);
    last().drop(4003);
    if (added.ok) board.deleteShapes(added.ids);
    await tick(0);
    expect(sockets).toHaveLength(3);
  });

  it('never connects with a bad board ID', async () => {
    const board = await open({}, 'nope');
    board.reconnect();
    await tick(60_000);
    expect(sockets).toHaveLength(0);
    expect(board.getStatus()).toEqual({ state: 'readOnly', reason: 'bad-board-id' });
  });
});

describe('idle traffic', () => {
  it('sends nothing but keepalive pings, and reconnects if one goes unanswered', async () => {
    const board = await open();
    last().sync();
    last().receive(peer);
    const before = last().sent.length;
    for (let i = 0; i < 4; i++) {
      await tick(30_000);
      last().receive('pong');
    }
    expect(last().sent.slice(before).map((m) => m.data)).toEqual(['ping', 'ping', 'ping', 'ping']);
    await tick(30_000);
    await tick(10_000);
    expect(board.getStatus()).toEqual({ state: 'offline' });
  });

  it('sends no presence while alone, or when nothing changed', async () => {
    const board = await open();
    last().sync();
    board.setPresence({ cursor: [1, 1], draft: null });
    await tick(1000);
    expect(last().texts('presence')).toEqual([]);
    last().receive(peer);
    await tick(1000);
    expect(last().texts('presence')).toHaveLength(1);
    board.setPresence({ cursor: [1, 1], draft: null });
    await tick(1000);
    expect(last().texts('presence')).toHaveLength(1);
    last().receive({ t: 'peer-leave', peerId: 'p2' });
    board.setPresence({ cursor: [2, 2], draft: null });
    await tick(1000);
    expect(last().texts('presence')).toHaveLength(1);
  });
});

describe('outgoing rate', () => {
  it('sends presence at most 10 times per second, ending on the latest state', async () => {
    const board = await open();
    last().sync();
    last().receive(peer);
    for (let i = 0; i < 300; i++) {
      board.setPresence({ cursor: [i, i], draft: null });
      await tick(10);
    }
    await tick(500);
    const sent = last().texts('presence');
    expect(sent.length).toBeLessThanOrEqual(31);
    for (let i = 1; i < sent.length; i++) expect(sent[i].at - sent[i - 1].at).toBeGreaterThanOrEqual(100);
    expect(sent.at(-1).cursor).toEqual([299, 299]);
  });

  it('sends a long draft in batches that fit the text limit', async () => {
    const board = await open();
    last().sync();
    last().receive(peer);
    const points = Array.from({ length: 1500 }, (_, i) => [-(1e7 - i - 0.25), i + 0.25, 0.55]).flat();
    board.setPresence({ cursor: null, draft: { id: 'd', kind: 'stroke', color: 'ink', size: 's', points } });
    await tick(1000);
    const sent = last().texts('presence');
    expect(sent.map((m) => [m.draft.from, m.draft.points.length / 3])).toEqual([
      [0, 400],
      [400, 400],
      [800, 400],
      [1200, 300],
    ]);
    for (const m of last().sent) expect(m.data.length).toBeLessThan(16 * 1024);
    expect(sent.flatMap((m) => m.draft.points)).toEqual(points);
  });

  it('merges document changes to stay under the server rate limit', async () => {
    const board = await open();
    last().sync();
    const socket = last();
    for (let i = 0; i < 500; i++) board.addShape({ ...rect, pos: [i, 0] });
    await tick(5000);
    // Replay the server's token bucket over everything sent.
    let tokens = 60;
    let at = socket.sent[0]!.at;
    for (const message of socket.sent) {
      tokens = Math.min(60, tokens + ((message.at - at) / 1000) * 30) - 1;
      at = message.at;
      expect(tokens).toBeGreaterThanOrEqual(0);
    }
    expect(socket.binaries().length).toBeLessThan(100);
    const server = new Y.Doc();
    for (const { data } of socket.binaries()) {
      const bytes = data as Uint8Array;
      // [type, length..., payload]: only update frames carry shapes here.
      if (bytes[0] === 2) {
        let i = 1;
        while (bytes[i]! & 0x80) i++;
        Y.applyUpdate(server, bytes.slice(i + 1));
      }
    }
    expect(server.getMap('shapes').size).toBe(500);
  });
});
