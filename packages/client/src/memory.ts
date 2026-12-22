import { newBoardId, randomId, type Identity, type Vec2 } from '@whiteboard/protocol';
import * as Y from 'yjs';
import { BoardCore, REMOTE } from './core';
import type { AddResult, LocalDraft, LocalPresence, NewShape, ShapePatch, Status } from './types';

/** A scripted other user. Its edits are not undoable by the local user. */
export interface FakePeer {
  readonly peerId: string;
  moveCursor(cursor: Vec2 | null): void;
  setDraft(draft: LocalDraft | null): void;
  addShape(shape: NewShape): AddResult;
  updateShape(id: string, patch: ShapePatch): boolean;
  deleteShapes(ids: string[]): void;
  rename(identity: Identity): void;
  leave(): void;
}

export interface MemoryBoardOptions {
  boardId?: string;
  status?: Status;
}

export class MemoryBoard extends BoardCore {
  readonly whenLoaded = Promise.resolve();
  /** What the UI last passed to setPresence and setIdentity, for tests. */
  lastPresence: LocalPresence = { cursor: null, draft: null };
  identity: Identity;

  constructor(identity: Identity, options: MemoryBoardOptions = {}) {
    super(options.boardId ?? newBoardId(), options.status ?? { state: 'saved' });
    this.identity = identity;
  }

  setPresence(presence: LocalPresence): void {
    this.lastPresence = presence;
  }

  setIdentity(identity: Identity): void {
    this.identity = identity;
  }

  reconnect(): void {
    this.setStatus({ state: 'saved' });
  }

  setStatus(status: Status): void {
    this.updateStatus(status);
  }

  addPeer(identity: Identity): FakePeer {
    const peerId = randomId();
    let cursor: Vec2 | null = null;
    let draft: LocalDraft | null = null;
    const publish = () => this.applyPresence(peerId, { cursor, draft: draft && { ...draft, from: 0 } });

    // The peer edits its own replica, which is then merged, as a real peer would.
    const edit = <T>(change: (replica: MemoryBoard) => T): T => {
      const replica = new MemoryBoard(identity);
      Y.applyUpdate(replica.doc, Y.encodeStateAsUpdate(this.doc), REMOTE);
      const before = Y.encodeStateVector(replica.doc);
      const result = change(replica);
      Y.applyUpdate(this.doc, Y.encodeStateAsUpdate(replica.doc, before), REMOTE);
      void replica.destroy();
      return result;
    };

    this.upsertPeer({ peerId, ...identity });
    return {
      peerId,
      moveCursor: (next) => ((cursor = next), publish()),
      setDraft: (next) => ((draft = next), publish()),
      addShape: (shape) => edit((r) => r.addShape(shape)),
      updateShape: (id, patch) => edit((r) => r.updateShape(id, patch)),
      deleteShapes: (ids) => edit((r) => r.deleteShapes(ids)),
      rename: (next) => this.upsertPeer({ peerId, ...next }),
      leave: () => this.removePeer(peerId),
    };
  }
}

export const openMemoryBoard = (identity: Identity, options?: MemoryBoardOptions): MemoryBoard =>
  new MemoryBoard(identity, options);

export interface Link {
  connect(): void;
  disconnect(): void;
}

/** Joins two memory boards. Starts connected. */
export function createLink(a: MemoryBoard, b: MemoryBoard): Link {
  const forward = (to: MemoryBoard) => (update: Uint8Array, origin: unknown) => {
    if (origin !== REMOTE) Y.applyUpdate(to.doc, update, REMOTE);
  };
  const toB = forward(b);
  const toA = forward(a);
  let connected = false;

  const link: Link = {
    connect() {
      if (connected) return;
      connected = true;
      const forB = Y.encodeStateAsUpdate(a.doc, Y.encodeStateVector(b.doc));
      const forA = Y.encodeStateAsUpdate(b.doc, Y.encodeStateVector(a.doc));
      Y.applyUpdate(b.doc, forB, REMOTE);
      Y.applyUpdate(a.doc, forA, REMOTE);
      a.doc.on('update', toB);
      b.doc.on('update', toA);
      a.setStatus({ state: 'saved' });
      b.setStatus({ state: 'saved' });
    },
    disconnect() {
      if (!connected) return;
      connected = false;
      a.doc.off('update', toB);
      b.doc.off('update', toA);
      a.setStatus({ state: 'offline' });
      b.setStatus({ state: 'offline' });
    },
  };
  link.connect();
  return link;
}
