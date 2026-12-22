import {
  BOARD_ID_RE,
  CLOSE,
  LIMITS,
  PING,
  PONG,
  PROTOCOL_VERSION,
  SYNC_STEP1,
  SYNC_STEP2,
  decodeSyncFrame,
  encodeMessage,
  encodeStep1,
  encodeStep2,
  encodeUpdate,
  isVec2,
  normalizeName,
  parseDraft,
  parseServerMessage,
  type Draft,
  type Identity,
  type ServerMessage,
} from '@whiteboard/protocol';
import { IndexeddbPersistence } from 'y-indexeddb';
import * as Y from 'yjs';
import { BoardCore, REMOTE } from './core';
import type { Board, LocalPresence, OfflineReason, OpenOptions, ReadOnlyReason, SocketLike } from './types';

/** Timing knobs for tests. Not part of the public contract. */
export interface Tuning {
  keepaliveMs?: number;
  pongTimeoutMs?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  roomFullRetryMs?: number;
  random?: () => number;
}

const DEFAULTS: Required<Tuning> = {
  keepaliveMs: 30_000,
  pongTimeoutMs: 10_000,
  backoffBaseMs: 500,
  backoffMaxMs: 30_000,
  roomFullRetryMs: 30_000,
  random: Math.random,
};

// Kept under the server's limits (30 per second, burst 60) to allow for network bunching.
const SEND_PER_SECOND = 20;
const SEND_BURST = 30;
const PRESENCE_GAP_MS = 1000 / LIMITS.presencePerSecond;
/** Stroke points per presence frame, which keeps it well under the text limit. */
const DRAFT_BATCH = 400;
const CONNECT_TIMEOUT_MS = 10_000;
const LOAD_TIMEOUT_MS = 2_000;
/** A connection that stayed synced this long starts the backoff over. */
const STABLE_MS = 10_000;
const OPEN = 1;

interface Connection {
  socket: SocketLike;
  open: boolean;
  gotStep2: boolean;
  sentStep2: boolean;
  /** Step 2 and update frames sent, and how many the server has acknowledged. */
  sent: number;
  acked: number;
  pending: Uint8Array[];
  syncedAt: number | null;
  timers: ReturnType<typeof setTimeout>[];
  pong: ReturnType<typeof setTimeout> | null;
}

export class RemoteBoard extends BoardCore {
  readonly whenLoaded: Promise<void>;

  private connection: Connection | null = null;
  private readonly tuning: Required<Tuning>;
  private readonly url: string;
  private readonly createSocket: (url: string) => SocketLike;
  private persistence: IndexeddbPersistence | null = null;
  private identity: Identity;

  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private offlineReason: OfflineReason | null = null;
  private stopped: ReadOnlyReason | null = null;
  private everOpened = false;
  private destroyed = false;

  private tokens = SEND_BURST;
  private tokensAt = Date.now();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  private presence: LocalPresence = { cursor: null, draft: null };
  private presenceKey = '';
  private presenceDirty = false;
  private presenceAt = 0;
  private draftSent: { id: string; count: number } | null = null;
  private helloDirty = false;

  constructor(boardId: string, identity: Identity, options: OpenOptions & Tuning = {}) {
    super(boardId, { state: 'connecting' });
    this.identity = identity;
    this.tuning = { ...DEFAULTS, ...options };
    const origin = options.serverUrl ?? globalThis.location?.origin.replace(/^http/, 'ws') ?? '';
    this.url = `${origin}/api/boards/${boardId}/ws?v=${PROTOCOL_VERSION}`;
    this.createSocket = options.createSocket ?? ((url) => new WebSocket(url) as unknown as SocketLike);

    if (!BOARD_ID_RE.test(boardId)) {
      this.stopped = 'bad-board-id';
      this.refreshStatus();
      this.whenLoaded = Promise.resolve();
      return;
    }

    this.doc.on('update', this.onDocUpdate);
    if (options.persist ?? typeof indexedDB !== 'undefined') {
      this.persistence = new IndexeddbPersistence(options.storageName ?? `whiteboard:${boardId}`, this.doc);
      const synced = this.persistence.whenSynced.then(() => {});
      // Storage that never answers (some private windows) must not block the board.
      this.whenLoaded = Promise.race([synced, new Promise<void>((r) => setTimeout(r, LOAD_TIMEOUT_MS))]);
    } else {
      this.whenLoaded = Promise.resolve();
    }

    globalThis.addEventListener?.('online', this.onOnline);
    globalThis.addEventListener?.('offline', this.onOffline);
    void this.whenLoaded.then(() => {
      if (!this.connection) this.connect();
    });
  }

