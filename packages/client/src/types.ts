import type { Color, Identity, Kind, PeerIdentity, Shape, StrokeSize, Vec2 } from '@whiteboard/protocol';

export type ReadOnlyReason = 'board-full' | 'unsupported-version' | 'message-too-large' | 'bad-board-id';
export type OfflineReason = 'room-full' | 'rate-limited';

export type Status =
  | { state: 'connecting' | 'syncing' | 'saved' }
  | { state: 'offline'; reason?: OfflineReason }
  | { state: 'readOnly'; reason: ReadOnlyReason };

interface NewBase {
  /** Optional, so a committed shape can keep the ID of its draft. */
  id?: string;
  color: Color;
  size: StrokeSize;
  pos: Vec2;
}

export type NewShape = NewBase &
  (
    | { kind: 'rect' | 'ellipse'; dim: Vec2 }
    /** points are relative to pos. */
    | { kind: 'stroke' | 'arrow'; points: number[] }
  );

/** Only the keys given are written, so concurrent changes to other keys survive. */
export interface ShapePatch {
  pos?: Vec2;
  dim?: Vec2;
  color?: Color;
  size?: StrokeSize;
  z?: number;
}

export type AddResult =
  /** A stroke over the point limit is split, so there can be several IDs. */
  | { ok: true; ids: string[] }
  | { ok: false; reason: 'board-full' | 'read-only' | 'invalid' };

/**
 * What the UI is drawing right now. Pass every point so far; the client batches
 * and sends only what is new. Points are in board coordinates: stroke is x, y,
 * pressure triples, other kinds are [x1, y1, x2, y2].
 */
export interface LocalDraft {
  id: string;
  kind: Kind;
  color: Color;
  size: StrokeSize;
  points: number[];
}

export interface LocalPresence {
  cursor: Vec2 | null;
  draft: LocalDraft | null;
}

export interface Peer extends PeerIdentity {
  cursor: Vec2 | null;
  /** The whole draft received so far, not just the last batch. */
  draft: LocalDraft | null;
}

export type Unsubscribe = () => void;

export interface Board {
  readonly boardId: string;

  /** Valid shapes in draw order. The array is replaced, never mutated, on change. */
  getShapes(): readonly Shape[];
  subscribe(listener: () => void): Unsubscribe;

  addShape(shape: NewShape): AddResult;
  /** False if the shape is gone, the patch is invalid, or the board is read-only. */
  updateShape(id: string, patch: ShapePatch): boolean;
  /** One gesture: all deletions are one transaction and one undo step. */
  deleteShapes(ids: readonly string[]): void;
  /** True once the board is at the size where new shapes are refused. */
  isFull(): boolean;

  /** Local changes only. */
  undo(): void;
  redo(): void;
  canUndo(): boolean;
  canRedo(): boolean;

  setPresence(presence: LocalPresence): void;
  setIdentity(identity: Identity): void;
  getPeers(): readonly Peer[];
  subscribePeers(listener: () => void): Unsubscribe;

  getStatus(): Status;
  subscribeStatus(listener: () => void): Unsubscribe;

  /** Resolves when locally stored changes have been loaded. */
  readonly whenLoaded: Promise<void>;
  /** Try again now, including after a state that does not retry by itself. */
  reconnect(): void;
  destroy(): Promise<void>;
}

/** Minimal WebSocket surface the client needs; the browser's satisfies it. */
export interface SocketLike {
  binaryType: string;
  readonly readyState: number;
  send(data: string | Uint8Array<ArrayBuffer>): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: any) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number }) => void) | null;
  onerror: ((event: any) => void) | null;
}

export interface OpenOptions {
  /** ws(s) origin of the server. Defaults to the page's own origin. */
  serverUrl?: string;
  /** Defaults to the global WebSocket. */
  createSocket?: (url: string) => SocketLike;
  /** Keep unsynced changes in IndexedDB. Default true where IndexedDB exists. */
  persist?: boolean;
  /** IndexedDB database name. Defaults to one per board. */
  storageName?: string;
}
