import {
  LIMITS,
  SHAPES_KEY,
  SHAPE_ID_RE,
  SizeMeter,
  compareShapes,
  randomId,
  validateShape,
  type Identity,
  type PeerIdentity,
  type PresenceFields,
  type Shape,
} from '@whiteboard/protocol';
import * as Y from 'yjs';
import type { AddResult, Board, LocalPresence, NewShape, Peer, ShapePatch, Status, Unsubscribe } from './types';

/** Transaction origin of this user's edits. Only these can be undone. */
export const LOCAL = Symbol('local');
/** Origin of changes received from others. */
export const REMOTE = Symbol('remote');

type YShape = Y.Map<unknown>;

const round = (n: number) => Math.round(n * 100) / 100;
const roundAll = (v: unknown) => (Array.isArray(v) ? v.map((n) => (typeof n === 'number' ? round(n) : n)) : v);

class Emitter {
  private listeners = new Set<() => void>();
  on(listener: () => void): Unsubscribe {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }
  emit(): void {
    for (const listener of [...this.listeners]) listener();
  }
  clear(): void {
    this.listeners.clear();
  }
}

/** Document, shape view, peers and status. Shared by the real and memory boards. */
export abstract class BoardCore implements Board {
  readonly boardId: string;
  readonly doc = new Y.Doc();
  abstract readonly whenLoaded: Promise<void>;

  protected readonly shapes = this.doc.getMap<YShape>(SHAPES_KEY);
  protected readonly meter = new SizeMeter(this.doc, { keepsDeleted: true });
  private readonly undoManager = new Y.UndoManager(this.shapes, {
    trackedOrigins: new Set([LOCAL]),
    captureTimeout: 0,
  });

  private readonly valid = new Map<string, Shape>();
  private sorted: readonly Shape[] | null = null;
  private peers = new Map<string, Peer>();
  private peerList: readonly Peer[] = [];
  private status: Status;

  private readonly shapeEvents = new Emitter();
  private readonly peerEvents = new Emitter();
  private readonly statusEvents = new Emitter();

  constructor(boardId: string, status: Status) {
    this.boardId = boardId;
    this.status = status;
    this.shapes.observeDeep((events) => {
      const dirty = new Set<string>();
      for (const event of events) {
        if (event.target === this.shapes) for (const key of event.changes.keys.keys()) dirty.add(key);
        else dirty.add(String(event.path[0]));
      }
      for (const id of dirty) {
        const raw: unknown = this.shapes.get(id);
        const shape = raw instanceof Y.Map ? validateShape(id, Object.fromEntries(raw.entries())) : null;
        if (shape) this.valid.set(id, shape);
        else this.valid.delete(id);
      }
      this.sorted = null;
      this.shapeEvents.emit();
    });
  }

  getShapes(): readonly Shape[] {
    return (this.sorted ??= [...this.valid.values()].sort(compareShapes));
  }

  subscribe(listener: () => void): Unsubscribe {
    return this.shapeEvents.on(listener);
  }

  private readOnlyReason() {
    return this.status.state === 'readOnly' ? this.status.reason : null;
  }

  isFull(): boolean {
    return this.meter.mayExceed(LIMITS.boardSoftBytes - 1);
  }

  addShape(input: NewShape): AddResult {
    if (this.readOnlyReason()) return { ok: false, reason: 'read-only' };
    if (this.isFull()) return { ok: false, reason: 'board-full' };

    const id = input.id ?? randomId();
    if (!SHAPE_ID_RE.test(id) || this.shapes.has(id)) return { ok: false, reason: 'invalid' };

    const top = this.getShapes().at(-1);
    let z = top ? Math.floor(top.z) + 1 : 1;

    const values: Record<string, unknown> = {
      kind: input.kind,
      pos: roundAll(input.pos),
      color: input.color,
      size: input.size,
    };
    const pieces: Record<string, unknown>[] = [];
    if (!('points' in input)) {
      pieces.push({ ...values, dim: roundAll(input.dim) });
    } else {
      const points = roundAll(input.points) as number[];
      const max = LIMITS.maxStrokePoints * 3;
      if (input.kind === 'stroke' && points.length > max && points.length % 3 === 0) {
        // Each piece starts on the previous piece's last point, so there is no gap.
        for (let at = 0; at < points.length - 3; at += max - 3) {
          pieces.push({ ...values, points: points.slice(at, at + max) });
        }
      } else {
        pieces.push({ ...values, points });
      }
    }

    const ids = pieces.map((_, i) => (i === 0 ? id : randomId()));
    if (pieces.some((piece, i) => !validateShape(ids[i]!, { ...piece, z }))) return { ok: false, reason: 'invalid' };

    this.doc.transact(() => {
      pieces.forEach((piece, i) => {
        this.shapes.set(ids[i]!, new Y.Map(Object.entries({ ...piece, z: z++ })));
      });
    }, LOCAL);
    return { ok: true, ids };
  }

