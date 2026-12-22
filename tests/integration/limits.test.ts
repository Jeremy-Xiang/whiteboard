import { afterAll, beforeAll, expect, it } from 'vitest';
import * as Y from 'yjs';
import { add, boardId, converged, openTab, rect, saved, sleep, until, type Tab } from './helpers';
import { DevServer } from './server';

const server = new DevServer();
beforeAll(() => server.start());
afterAll(() => server.dispose());

it('an idle connected client sends only keepalive', async () => {
  const id = boardId();
  const tabs = [1, 2].map(() => openTab(() => server.ws, id, { keepaliveMs: 100, pongTimeoutMs: 1000 }));
  await saved(...tabs);
  await sleep(200);
  const marks = tabs.map((t) => t.net.sent.length);
  await sleep(600);
  tabs.forEach((tab, i) => {
    const idle = tab.net.sent.slice(marks[i]);
    expect(idle.length).toBeGreaterThan(2);
    expect(new Set(idle)).toEqual(new Set(['ping']));
    expect(tab.board.getStatus().state).toBe('saved');
  });
  await Promise.all(tabs.map((t) => t.board.destroy()));
});

it('a board that two offline clients overfill is refused, and recovers after a delete', async () => {
  const id = boardId();
  const tabs: Tab[] = [openTab(() => server.ws, id), openTab(() => server.ws, id)];
  const [a, b] = tabs as [Tab, Tab];
  await saved(a, b);
  a.net.cut();
  b.net.cut();
  await until(() => expect([a, b].map((t) => t.board.getStatus().state)).toEqual(['offline', 'offline']));

  // Each stays under its own 1.5 MiB limit; together they pass the server's 2 MiB.
  const big = {
    kind: 'stroke' as const,
    pos: [0, 0] as [number, number],
    points: Array.from({ length: 6000 }, (_, i) => i + 0.25),
    color: 'ink' as const,
    size: 's' as const,
  };
  const fill = (tab: Tab) => {
    const added: string[] = [];
    while (Y.encodeStateAsUpdate(tab.board.doc).byteLength < 1.2 * 1024 * 1024) added.push(add(tab.board, big));
    return added;
  };
  const fromA = fill(a);
  const fromB = fill(b);

  a.net.restore();
  await saved(a);
  b.net.restore();
  await until(() => expect(b.board.getStatus()).toEqual({ state: 'readOnly', reason: 'board-full' }));
  expect(b.board.addShape(rect())).toEqual({ ok: false, reason: 'read-only' });

  b.board.deleteShapes(fromB);
  await saved(b);
  await converged(a, b);
  expect(a.board.getShapes()).toHaveLength(fromA.length);
  await Promise.all(tabs.map((t) => t.board.destroy()));
});
