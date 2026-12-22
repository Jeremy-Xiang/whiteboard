import {
  CLOSE,
  LIMITS,
  SHAPES_KEY,
  SYNC_STEP1,
  SizeMeter,
  decodeSyncFrame,
  encodeMessage,
  encodeStep1,
  encodeStep2,
  encodeUpdate,
  parseClientMessage,
  randomId,
  type Color,
  type PeerIdentity,
  type ServerMessage,
} from '@whiteboard/protocol';
import { DurableObject } from 'cloudflare:workers';
import * as Y from 'yjs';
import type { Env } from './index';

/** Per-socket state that survives hibernation. */
interface Attachment {
  peerId: string;
  /** Sync step 2 and update frames processed, and stored if they changed anything. */
  acks: number;
  name?: string;
  color?: Color;
  /** Set once the socket is closing; later frames are ignored. */
  gone?: boolean;
}

interface Bucket {
  tokens: number;
  at: number;
}

const newBucket = (tokens: number): Bucket => ({ tokens, at: Date.now() });

/** Token bucket: refills at `perSecond`, holds at most `burst`. */
function take(bucket: Bucket, perSecond: number, burst: number): boolean {
  const now = Date.now();
  bucket.tokens = Math.min(burst, bucket.tokens + ((now - bucket.at) / 1000) * perSecond);
  bucket.at = now;
  if (bucket.tokens < 1) return false;
  bucket.tokens -= 1;
  return true;
}

const newBuckets = () => ({
  messages: newBucket(LIMITS.serverBurst),
  presence: newBucket(LIMITS.serverPresenceBurst),
  stateRequests: newBucket(LIMITS.serverStateRequestBurst),
});

/** True if a stored value is a shape with more points than one stroke may hold. */
function tooManyPoints(shape: unknown): boolean {
  if (!(shape instanceof Y.Map)) return false;
  const points: unknown = shape.get('points');
  return Array.isArray(points) && points.length > LIMITS.maxStrokePoints * 3;
}

const CHUNK_BYTES = 1024 * 1024;
const IDLE_MS = 30 * 24 * 60 * 60 * 1000;
const OPEN = 1;

const CLOSE_TEXT: Record<number, string> = {
  [CLOSE.badMessage]: 'Bad message',
  [CLOSE.rateLimited]: 'Too many messages',
  [CLOSE.boardFull]: 'Board is full',
  [CLOSE.roomFull]: 'Too many people on this board',
  [CLOSE.messageTooLarge]: 'Message too large',
  1011: 'Server error',
};

export class BoardRoom extends DurableObject<Env> {
  /** Compaction thresholds for the update log. */
  compactRows = 200;
  compactBytes = 256 * 1024;