  updateShape(id: string, patch: ShapePatch): boolean {
    if (this.readOnlyReason()) return false;
    const current = this.valid.get(id);
    const target = this.shapes.get(id);
    if (!current || !target) return false;

    const changes: [string, unknown][] = [];
    for (const key of ['pos', 'dim', 'color', 'size', 'z'] as const) {
      const value = patch[key];
      if (value === undefined || (key === 'dim' && !('dim' in current))) continue;
      changes.push([key, key === 'pos' || key === 'dim' ? roundAll(value) : value]);
    }
    if (!validateShape(id, { ...current, ...Object.fromEntries(changes) })) return false;

    this.doc.transact(() => {
      for (const [key, value] of changes) target.set(key, value);
    }, LOCAL);
    return true;
  }

  deleteShapes(ids: readonly string[]): void {
    if (this.readOnlyReason() === 'unsupported-version') return;
    this.doc.transact(() => {
      for (const id of ids) this.shapes.delete(id);
    }, LOCAL);
  }

  undo(): void {
    if (this.readOnlyReason() !== 'unsupported-version') this.undoManager.undo();
  }

  redo(): void {
    if (this.readOnlyReason() !== 'unsupported-version') this.undoManager.redo();
  }

  canUndo(): boolean {
    return this.undoManager.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.undoManager.redoStack.length > 0;
  }

  abstract setPresence(presence: LocalPresence): void;
  abstract setIdentity(identity: Identity): void;
  abstract reconnect(): void;

  getPeers(): readonly Peer[] {
    return this.peerList;
  }

  subscribePeers(listener: () => void): Unsubscribe {
    return this.peerEvents.on(listener);
  }

  private peersChanged(): void {
    this.peerList = [...this.peers.values()];
    this.peerEvents.emit();
  }

  protected upsertPeer(identity: PeerIdentity): void {
    const existing = this.peers.get(identity.peerId);
    const { peerId, name, color } = identity;
    this.peers.set(peerId, { cursor: existing?.cursor ?? null, draft: existing?.draft ?? null, peerId, name, color });
    this.peersChanged();
  }

  protected removePeer(peerId: string): void {
    if (this.peers.delete(peerId)) this.peersChanged();
  }

  protected clearPeers(): void {
    if (this.peers.size === 0) return;
    this.peers.clear();
    this.peersChanged();
  }

  protected applyPresence(peerId: string, { cursor, draft }: PresenceFields): void {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    let next: Peer['draft'] = null;
    if (draft) {
      const { from, points, ...rest } = draft;
      const have = peer.draft?.id === draft.id ? peer.draft.points : [];
      const start = from * 3;
      if (draft.kind !== 'stroke') next = { ...rest, points };
      // A batch that starts past what we hold belongs to a stroke we joined late.
      else if (start <= have.length) next = { ...rest, points: have.slice(0, start).concat(points) };
    }
    this.peers.set(peerId, { ...peer, cursor, draft: next });
    this.peersChanged();
  }

  getStatus(): Status {
    return this.status;
  }

  subscribeStatus(listener: () => void): Unsubscribe {
    return this.statusEvents.on(listener);
  }

  protected updateStatus(status: Status): void {
    const reason = (s: Status) => ('reason' in s ? s.reason : undefined);
    if (status.state === this.status.state && reason(status) === reason(this.status)) return;
    this.status = status;
    this.statusEvents.emit();
  }

  async destroy(): Promise<void> {
    this.shapeEvents.clear();
    this.peerEvents.clear();
    this.statusEvents.clear();
    this.undoManager.destroy();
    this.doc.destroy();
  }
}
