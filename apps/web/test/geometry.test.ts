import { openMemoryBoard, type Shape } from '@whiteboard/client';
import { describe, expect, it } from 'vitest';
import { constrain, draftToShape, hits, pick, toBoard, toScreen, zoomAt } from '../src/canvas/geometry';

const board = () => openMemoryBoard({ name: 'Test', color: 'ink' });
const base = { id: 'a', color: 'ink', size: 'm' } as const;

describe('camera', () => {
  for (const zoom of [0.5, 3]) {
    it(`maps screen to board and back at ${zoom}x`, () => {
      const camera = { x: 120, y: -40, zoom };
      const [x, y] = toScreen(camera, ...toBoard(camera, 33, 77));
      expect(x).toBeCloseTo(33);
      expect(y).toBeCloseTo(77);
    });
  }
  it('keeps the point under the pointer while zooming', () => {
    const camera = { x: 10, y: 20, zoom: 1 };
    const next = zoomAt(camera, 200, 100, 2.5);
    expect(toBoard(next, 200, 100)).toEqual(toBoard(camera, 200, 100));
  });
});

describe('drafts', () => {
  it('commits every kind as a valid shape', () => {
    const b = board();
    for (const kind of ['rect', 'ellipse', 'arrow'] as const) {
      expect(b.addShape(draftToShape({ ...base, id: kind, kind, points: [50, 60, 10, 20] })).ok).toBe(true);
    }
    expect(b.addShape(draftToShape({ ...base, id: 's', kind: 'stroke', points: [5, 5, 0.5, 8, 9, 0.7] })).ok).toBe(true);
    const rect = b.getShapes().find((s) => s.id === 'rect')!;
    expect(rect).toMatchObject({ pos: [10, 20], dim: [40, 40] });
    expect(b.getShapes().find((s) => s.id === 's')).toMatchObject({ pos: [5, 5], points: [0, 0, 0.5, 3, 4, 0.7] });
  });
});

describe('hit testing', () => {
  const rect: Shape = { ...base, kind: 'rect', pos: [0, 0], dim: [100, 100], z: 1 };
  it('hits the outline, not the middle, and select still grabs the middle', () => {
    expect(hits(rect, [0, 50], 2)).toBe(true);
    expect(hits(rect, [50, 50], 2)).toBe(false);
    expect(pick([rect], [50, 50], 2)).toBe(rect);
  });
  it('snaps with shift', () => {
    expect(constrain('rect', [0, 0], [10, -4])).toEqual([10, -10]);
    expect(constrain('arrow', [0, 0], [10, 1])[1]).toBeCloseTo(0);
  });
});

describe('undo', () => {
  it('leaves other people alone', () => {
    const b = board();
    const peer = b.addPeer({ name: 'Other', color: 'red' });
    peer.addShape({ kind: 'rect', color: 'red', size: 'm', pos: [0, 0], dim: [5, 5] });
    b.addShape({ kind: 'rect', color: 'ink', size: 'm', pos: [1, 1], dim: [5, 5] });
    b.undo();
    b.undo();
    expect(b.getShapes().map((s) => s.color)).toEqual(['red']);
  });
});