  // Connection lifecycle

  private connect(): void {
    if (this.destroyed || this.stopped) return;
    this.clearRetry();
    let socket: SocketLike;
    try {
      socket = this.createSocket(this.url);
    } catch {
      this.scheduleRetry(0);
      this.refreshStatus();
      return;
    }
    const connection: Connection = {
      socket,
      open: false,
      gotStep2: false,
      sentStep2: false,
      sent: 0,
      acked: 0,
      pending: [],
      syncedAt: null,
      timers: [],
      pong: null,
    };
    this.connection = connection;
    socket.binaryType = 'arraybuffer';
    socket.onopen = () => this.onOpen(connection);
    socket.onmessage = (event) => this.onMessage(connection, event.data);
    socket.onclose = (event) => this.onClosed(connection, event.code);
    socket.onerror = () => {};
    connection.timers.push(
      setTimeout(() => {
        if (!connection.open) this.abandon(connection);
      }, CONNECT_TIMEOUT_MS),
    );
  }

  private onOpen(connection: Connection): void {
    connection.open = true;
    this.everOpened = true;
    this.offlineReason = null;
    this.draftSent = null;
    this.presenceDirty = this.presence.cursor !== null || this.presence.draft !== null;
    this.helloDirty = false;
    this.send(connection, encodeMessage({ t: 'hello', ...this.identity }));
    this.send(connection, encodeStep1(this.doc));
    connection.timers.push(setInterval(() => this.ping(connection), this.tuning.keepaliveMs));
    this.refreshStatus();
  }

  private ping(connection: Connection): void {
    if (connection.pong) return;
    connection.socket.send(PING);
    connection.pong = setTimeout(() => this.abandon(connection), this.tuning.pongTimeoutMs);
  }

  /** Give up on a socket without waiting for it to report that it closed. */
  private abandon(connection: Connection): void {
    const { socket } = connection;
    socket.onopen = socket.onmessage = socket.onclose = null;
    try {
      socket.close(1000);
    } catch {
      // Not open yet.
    }
    this.onClosed(connection, 1006);
  }

  private release(connection: Connection): void {
    for (const timer of connection.timers) clearTimeout(timer);
    if (connection.pong) clearTimeout(connection.pong);
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.connection = null;
  }

  private onClosed(connection: Connection, code: number): void {
    if (this.connection !== connection) return;
    this.release(connection);
    this.clearPeers();
    if (connection.syncedAt !== null && Date.now() - connection.syncedAt >= STABLE_MS) this.attempt = 0;

    if (code === CLOSE.unsupportedVersion) this.stopped = 'unsupported-version';
    else if (code === CLOSE.boardFull) this.stopped = 'board-full';
    else if (code === CLOSE.messageTooLarge) this.stopped = 'message-too-large';
    else {
      this.offlineReason = code === CLOSE.roomFull ? 'room-full' : code === CLOSE.rateLimited ? 'rate-limited' : null;
      this.scheduleRetry(code);
    }
    this.refreshStatus();
  }

  private scheduleRetry(code: number): void {
    if (this.destroyed) return;
    const { backoffBaseMs, backoffMaxMs, roomFullRetryMs, random } = this.tuning;
    let delay = Math.min(backoffMaxMs, backoffBaseMs * 2 ** this.attempt++);
    if (code === CLOSE.rateLimited) delay = Math.min(backoffMaxMs, delay * 10);
    if (code === CLOSE.roomFull) delay = roomFullRetryMs;
    // Jitter, so that clients dropped together do not return together.
    delay *= 0.5 + random() / 2;
    this.clearRetry();
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }

