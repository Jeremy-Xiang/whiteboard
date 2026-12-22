import { LIMITS, type Shape } from '@whiteboard/protocol';
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { createLink, openMemoryBoard, type MemoryBoard, type NewShape, type Status } from '../src';

const me = { name: 'Ada', color: 'blue' } as const;
const bo = { name: 'Bo', color: 'red' } as const;
const rect: NewShape = { kind: 'rect', pos: [0, 0], dim: [10, 10], color: 'ink', size: 'm' };

function add(board: MemoryBoard, shape: NewShape = rect): string {
  const result = board.addShape(shape);
  if (!result.ok) throw new Error(result.reason);
  return result.ids[0]!;
}

const byId = (board: MemoryBoard, id: string): Shape | undefined => board.getShapes().find((s) => s.id === id);

function pair() {
  const a = openMemoryBoard(me);
  const b = openMemoryBoard(bo);
  return { a, b, link: createLink(a, b) };
}

describe('guarantees (PRD section 4)', () => {
  it('1: concurrently added objects all survive', () => {
    const { a, b, link } = pair();
    link.disconnect();
    const x = add(a);
    const y = add(b);
    link.connect();
    expect(a.getShapes().map((s) => s.id).sort()).toEqual([x, y].sort());
    expect(b.getShapes()).toEqual(a.getShapes());
  });

  it('2: concurrent changes to different properties both survive', () => {
    const { a, b, link } = pair();
    const id = add(a);
    link.disconnect();
    a.updateShape(id, { color: 'green' });
    b.updateShape(id, { pos: [5, 6] });
    link.connect();
    for (const board of [a, b]) expect(byId(board, id)).toMatchObject({ color: 'green', pos: [5, 6] });
  });

  it('3: concurrent changes to one property converge to one of the two values', () => {
    const { a, b, link } = pair();
    const id = add(a);
    link.disconnect();
    a.updateShape(id, { pos: [1, 2] });
    b.updateShape(id, { pos: [3, 4] });
    link.connect();
    const winner = byId(a, id)!.pos;
    expect(byId(b, id)!.pos).toEqual(winner);
    expect([[1, 2], [3, 4]]).toContainEqual(winner);
  });

  it('4: delete beats a concurrent edit, in either order', () => {
    for (const editorIsA of [true, false]) {
      const { a, b, link } = pair();
      const id = add(a);
      link.disconnect();
      const [editor, deleter] = editorIsA ? [a, b] : [b, a];
      editor.updateShape(id, { color: 'red' });
      deleter.deleteShapes([id]);
      link.connect();
      expect(a.getShapes()).toEqual([]);
      expect(b.getShapes()).toEqual([]);
    }
  });

  it('5: offline edits merge on reconnect; nothing is replaced wholesale', () => {
    const { a, b, link } = pair();
    const shared = add(a);
    const doomed = add(a);
    link.disconnect();
    const fromA = add(a);
    a.deleteShapes([doomed]);
    const fromB = add(b);
    b.updateShape(shared, { size: 'l' });
    link.connect();
    for (const board of [a, b]) {
      expect(board.getShapes().map((s) => s.id).sort()).toEqual([shared, fromA, fromB].sort());
      expect(byId(board, shared)!.size).toBe('l');
    }
  });
});