  // Everything below is rebuilt from storage, or starts fresh, after hibernation.
  private loaded: { doc: Y.Doc; meter: SizeMeter } | null = null;
  private logRows = 0;
  private logBytes = 0;
  private readonly buckets = new WeakMap<WebSocket, ReturnType<typeof newBuckets>>();
  /** IDs of shapes changed by the update being applied. */
  private readonly touched = new Set<string>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.createTables();
    // Keepalive is answered without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  private createTables(): void {
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS log (id INTEGER PRIMARY KEY, data BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS snapshot (seq INTEGER PRIMARY KEY, data BLOB NOT NULL);
    `);
  }

  private load(): { doc: Y.Doc; meter: SizeMeter } {
    if (this.loaded) return this.loaded;
    const sql = this.ctx.storage.sql;
    const doc = new Y.Doc();
    const chunks = sql
      .exec<{ data: ArrayBuffer }>('SELECT data FROM snapshot ORDER BY seq')
      .toArray()
      .map((row) => new Uint8Array(row.data));
    if (chunks.length) Y.applyUpdate(doc, concat(chunks));
    this.logRows = 0;
    this.logBytes = 0;
    for (const row of sql.exec<{ data: ArrayBuffer }>('SELECT data FROM log ORDER BY id')) {
      Y.applyUpdate(doc, new Uint8Array(row.data));
      this.logRows++;
      this.logBytes += row.data.byteLength;
    }
    // Watched only from here on: stored boards are never rewritten on load.
    doc.getMap(SHAPES_KEY).observeDeep((events) => {
      for (const event of events) {
        if (event.path.length) this.touched.add(String(event.path[0]));
        else for (const key of event.changes.keys.keys()) this.touched.add(key);
      }
    });
    return (this.loaded = { doc, meter: new SizeMeter(doc) });
  }

  /** Forget the in-memory document, so the next use reads only what was stored. */
  private unload(): void {
    this.loaded?.doc.destroy();
    this.loaded = null;
  }

  /** Replaces the log with a snapshot of the document, atomically. */
  compact(): void {
    const data = Y.encodeStateAsUpdate(this.load().doc);
    this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      sql.exec('DELETE FROM snapshot');
      for (let seq = 0, at = 0; at < data.byteLength; seq++, at += CHUNK_BYTES) {
        sql.exec('INSERT INTO snapshot (seq, data) VALUES (?, ?)', seq, data.slice(at, at + CHUNK_BYTES));
      }
      sql.exec('DELETE FROM log');
    });
    this.logRows = 0;
    this.logBytes = 0;
  }

  private persist(update: Uint8Array): void {
    // Too big for one row: the chunked snapshot holds it instead.
    if (update.byteLength > CHUNK_BYTES) return this.compact();
    this.ctx.storage.sql.exec('INSERT INTO log (data) VALUES (?)', update);
    this.logRows++;
    this.logBytes += update.byteLength;
    if (this.logRows >= this.compactRows || this.logBytes >= this.compactBytes) {
      try {
        this.compact();
      } catch {
        // The update is already in the log. Try again on a later write.
      }
    }
  }

  async fetch(): Promise<Response> {
    const { 0: client, 1: server } = new WebSocketPair();
    if (this.openSockets().length >= LIMITS.maxConnections) {
      server.accept();
      server.send(encodeMessage({ t: 'error', code: CLOSE.roomFull, message: CLOSE_TEXT[CLOSE.roomFull]! }));
      server.close(CLOSE.roomFull, CLOSE_TEXT[CLOSE.roomFull]);
      return new Response(null, { status: 101, webSocket: client });
    }

    const peers = this.openSockets().flatMap((ws) => identityOf(attachmentOf(ws)));
    const { doc } = this.load();
    await this.ctx.storage.setAlarm(Date.now() + IDLE_MS);

    this.ctx.acceptWebSocket(server);
    const attachment: Attachment = { peerId: randomId(), acks: 0 };
    server.serializeAttachment(attachment);
    this.send(server, { t: 'welcome', peerId: attachment.peerId, peers, limits: { ...LIMITS } });
    server.send(encodeStep1(doc));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const attachment = attachmentOf(ws);
    if (!attachment || attachment.gone) return;
    const buckets = this.bucketsFor(ws);
    if (!take(buckets.messages, LIMITS.serverMessagesPerSecond, LIMITS.serverBurst)) {
      return this.drop(ws, CLOSE.rateLimited);
    }

    if (typeof message === 'string') return this.onText(ws, attachment, message);

    if (message.byteLength > LIMITS.maxBinaryBytes) return this.drop(ws, CLOSE.messageTooLarge);
    const frame = decodeSyncFrame(new Uint8Array(message));
    if (!frame) return this.drop(ws, CLOSE.badMessage);

    if (frame.type === SYNC_STEP1) {
      // A read, so closing here cannot lose or desync anything.
      if (!take(buckets.stateRequests, LIMITS.serverStateRequestsPerSecond, LIMITS.serverStateRequestBurst)) {
        return this.drop(ws, CLOSE.rateLimited);
      }
      let reply: Uint8Array;
      try {
        reply = encodeStep2(this.load().doc, frame.payload);
      } catch {
        return this.drop(ws, CLOSE.badMessage);
      }
      ws.send(reply);
      return;
    }

    const failure = this.apply(ws, frame.payload);
    if (failure) return this.drop(ws, failure);
    attachment.acks++;
    ws.serializeAttachment(attachment);
    this.send(ws, { t: 'ack', n: attachment.acks });
  }

  private async onText(ws: WebSocket, attachment: Attachment, text: string): Promise<void> {
    // UTF-8 is at most 3 bytes per UTF-16 unit, so most frames need no encoding.
    if (text.length * 3 > LIMITS.maxTextBytes && new TextEncoder().encode(text).length > LIMITS.maxTextBytes) {
      return this.drop(ws, CLOSE.messageTooLarge);
    }
    const message = parseClientMessage(text);
    if (!message) return this.drop(ws, CLOSE.badMessage);

    if (message.t === 'hello') {
      // Peers resend their whole draft on a join, so do not repeat one that changes nothing.
      if (attachment.name === message.name && attachment.color === message.color) return;
      attachment.name = message.name;
      attachment.color = message.color;
      ws.serializeAttachment(attachment);
      this.broadcast(ws, encodeMessage({ t: 'peer-join', peerId: attachment.peerId, name: message.name, color: message.color }));
    } else if (attachment.name) {
      // Presence is relayed and never stored, so dropping one cannot desync a document.
      const buckets = this.bucketsFor(ws);
      if (!take(buckets.presence, LIMITS.serverPresencePerSecond, LIMITS.serverPresenceBurst)) return;
      this.broadcast(ws, encodeMessage({ ...message, peerId: attachment.peerId }));
    }
  }

  /**
   * Applies, stores, then relays a change. Storage writes are synchronous and
   * the output gate holds outgoing messages until they are durable.
   * Returns a close code if the change was refused.
   */
  private apply(sender: WebSocket, update: Uint8Array): number | null {
    const { doc, meter } = this.load();

    if (meter.mayExceed(LIMITS.boardHardBytes, update.byteLength)) {
      // Try it on a copy. Changes that do not grow the board, such as deletes, pass.
      const trial = new Y.Doc();
      try {
        Y.applyUpdate(trial, Y.encodeStateAsUpdate(doc));
        Y.applyUpdate(trial, update);
        const size = Y.encodeStateAsUpdate(trial).byteLength;
        if (size > LIMITS.boardHardBytes && size > meter.measure()) return CLOSE.boardFull;
      } catch {
        return CLOSE.badMessage;
      } finally {
        trial.destroy();
      }
    }

    const before = Y.encodeStateVector(doc);
    this.touched.clear();
    let change: Uint8Array | null = null;
    const capture = (u: Uint8Array) => (change = u);
    doc.on('update', capture);
    try {
      Y.applyUpdate(doc, update);
    } catch {
      this.unload();
      return CLOSE.badMessage;
    }
    doc.off('update', capture);

    // An update that depends on content we do not have would be held in memory
    // only, and lost. No honest client sends one.
    if (doc.store.pendingStructs || doc.store.pendingDs) {
      this.unload();
      return CLOSE.badMessage;
    }

    let stored = change as Uint8Array | null;
    if (!stored) return null;

    // Over-long strokes are removed, not refused. Refusing would leave the sender's
    // copy different for good, and it would resend the change on every reconnect.
    // A delete is an ordinary CRDT change that every copy, the sender's too, applies.
    const shapes = doc.getMap(SHAPES_KEY);
    const oversized = [...this.touched].filter((id) => tooManyPoints(shapes.get(id)));
    if (oversized.length) {
      doc.transact(() => oversized.forEach((id) => shapes.delete(id)));
      // Re-encoded after the delete, so the removed points are neither stored nor relayed.
      stored = Y.encodeStateAsUpdate(doc, before);
    }
    try {
      this.persist(stored);
    } catch {
      this.unload();
      return 1011;
    }
    this.broadcast(oversized.length ? null : sender, encodeUpdate(stored));
    return null;
  }

  private bucketsFor(ws: WebSocket): ReturnType<typeof newBuckets> {
    let buckets = this.buckets.get(ws);
    if (!buckets) this.buckets.set(ws, (buckets = newBuckets()));
    return buckets;
  }

  private openSockets(): WebSocket[] {
    return this.ctx.getWebSockets().filter((ws) => ws.readyState === OPEN && !attachmentOf(ws)?.gone);
  }

  private send(ws: WebSocket, message: ServerMessage): void {
    ws.send(encodeMessage(message));
  }

  private broadcast(from: WebSocket | null, data: string | Uint8Array): void {
    for (const ws of this.openSockets()) {
      if (ws === from) continue;
      try {
        ws.send(data);
      } catch {
        // Closing. Its close event will clean up.
      }
    }
  }

  private async drop(ws: WebSocket, code: number): Promise<void> {
    const message = CLOSE_TEXT[code] ?? 'Closed';
    try {
      this.send(ws, { t: 'error', code, message });
    } catch {
      // Nothing to tell.
    }
    await this.leave(ws);
    ws.close(code, message);
  }

  private async leave(ws: WebSocket): Promise<void> {
    const attachment = attachmentOf(ws);
    if (!attachment || attachment.gone) return;
    ws.serializeAttachment({ ...attachment, gone: true } satisfies Attachment);
    if (attachment.name) this.broadcast(ws, encodeMessage({ t: 'peer-leave', peerId: attachment.peerId }));
    if (this.openSockets().every((other) => other === ws)) {
      await this.ctx.storage.setAlarm(Date.now() + IDLE_MS);
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    await this.leave(ws);
    try {
      ws.close(1000);
    } catch {
      // Already closed.
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.leave(ws);
  }

  /** Deletes a board that has had no connection for 30 days. */
  async alarm(): Promise<void> {
    if (this.openSockets().length > 0) {
      await this.ctx.storage.setAlarm(Date.now() + IDLE_MS);
      return;
    }
    this.unload();
    await this.ctx.storage.deleteAll();
    this.createTables();
  }
}

const attachmentOf = (ws: WebSocket) => ws.deserializeAttachment() as Attachment | null;

const identityOf = (a: Attachment | null): PeerIdentity[] =>
  a?.name && a.color ? [{ peerId: a.peerId, name: a.name, color: a.color }] : [];

function concat(chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}
