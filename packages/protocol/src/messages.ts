import { LIMITS, MAX_NAME_LENGTH, SHAPE_ID_RE, type Color, type Kind, type Limits, type StrokeSize } from './constants';
import { isColor, isCoord, isKind, isStrokeSize, isVec2, type Vec2 } from './shapes';

/**
 * Live, never stored, preview of a shape still being drawn. Points are in board
 * coordinates.
 *  - stroke: x, y, pressure triples. `from` is the index of the first triple in
 *    this batch.
 *  - rect, ellipse, arrow: the two defining corners or ends [x1, y1, x2, y2].
 *    `from` is 0 and each batch replaces the previous one.
 */
export interface Draft {
  id: string;
  kind: Kind;
  color: Color;
  size: StrokeSize;
  from: number;
  points: number[];
}

export interface Identity {
  name: string;
  color: Color;
}

export interface PeerIdentity extends Identity {
  peerId: string;
}

export interface PresenceFields {
  cursor: Vec2 | null;
  draft: Draft | null;
}

export type ClientMessage = ({ t: 'hello' } & Identity) | ({ t: 'presence' } & PresenceFields);

export type ServerMessage =
  | { t: 'welcome'; peerId: string; peers: PeerIdentity[]; limits: Limits }
  /** Also sent again when a known peer changes name or color. */
  | ({ t: 'peer-join' } & PeerIdentity)
  | { t: 'peer-leave'; peerId: string }
  | ({ t: 'presence'; peerId: string } & PresenceFields)
  | { t: 'ack'; n: number }
  | { t: 'error'; code: number; message: string };

export function normalizeName(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const name = v.trim();
  return name.length >= 1 && name.length <= MAX_NAME_LENGTH ? name : null;
}

function parseIdentity(v: Record<string, unknown>): Identity | null {
  const name = normalizeName(v.name);
  return name !== null && isColor(v.color) ? { name, color: v.color } : null;
}

export function parseDraft(v: unknown): Draft | null {
  if (typeof v !== 'object' || v === null) return null;
  const { id, kind, color, size, from, points } = v as Record<string, unknown>;
  if (typeof id !== 'string' || !SHAPE_ID_RE.test(id)) return null;
  if (!isKind(kind) || !isColor(color) || !isStrokeSize(size)) return null;
  if (!Number.isInteger(from) || (from as number) < 0) return null;
  if (!Array.isArray(points) || !points.every(isCoord)) return null;
  if (kind === 'stroke') {
    if (points.length % 3 !== 0 || (from as number) + points.length / 3 > LIMITS.maxStrokePoints) return null;
  } else if (points.length !== 4 || from !== 0) {
    return null;
  }
  return { id, kind, color, size, from: from as number, points: points.slice() };
}

function parsePresence(v: Record<string, unknown>): PresenceFields | null {
  const cursor = v.cursor === null ? null : isVec2(v.cursor) ? ([v.cursor[0], v.cursor[1]] as Vec2) : undefined;
  const draft = v.draft === null ? null : (parseDraft(v.draft) ?? undefined);
  return cursor === undefined || draft === undefined ? null : { cursor, draft };
}

function parseObject(text: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function parseClientMessage(text: string): ClientMessage | null {
  const v = parseObject(text);
  if (!v) return null;
  if (v.t === 'hello') {
    const identity = parseIdentity(v);
    return identity && { t: 'hello', ...identity };
  }
  if (v.t === 'presence') {
    const presence = parsePresence(v);
    return presence && { t: 'presence', ...presence };
  }
  return null;
}

const isPeerId = (v: unknown): v is string => typeof v === 'string' && SHAPE_ID_RE.test(v);

function parsePeer(v: unknown): PeerIdentity | null {
  if (typeof v !== 'object' || v === null) return null;
  const identity = parseIdentity(v as Record<string, unknown>);
  const { peerId } = v as Record<string, unknown>;
  return identity && isPeerId(peerId) ? { peerId, ...identity } : null;
}

export function parseServerMessage(text: string): ServerMessage | null {
  const v = parseObject(text);
  if (!v) return null;
  switch (v.t) {
    case 'welcome': {
      if (!isPeerId(v.peerId) || !Array.isArray(v.peers) || typeof v.limits !== 'object' || !v.limits) return null;
      const peers = v.peers.map(parsePeer).filter((p): p is PeerIdentity => p !== null);
      return { t: 'welcome', peerId: v.peerId, peers, limits: v.limits as Limits };
    }
    case 'peer-join': {
      const peer = parsePeer(v);
      return peer && { t: 'peer-join', ...peer };
    }
    case 'peer-leave':
      return isPeerId(v.peerId) ? { t: 'peer-leave', peerId: v.peerId } : null;
    case 'presence': {
      const presence = parsePresence(v);
      return presence && isPeerId(v.peerId) ? { t: 'presence', peerId: v.peerId, ...presence } : null;
    }
    case 'ack':
      return Number.isInteger(v.n) ? { t: 'ack', n: v.n as number } : null;
    case 'error':
      return typeof v.code === 'number' && typeof v.message === 'string'
        ? { t: 'error', code: v.code, message: v.message }
        : null;
    default:
      return null;
  }
}

export const encodeMessage = (m: ClientMessage | ServerMessage): string => JSON.stringify(m);