describe('shape API', () => {
  it('stacks new shapes on top and notifies with a new array', () => {
    const board = openMemoryBoard(me);
    const seen = vi.fn();
    const off = board.subscribe(seen);
    const first = add(board);
    const before = board.getShapes();
    const second = add(board);
    expect(board.getShapes().map((s) => s.id)).toEqual([first, second]);
    expect(board.getShapes()).not.toBe(before);
    expect(seen).toHaveBeenCalledTimes(2);
    off();
    add(board);
    expect(seen).toHaveBeenCalledTimes(2);
  });

  it('refuses invalid input and duplicate IDs', () => {
    const board = openMemoryBoard(me);
    const id = add(board);
    expect(board.addShape({ ...rect, id })).toEqual({ ok: false, reason: 'invalid' });
    expect(board.addShape({ ...rect, pos: [NaN, 0] })).toEqual({ ok: false, reason: 'invalid' });
    expect(board.updateShape(id, { pos: [Infinity, 0] })).toBe(false);
    expect(board.updateShape('missing', { color: 'red' })).toBe(false);
    expect(board.getShapes()).toHaveLength(1);
  });

  it('skips invalid shapes written by someone else without crashing', () => {
    const board = openMemoryBoard(me);
    const shapes = board.doc.getMap('shapes');
    shapes.set('junk', new Y.Map([['kind', '<script>']]));
    shapes.set('text', 'not a map');
    add(board);
    expect(board.getShapes()).toHaveLength(1);
  });

  it('splits a long stroke without a gap', () => {
    const board = openMemoryBoard(me);
    const points = Array.from({ length: 4500 }, (_, i) => [i, i, 0.5]).flat();
    const result = board.addShape({ kind: 'stroke', pos: [0, 0], points, color: 'ink', size: 's' });
    expect(result.ok && result.ids.length).toBe(3);
    const pieces = board.getShapes() as readonly { points: number[] }[];
    expect(pieces.every((p) => p.points.length <= LIMITS.maxStrokePoints * 3)).toBe(true);
    expect(pieces[1]!.points.slice(0, 3)).toEqual(pieces[0]!.points.slice(-3));
    expect(pieces.at(-1)!.points.slice(-3)).toEqual(points.slice(-3));
  });

  it('undo and redo affect only local actions', () => {
    const { a, b } = pair();
    const mine = add(a);
    const theirs = add(b);
    a.undo();
    expect(a.getShapes().map((s) => s.id)).toEqual([theirs]);
    expect(b.getShapes().map((s) => s.id)).toEqual([theirs]);
    a.undo();
    expect(a.getShapes()).toHaveLength(1);
    a.redo();
    expect(a.getShapes().map((s) => s.id).sort()).toEqual([mine, theirs].sort());
  });

  it('one erase gesture is one undo step', () => {
    const board = openMemoryBoard(me);
    const ids = [add(board), add(board)];
    board.deleteShapes(ids);
    board.undo();
    expect(board.getShapes()).toHaveLength(2);
  });

  it('refuses new shapes at the soft size limit but still deletes', () => {
    const board = openMemoryBoard(me);
    const long: NewShape = {
      kind: 'stroke',
      pos: [0, 0],
      points: Array.from({ length: 6000 }, (_, i) => i + 0.25),
      color: 'ink',
      size: 's',
    };
    let result = board.addShape(long);
    let count = 0;
    while (result.ok && count++ < 200) result = board.addShape(long);
    expect(result).toEqual({ ok: false, reason: 'board-full' });
    expect(board.isFull()).toBe(true);
    const before = board.getShapes().length;
    board.deleteShapes(board.getShapes().slice(0, 5).map((s) => s.id));
    expect(board.getShapes()).toHaveLength(before - 5);
    expect(board.addShape(rect).ok).toBe(true);
  });
});

describe('fake peers and status', () => {
  it('scripts a peer', () => {
    const board = openMemoryBoard(me);
    const changes = vi.fn();
    board.subscribePeers(changes);
    const peer = board.addPeer(bo);
    peer.moveCursor([3, 4]);
    peer.setDraft({ id: 'd', kind: 'stroke', color: 'red', size: 'm', points: [1, 1, 0.5] });
    expect(board.getPeers()).toEqual([expect.objectContaining({ name: 'Bo', cursor: [3, 4] })]);
    expect(board.getPeers()[0]!.draft!.points).toEqual([1, 1, 0.5]);

    const added = peer.addShape(rect);
    expect(added.ok).toBe(true);
    expect(board.getShapes()).toHaveLength(1);
    expect(board.canUndo()).toBe(false);
    if (added.ok) {
      expect(peer.updateShape(added.ids[0]!, { color: 'green' })).toBe(true);
      expect(board.getShapes()[0]!.color).toBe('green');
      peer.deleteShapes(added.ids);
    }
    expect(board.getShapes()).toHaveLength(0);

    peer.leave();
    expect(board.getPeers()).toEqual([]);
    expect(changes.mock.calls.length).toBeGreaterThanOrEqual(4);
  });

  it('reports every status value and enforces read-only', () => {
    const board = openMemoryBoard(me);
    const id = add(board);
    const seen: Status['state'][] = [];
    board.subscribeStatus(() => seen.push(board.getStatus().state));
    for (const state of ['connecting', 'offline', 'syncing', 'saved'] as const) board.setStatus({ state });
    board.setStatus({ state: 'readOnly', reason: 'board-full' });
    expect(seen).toEqual(['connecting', 'offline', 'syncing', 'saved', 'readOnly']);
    expect(board.addShape(rect)).toEqual({ ok: false, reason: 'read-only' });
    expect(board.updateShape(id, { color: 'red' })).toBe(false);
    board.deleteShapes([id]);
    expect(board.getShapes()).toHaveLength(0);
  });
});
