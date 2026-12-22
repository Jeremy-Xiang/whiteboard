import {
  COLORS,
  KINDS,
  LIMITS,
  MAX_COORD,
  SHAPE_ID_RE,
  STROKE_SIZES,
  type Color,
  type Kind,
  type StrokeSize,
} from './constants';

export type Vec2 = [number, number];

interface BaseShape {
  id: string;
  pos: Vec2;
  color: Color;
  size: StrokeSize;
  z: number;
}

export interface BoxShape extends BaseShape {
  kind: 'rect' | 'ellipse';
  dim: Vec2;
}

export interface PathShape extends BaseShape {
  kind: 'stroke' | 'arrow';
  /** Relative to pos. stroke: x, y, pressure triples. arrow: x1, y1, x2, y2. */
  points: number[];
}

export type Shape = BoxShape | PathShape;

export const isCoord = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= MAX_COORD;

export const isVec2 = (v: unknown): v is Vec2 =>
  Array.isArray(v) && v.length === 2 && isCoord(v[0]) && isCoord(v[1]);

export const isKind = (v: unknown): v is Kind => (KINDS as readonly unknown[]).includes(v);
export const isColor = (v: unknown): v is Color => (COLORS as readonly unknown[]).includes(v);
export const isStrokeSize = (v: unknown): v is StrokeSize =>
  (STROKE_SIZES as readonly unknown[]).includes(v);

function isPoints(kind: 'stroke' | 'arrow', v: unknown): v is number[] {
  if (!Array.isArray(v)) return false;
  if (kind === 'arrow') {
    if (v.length !== 4) return false;
  } else if (v.length < 3 || v.length % 3 !== 0 || v.length > LIMITS.maxStrokePoints * 3) {
    return false;
  }
  return v.every(isCoord);
}

/**
 * Returns a clean copy of a shape, or null if anything is missing or invalid.
 * Document contents come from other clients and are untrusted.
 */
export function validateShape(id: string, raw: unknown): Shape | null {
  if (!SHAPE_ID_RE.test(id) || typeof raw !== 'object' || raw === null) return null;
  const { kind, pos, color, size, z, dim, points } = raw as Record<string, unknown>;
  if (!isKind(kind) || !isVec2(pos) || !isColor(color) || !isStrokeSize(size)) return null;
  if (typeof z !== 'number' || !Number.isFinite(z)) return null;
  const base = { id, pos: [pos[0], pos[1]] as Vec2, color, size, z };
  if (kind === 'rect' || kind === 'ellipse') {
    if (!isVec2(dim) || dim[0] < 0 || dim[1] < 0) return null;
    return { ...base, kind, dim: [dim[0], dim[1]] };
  }
  if (!isPoints(kind, points)) return null;
  return { ...base, kind, points: points.slice() };
}

/** Draw order: z, then ID, so ties resolve the same way everywhere. */
export const compareShapes = (a: Shape, b: Shape): number =>
  a.z - b.z || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
