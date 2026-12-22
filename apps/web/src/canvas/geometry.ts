import type { LocalDraft, NewShape } from '@whiteboard/client';
import type { Kind, PathShape, Shape, Vec2 } from '@whiteboard/protocol';
import { LINE_WIDTH, PEN_WIDTH } from '../theme';

/** screen = (board - [x, y]) * zoom */
export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 8;

export const toBoard = (c: Camera, sx: number, sy: number): Vec2 => [sx / c.zoom + c.x, sy / c.zoom + c.y];
export const toScreen = (c: Camera, x: number, y: number): Vec2 => [(x - c.x) * c.zoom, (y - c.y) * c.zoom];

/** Zooms about a screen point, which stays over the same board point. */
export function zoomAt(c: Camera, sx: number, sy: number, zoom: number): Camera {
  const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
  const [bx, by] = toBoard(c, sx, sy);
  return { x: bx - sx / next, y: by - sy / next, zoom: next };
}

export interface Box {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export function bounds(shape: Shape): Box {
  const [px, py] = shape.pos;
  const pad = shape.kind === 'stroke' ? PEN_WIDTH[shape.size] : LINE_WIDTH[shape.size] * 4;
  let x1 = 0;
  let y1 = 0;
  let x2 = 0;
  let y2 = 0;
  if ('dim' in shape) {
    [x2, y2] = shape.dim;
  } else {
    const step = shape.kind === 'stroke' ? 3 : 2;
    x1 = y1 = Infinity;
    x2 = y2 = -Infinity;
    for (let i = 0; i < shape.points.length; i += step) {
      x1 = Math.min(x1, shape.points[i]!);
      x2 = Math.max(x2, shape.points[i]!);
      y1 = Math.min(y1, shape.points[i + 1]!);
      y2 = Math.max(y2, shape.points[i + 1]!);
    }
  }
  return { x1: px + x1 - pad, y1: py + y1 - pad, x2: px + x2 + pad, y2: py + y2 + pad };
}

function segmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

/** True if the point is on the drawn line of the shape, within `slack` board units. */
export function hits(shape: Shape, [bx, by]: Vec2, slack: number): boolean {
  const x = bx - shape.pos[0];
  const y = by - shape.pos[1];
  const reach = slack + (shape.kind === 'stroke' ? PEN_WIDTH[shape.size] : LINE_WIDTH[shape.size]) / 2;
  if (shape.kind === 'rect') {
    const [w, h] = shape.dim;
    return (
      segmentDistance(x, y, 0, 0, w, 0) <= reach ||
      segmentDistance(x, y, w, 0, w, h) <= reach ||
      segmentDistance(x, y, w, h, 0, h) <= reach ||
      segmentDistance(x, y, 0, h, 0, 0) <= reach
    );
  }
  if (shape.kind === 'ellipse') {
    const rx = shape.dim[0] / 2;
    const ry = shape.dim[1] / 2;
    let previous: Vec2 = [2 * rx, ry];
    for (let i = 1; i <= 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      const next: Vec2 = [rx + rx * Math.cos(a), ry + ry * Math.sin(a)];
      if (segmentDistance(x, y, ...previous, ...next) <= reach) return true;
      previous = next;
    }
    return false;
  }
  const p = (shape as PathShape).points;
  if (shape.kind === 'arrow') return segmentDistance(x, y, p[0]!, p[1]!, p[2]!, p[3]!) <= reach;
  if (p.length === 3) return Math.hypot(x - p[0]!, y - p[1]!) <= reach;
  for (let i = 3; i < p.length; i += 3) {
    if (segmentDistance(x, y, p[i - 3]!, p[i - 2]!, p[i]!, p[i + 1]!) <= reach) return true;
  }
  return false;
}

/** Inside a closed shape, so select can grab it by its middle. */
export function contains(shape: Shape, [bx, by]: Vec2): boolean {
  if (shape.kind !== 'rect' && shape.kind !== 'ellipse') return false;
  const x = bx - shape.pos[0];
  const y = by - shape.pos[1];
  const [w, h] = shape.dim;
  if (shape.kind === 'rect') return x >= 0 && y >= 0 && x <= w && y <= h;
  return ((x - w / 2) / (w / 2)) ** 2 + ((y - h / 2) / (h / 2)) ** 2 <= 1;
}

/** Topmost shape at a point: lines first, then filled interiors. */
export function pick(shapes: readonly Shape[], point: Vec2, slack: number): Shape | null {
  for (let i = shapes.length - 1; i >= 0; i--) if (hits(shapes[i]!, point, slack)) return shapes[i]!;
  for (let i = shapes.length - 1; i >= 0; i--) if (contains(shapes[i]!, point)) return shapes[i]!;
  return null;
}

/** Holds Shift: squares, circles, and arrows in 45 degree steps. */
export function constrain(kind: Kind, [x1, y1]: Vec2, [x2, y2]: Vec2): Vec2 {
  if (kind === 'arrow') {
    const angle = Math.round(Math.atan2(y2 - y1, x2 - x1) / (Math.PI / 4)) * (Math.PI / 4);
    const length = Math.hypot(x2 - x1, y2 - y1);
    return [x1 + Math.cos(angle) * length, y1 + Math.sin(angle) * length];
  }
  const side = Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1));
  return [x1 + side * Math.sign(x2 - x1 || 1), y1 + side * Math.sign(y2 - y1 || 1)];
}

/** Turns a draft (board coordinates) into the shape that is committed. */
export function draftToShape(draft: LocalDraft): NewShape {
  const { id, color, size, kind, points } = draft;
  const base = { id, color, size };
  const x1 = points[0]!;
  const y1 = points[1]!;
  if (kind === 'stroke') {
    return { ...base, kind, pos: [x1, y1], points: points.map((v, i) => (i % 3 === 0 ? v - x1 : i % 3 === 1 ? v - y1 : v)) };
  }
  const x2 = points[2]!;
  const y2 = points[3]!;
  if (kind === 'arrow') return { ...base, kind, pos: [x1, y1], points: [0, 0, x2 - x1, y2 - y1] };
  return { ...base, kind, pos: [Math.min(x1, x2), Math.min(y1, y2)], dim: [Math.abs(x2 - x1), Math.abs(y2 - y1)] };
}