  private clearRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private readonly onOnline = () => {
    if (!this.connection) this.connect();
  };

  private readonly onOffline = () => {
    if (this.connection) this.abandon(this.connection);
  };

  reconnect(): void {
    if (this.destroyed || this.stopped === 'bad-board-id' || this.stopped === 'unsupported-version') return;
    this.stopped = null;
    this.attempt = 0;
    if (this.connection?.open) return;
    if (this.connection) this.abandon(this.connection);
    this.connect();
    this.refreshStatus();
  }

  // Receiving

  private onMessage(connection: Connection, data: unknown): void {
    if (this.connection !== connection) return;
    if (data === PONG) {
      if (connection.pong) clearTimeout(connection.pong);
      connection.pong = null;
      return;
    }
    if (typeof data === 'string') {
      const message = parseServerMessage(data);
      if (message) this.onText(connection, message);
    } else {
      const frame = decodeSyncFrame(new Uint8Array(data as ArrayBuffer));
      if (!frame) return;
      if (frame.type === SYNC_STEP1) {
        // Everything queued is part of this reply.
        connection.pending = [];
        connection.sentStep2 = true;
        connection.sent++;
        this.send(connection, encodeStep2(this.doc, frame.payload));
      } else {
        Y.applyUpdate(this.doc, frame.payload, REMOTE);
        if (frame.type === SYNC_STEP2) connection.gotStep2 = true;
      }
    }
    this.refreshStatus();
  }

  private onText(connection: Connection, message: ServerMessage): void {
    switch (message.t) {
      case 'welcome':
        for (const peer of message.peers) this.upsertPeer(peer);
        if (message.peers.length) this.peerArrived();
        break;
      case 'peer-join':
        this.upsertPeer(message);
        this.peerArrived();
        break;
      case 'peer-leave':
        this.removePeer(message.peerId);
        break;
      case 'presence':
        this.applyPresence(message.peerId, message);
        break;
      case 'ack':
        connection.acked = message.n;
        break;
    }
  }

  private peerArrived(): void {
    // A newcomer has seen nothing, so send the current state from the start.
    this.draftSent = null;
    if (this.presence.cursor || this.presence.draft) this.presenceDirty = true;
    this.flush();
  }

  // Sending

