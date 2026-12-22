import {
  SYNC_STEP1,
  decodeSyncFrame,
  encodeStep1,
  encodeStep2,
  encodeUpdate,
  newBoardId,
  type ServerMessage,
} from '@whiteboard/protocol';
import { env, exports } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { expect, vi } from 'vitest';
import * as Y from 'yjs';
import type { BoardRoom } from '../src/room';

export const ORIGIN = 'https://example.com';

export function connect(boardId: string, { query = '?v=1', origin = ORIGIN as string | null } = {}) {
  const headers: Record<string, string> = { Upgrade: 'websocket' };
  if (origin) headers.Origin = origin;
  return exports.default.fetch(`${ORIGIN}/api/boards/${boardId}/ws${query}`, { headers });
}

/** A bare protocol client: no batching, throttling or reconnect. */
export class RawClient {
  readonly doc = new Y.Doc();
  readonly messages: ServerMessage[] = [];
  updates = 0;
  pongs = 0;
  closed: number | null = null;
  private synced = false;

  private constructor(readonly ws: WebSocket) {
    ws.binaryType = 'arraybuffer';
    ws.accept();
    ws.addEventListener('message', (event) => {
      if (event.data === 'pong') {
        this.pongs++;
        return;
      }
      if (typeof event.data === 'string') {
        this.messages.push(JSON.parse(event.data));
        return;
      }
      const frame = decodeSyncFrame(new Uint8Array(event.data as ArrayBuffer))!;
      if (frame.type === SYNC_STEP1) {
        ws.send(encodeStep2(this.doc, frame.payload));
        return;
      }
      this.updates++;
      this.synced = true;
      Y.applyUpdate(this.doc, frame.payload, 'remote');
    });
    ws.addEventListener('close', (event) => {
      this.closed = event.code;
    });
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== 'remote') ws.send(encodeUpdate(update));
    });
  }

  /** Connects and completes the sync handshake. */
  static async open(boardId: string, name?: string): Promise<RawClient> {
    const response = await connect(boardId);
    expect(response.status).toBe(101);
    const client = new RawClient(response.webSocket!);
    if (name) client.send({ t: 'hello', name, color: 'ink' });
    client.ws.send(encodeStep1(client.doc));
    await until(() => expect(client.synced && client.acks).toBeTruthy());
    return client;
  }

  send(message: object): void {
    this.ws.send(JSON.stringify(message));
  }

  get acks(): number {
    return this.ofType('ack').at(-1)?.n ?? 0;
  }

  ofType<T extends ServerMessage['t']>(t: T) {
    return this.messages.filter((m): m is Extract<ServerMessage, { t: T }> => m.t === t);
  }

  set(key: string, value: unknown): void {
    this.doc.getMap('shapes').set(key, value);
  }

  content() {
    return this.doc.getMap('shapes').toJSON();
  }

  close(): void {
    this.ws.close(1000);
  }
}

export const until = (check: () => void) => vi.waitFor(check, { timeout: 5000, interval: 5 });
export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export const board = () => newBoardId();
export const roomFor = (boardId: string) => env.ROOMS.get(env.ROOMS.idFromName(boardId));

export const inRoom = <T>(boardId: string, fn: (room: any, state: DurableObjectState) => T): Promise<T> =>
  runInDurableObject(roomFor(boardId) as DurableObjectStub<BoardRoom>, (room, state) =>
    fn(room, state),
  ) as Promise<T>;

export const rowCounts = (boardId: string) =>
  inRoom(boardId, (_room, state) => {
    const count = (table: string) => state.storage.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`).one().n;
    return { log: count('log'), snapshot: count('snapshot') };
  });
