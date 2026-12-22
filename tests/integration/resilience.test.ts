import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { add, boardId, converged, ids, openTab, rect, saved, sleep, until, type Tab } from './helpers';
import { DevServer } from './server';

const server = new DevServer();
const url = () => server.ws;
const tabs: Tab[] = [];
const open = (...args: Parameters<typeof openTab> extends [unknown, ...infer R] ? R : never) => {
  const tab = openTab(url, ...args);
  tabs.push(tab);
  return tab;
};

beforeAll(() => server.start());
afterEach(async () => {
  await Promise.all(tabs.splice(0).map((t) => t.board.destroy()));
});
afterAll(() => server.dispose());

describe('live sync over a real server', () => {
  it('shares shapes, peers, cursors and drafts; another board sees nothing', async () => {
    const id = boardId();
    const a = open(id, { name: 'Ada' });
    const b = open(id, { name: 'Bo' });
    const other = open(boardId());
    await saved(a, b, other);
    await until(() => expect(a.board.getPeers().map((p) => p.name)).toEqual(['Bo']));
    await until(() => expect(b.board.getPeers().map((p) => p.name)).toEqual(['Ada']));

    const points = Array.from({ length: 900 }, (_, i) => [i, i, 0.5]).flat();
    a.board.setPresence({ cursor: [3, 4], draft: { id: 'd1', kind: 'stroke', color: 'red', size: 'm', points } });
    await until(() => expect(b.board.getPeers()[0]!.draft?.points).toEqual(points));
    expect(b.board.getPeers()[0]!.cursor).toEqual([3, 4]);

    a.board.setIdentity({ name: 'Ada L', color: 'green' });
    await until(() => expect(b.board.getPeers()[0]).toMatchObject({ name: 'Ada L', color: 'green' }));

    add(a.board);
    add(b.board, rect(10));
    await converged(a, b);
    expect(a.board.getShapes()).toHaveLength(2);
    expect(other.board.getShapes()).toHaveLength(0);
    expect(other.board.getPeers()).toEqual([]);

    await b.board.destroy();
    await until(() => expect(a.board.getPeers()).toEqual([]));
  });

  it('a client joining mid-stroke ignores a draft it cannot complete, then gets it whole', async () => {
    const id = boardId();
    const a = open(id);
    const b = open(id);
    await saved(a, b);
    await until(() => expect(a.board.getPeers()).toHaveLength(1));
    const points = [0, 0, 0.5];
    const draw = () =>
      a.board.setPresence({ cursor: null, draft: { id: 'd', kind: 'stroke', color: 'ink', size: 's', points } });
    draw();
    await until(() => expect(b.board.getPeers()[0]?.draft?.points).toEqual(points));
    const c = open(id);
    await saved(c);
    points.push(1, 1, 0.5);
    draw();
    // The newcomer's arrival makes the sender start the draft over.
    await until(() => expect(c.board.getPeers().map((p) => p.draft?.points)).toContainEqual(points));
  });
});

describe('disconnects', () => {
  it('both edit while one is disconnected; after reconnect nothing is missing', async () => {
    const id = boardId();
    const a = open(id);
    const b = open(id);
    await saved(a, b);
    const shared = add(a.board);
    await converged(a, b);

    a.net.cut();
    await until(() => expect(a.board.getStatus().state).toBe('offline'));
    const fromA = add(a.board, rect(1));
    a.board.updateShape(shared, { color: 'red' });
    const fromB = add(b.board, rect(2));
    b.board.updateShape(shared, { size: 'l' });
    await sleep(100);
    expect(b.board.getShapes().map((s) => s.id)).not.toContain(fromA);

    a.net.restore();
    await saved(a, b);
    await converged(a, b);
    expect(ids(a)).toEqual([shared, fromA, fromB].sort());
    expect(b.board.getShapes().find((s) => s.id === shared)).toMatchObject({ color: 'red', size: 'l' });
  });

  it('offline edits survive a reload and reach the server', async () => {
    const id = boardId();
    const first = open(id, { persist: true });
    await saved(first);
    const before = add(first.board);
    await saved(first);
    first.net.cut();
    await until(() => expect(first.board.getStatus().state).toBe('offline'));
    const offline = add(first.board, rect(1));
    await first.board.destroy();

    // Same IndexedDB, still offline: the edits are there.
    const second = open(id, { persist: true, storageName: first.storageName });
    await second.board.whenLoaded;
    expect(ids(second)).toEqual([before, offline].sort());
    await saved(second);

    const witness = open(id);
    await saved(witness);
    expect(ids(witness)).toEqual([before, offline].sort());
  });

  it('a server restart during editing loses no acknowledged edit', async () => {
    const id = boardId();
    const a = open(id);
    await saved(a);

    const made: string[] = [];
    const acknowledged = new Set<string>();
    a.board.subscribeStatus(() => {
      if (a.board.getStatus().state === 'saved') for (const s of made) acknowledged.add(s);
    });
    for (let i = 0; i < 15; i++) {
      made.push(add(a.board, rect(i)));
      await sleep(15);
    }
    await until(() => expect(acknowledged.size).toBeGreaterThan(0));
    // Kill without warning, mid-edit.
    await server.stop('SIGKILL');
    await until(() => expect(a.board.getStatus().state).toBe('offline'));
    const confirmed = [...acknowledged];
    add(a.board, rect(100));
    await a.board.destroy();
    await server.start();

    // A client with no local storage sees only what the server kept.
    const fresh = open(id);
    await saved(fresh);
    expect(ids(fresh)).toEqual(expect.arrayContaining(confirmed));
    expect(confirmed.length).toBeGreaterThan(0);
  });

  it('after a server restart the same client reconnects and delivers the rest', async () => {
    const id = boardId();
    const a = open(id);
    await saved(a);
    add(a.board);
    await saved(a);
    await server.stop('SIGKILL');
    await until(() => expect(a.board.getStatus().state).toBe('offline'));
    add(a.board, rect(1));
    await server.start();
    await saved(a);
    const fresh = open(id);
    await saved(fresh);
    expect(ids(fresh)).toEqual(ids(a));
    expect(ids(a)).toHaveLength(2);
  });
});