  private readonly onDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === REMOTE) return;
    // After a full-board refusal, a local removal is worth another attempt.
    if (this.stopped === 'board-full' && origin !== this.persistence) {
      queueMicrotask(() => this.reconnect());
    }
    const connection = this.connection;
    // Before our step 2 goes out, it will carry this change.
    if (!connection?.sentStep2) return;
    connection.pending.push(update);
    this.refreshStatus();
    this.flush();
  };

  private refill(): void {
    const now = Date.now();
    this.tokens = Math.min(SEND_BURST, this.tokens + ((now - this.tokensAt) / 1000) * SEND_PER_SECOND);
    this.tokensAt = now;
  }

  private send(connection: Connection, data: string | Uint8Array<ArrayBuffer>): void {
    this.refill();
    this.tokens -= 1;
    if (connection.socket.readyState === OPEN) connection.socket.send(data);
  }

  /** Sends what the rate allows and schedules the rest. Document changes go first. */
  private flush(): void {
    const connection = this.connection;
    if (!connection?.open || this.flushTimer) return;
    this.refill();

    if (connection.pending.length && this.tokens >= 1) {
      let update = connection.pending.length === 1 ? connection.pending[0]! : Y.mergeUpdates(connection.pending);
      if (update.byteLength > LIMITS.maxBinaryBytes - 16 && connection.pending.length > 1) {
        update = connection.pending.shift()!;
      } else {
        connection.pending = [];
      }
      connection.sent++;
      this.send(connection, encodeUpdate(update));
    }
    if (this.helloDirty && this.tokens >= 1) {
      this.helloDirty = false;
      this.send(connection, encodeMessage({ t: 'hello', ...this.identity }));
    }

    // Nothing is sent while alone on the board.
    const wantsPresence = () => this.presenceDirty && this.getPeers().length > 0;
    if (wantsPresence() && this.tokens >= 1 && Date.now() - this.presenceAt >= PRESENCE_GAP_MS) {
      this.sendPresence(connection);
    }

    const waits: number[] = [];
    const tokenWait = this.tokens >= 1 ? 0 : ((1 - this.tokens) / SEND_PER_SECOND) * 1000;
    if (connection.pending.length || this.helloDirty) waits.push(tokenWait);
    if (wantsPresence()) waits.push(Math.max(tokenWait, this.presenceAt + PRESENCE_GAP_MS - Date.now()));
    if (waits.length) {
      this.flushTimer = setTimeout(
        () => {
          this.flushTimer = null;
          this.flush();
          this.refreshStatus();
        },
        Math.max(1, Math.ceil(Math.min(...waits))),
      );
    }
  }

  private sendPresence(connection: Connection): void {
    const { cursor, draft } = this.presence;
    let out: Draft | null = null;
    let more = false;
    if (draft) {
      const stroke = draft.kind === 'stroke';
      const from = stroke && this.draftSent?.id === draft.id ? this.draftSent.count : 0;
      const points = stroke
        ? draft.points.slice(from * 3, Math.min(from + DRAFT_BATCH, LIMITS.maxStrokePoints) * 3)
        : draft.points;
      out = parseDraft({ ...draft, from, points: points.map((n) => Math.round(n * 100) / 100) });
      if (out && stroke) {
        const count = from + points.length / 3;
        this.draftSent = { id: draft.id, count };
        more = count < Math.min(draft.points.length / 3, LIMITS.maxStrokePoints);
      }
    }
    this.presenceDirty = more;
    this.presenceAt = Date.now();
    this.send(connection, encodeMessage({ t: 'presence', cursor: isVec2(cursor) ? cursor : null, draft: out }));
  }

  setPresence(presence: LocalPresence): void {
    const { cursor, draft } = presence;
    const key = JSON.stringify([
      cursor,
      draft && [draft.id, draft.color, draft.size, draft.points.length, draft.points.slice(-4)],
    ]);
    if (key === this.presenceKey) return;
    this.presenceKey = key;
    // Copy: the caller may keep appending to its own array.
    this.presence = { cursor, draft: draft && { ...draft, points: draft.points.slice() } };
    if (!draft) this.draftSent = null;
    this.presenceDirty = true;
    this.flush();
  }

  setIdentity(identity: Identity): void {
    const name = normalizeName(identity.name);
    if (name === null) return;
    this.identity = { name, color: identity.color };
    this.helloDirty = true;
    this.flush();
  }

  private refreshStatus(): void {
    const connection = this.connection;
    if (this.stopped) {
      this.updateStatus({ state: 'readOnly', reason: this.stopped });
    } else if (connection?.open) {
      const saved =
        connection.gotStep2 &&
        connection.sentStep2 &&
        connection.pending.length === 0 &&
        connection.acked >= connection.sent;
      if (saved) connection.syncedAt ??= Date.now();
      this.updateStatus({ state: saved ? 'saved' : 'syncing' });
    } else if (!this.everOpened && this.attempt === 0) {
      this.updateStatus({ state: 'connecting' });
    } else {
      this.updateStatus(
        this.offlineReason ? { state: 'offline', reason: this.offlineReason } : { state: 'offline' },
      );
    }
  }

  override async destroy(): Promise<void> {
    if (this.destroyed) return;
    this.destroyed = true;
    this.clearRetry();
    globalThis.removeEventListener?.('online', this.onOnline);
    globalThis.removeEventListener?.('offline', this.onOffline);
    const connection = this.connection;
    if (connection) {
      if (connection.open && connection.pending.length) {
        this.send(connection, encodeUpdate(Y.mergeUpdates(connection.pending)));
      }
      this.release(connection);
      connection.socket.onopen = connection.socket.onmessage = connection.socket.onclose = null;
      try {
        connection.socket.close(1000);
      } catch {
        // Not open yet.
      }
    }
    await this.whenLoaded;
    await this.persistence?.destroy();
    await super.destroy();
  }
}

export function openBoard(boardId: string, identity: Identity, options?: OpenOptions): Board {
  return new RemoteBoard(boardId, identity, options);
}
