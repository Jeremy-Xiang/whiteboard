import { RemoteBoard, type Tuning } from '../../packages/client/src/board';
import { newBoardId, type NewShape, type OpenOptions, type SocketLike } from '../../packages/client/src';
import { expect, vi } from 'vitest';
import WebSocket from 'ws';

export const boardId = newBoardId;

let storageCounter = 0;

/** Stands in for one browser tab's network: can be cut and restored, and records traffic. */
export class Network {
  down = false;
  readonly sent: (string | Uint8Array)[] = [];
  readonly closeCodes: number[] = [];
  private sockets = new Set<WebSocket>();

  constructor(private readonly url: () => string) {}

  createSocket = (url: string): SocketLike => {
    const http = this.url().replace(/^ws/, 'http');
    // While down, dial a port nothing listens on.
    const target = this.down ? 'ws://127.0.0.1:1/' : url;
    const socket = new WebSocket(target, { origin: http });
    this.sockets.add(socket);
    socket.on('close', (code) => {
      this.sockets.delete(socket);
      if (!this.down) this.closeCodes.push(code);
    });
    const send = socket.send.bind(socket);
    socket.send = ((data: string | Uint8Array) => {
      this.sent.push(data);
      send(data);
    }) as typeof socket.send;
    return socket as unknown as SocketLike;
  };

  cut(): void {
    this.down = true;
    for (const socket of this.sockets) socket.terminate();
  }

  restore(): void {
    this.down = false;
  }
}

export interface Tab {
  board: RemoteBoard;
  net: Network;
  storageName: string;
}

export function openTab(
  serverUrl: () => string,
  id: string,
  options: OpenOptions & Tuning & { name?: string } = {},
): Tab {
  const net = new Network(serverUrl);
  const storageName = options.storageName ?? `tab-${++storageCounter}`;
  const board = new RemoteBoard(
    id,
    { name: options.name ?? 'tester', color: 'ink' },
    {
      serverUrl: serverUrl(),
      createSocket: net.createSocket,
      backoffBaseMs: 20,
      backoffMaxMs: 200,
      persist: false,
      ...options,
      storageName,
    },
  );
  return { board, net, storageName };
}

export const rect = (x = 0): NewShape => ({ kind: 'rect', pos: [x, 0], dim: [5, 5], color: 'ink', size: 's' });

export function add(board: RemoteBoard, shape: NewShape = rect()): string {
  const result = board.addShape(shape);
  if (!result.ok) throw new Error(result.reason);
  return result.ids[0]!;
}

export const until = (check: () => void, timeout = 10_000) => vi.waitFor(check, { timeout, interval: 10 });
export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export const saved = (...tabs: Tab[]) =>
  until(() => expect(tabs.map((t) => t.board.getStatus().state)).toEqual(tabs.map(() => 'saved')));
export const ids = (tab: Tab) => tab.board.getShapes().map((s) => s.id).sort();
/** Every client shows the same shapes. */
export const converged = (...tabs: Tab[]) =>
  until(() => {
    for (const tab of tabs.slice(1)) expect(tab.board.getShapes()).toEqual(tabs[0]!.board.getShapes());
  });
