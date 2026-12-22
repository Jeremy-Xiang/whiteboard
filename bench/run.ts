/**
 * Load and latency bench against a local `wrangler dev` server.
 * Usage: npm run bench -- [--seconds 20] [--out bench/results]
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, release, totalmem } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { parseArgs } from 'node:util';
import WebSocket from 'ws';
import { RemoteBoard } from '../packages/client/src/board';
import { newBoardId, type SocketLike } from '../packages/client/src';
import { DevServer } from '../tests/integration/server';

const { values: args } = parseArgs({
  options: { seconds: { type: 'string', default: '20' }, out: { type: 'string', default: 'bench/results' } },
});
const seconds = Number(args.seconds);

const SCENARIOS = [
  { rooms: 1, clients: 2 },
  { rooms: 1, clients: 8 },
  { rooms: 1, clients: 32 },
  { rooms: 4, clients: 8 },
  { rooms: 8, clients: 4 },
];
/** Each client: one cursor move per interval and one committed stroke per interval. */
const CURSOR_MS = 110;
const STROKE_MS = 1000;
const STROKE_POINTS = 50;

const now = () => performance.now();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(check: () => boolean, ms = 60_000): Promise<boolean> {
  const end = now() + ms;
  while (!check()) {
    if (now() > end) return false;
    await sleep(20);
  }
  return true;
}

function percentiles(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  // Nearest rank.
  const at = (p: number) => (sorted.length ? +sorted[Math.ceil(p * sorted.length) - 1]!.toFixed(1) : null);
  return { n: sorted.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) };
}

async function runScenario({ rooms, clients }: (typeof SCENARIOS)[number]) {
  const server = new DevServer();
  await server.start();
  let measuring = false;
  let framesSent = 0;
  let framesReceived = 0;
  let unexpectedCloses = 0;
  let closing = false;
  const strokeSent = new Map<string, number>();
  const cursorSent = new Map<string, number>();
  const strokeLatency: number[] = [];
  const cursorLatency: number[] = [];

  const open = (boardId: string, name: string) => {
    const createSocket = (url: string): SocketLike => {
      const socket = new WebSocket(url, { origin: server.http });
      const send = socket.send.bind(socket);
      socket.send = ((data: string | Uint8Array) => {
        if (measuring) framesSent++;
        // Stamp cursor moves as they leave, after the client's own throttle.
        if (typeof data === 'string' && data.startsWith('{"t":"presence"')) {
          const cursor = JSON.parse(data).cursor;
          if (cursor) cursorSent.set(`${boardId}:${cursor[0]}:${cursor[1]}`, now());
        }
        send(data);
      }) as typeof socket.send;
      socket.on('message', () => measuring && framesReceived++);
      socket.on('close', () => !closing && unexpectedCloses++);
      return socket as unknown as SocketLike;
    };
    return new RemoteBoard(boardId, { name, color: 'ink' }, { serverUrl: server.ws, createSocket, persist: false });
  };

  const boards = Array.from({ length: rooms }, () => newBoardId());
  const members = boards.flatMap((boardId) =>
    Array.from({ length: clients }, (_, i) => ({ boardId, i, board: open(boardId, `c${i}`) })),
  );
  const ready = await waitFor(() =>
    members.every((m) => m.board.getStatus().state === 'saved' && m.board.getPeers().length === clients - 1),
  );
  if (!ready) throw new Error('clients did not connect');

  for (const { boardId, board } of members) {
    const seenShapes = new Set<string>();
    board.subscribe(() => {
      const at = now();
      for (const shape of board.getShapes()) {
        if (seenShapes.has(shape.id)) continue;
        seenShapes.add(shape.id);
        const sent = strokeSent.get(shape.id);
        if (sent !== undefined && at > sent) strokeLatency.push(at - sent);
      }
    });
    // A sender must not count its own strokes.
    const add = board.addShape.bind(board);
    board.addShape = (shape) => {
      seenShapes.add(shape.id!);
      strokeSent.set(shape.id!, now());
      return add(shape);
    };
    const seenCursors = new Map<string, string>();
    board.subscribePeers(() => {
      const at = now();
      for (const peer of board.getPeers()) {
        if (!peer.cursor) continue;
        const key = `${boardId}:${peer.cursor[0]}:${peer.cursor[1]}`;
        if (seenCursors.get(peer.peerId) === key) continue;
        seenCursors.set(peer.peerId, key);
        const sent = cursorSent.get(key);
        if (sent !== undefined) cursorLatency.push(at - sent);
      }
    });
  }

  measuring = true;
  const started = now();
  const loopDelay = monitorEventLoopDelay({ resolution: 10 });
  loopDelay.enable();
  const cpuBefore = process.cpuUsage();
  let strokes = 0;
  const timers: NodeJS.Timeout[] = [];
  members.forEach(({ board, i }, index) => {
    // Spread clients over the interval so they do not all send at once.
    const offset = index / members.length;
    let moves = 0;
    let drawn = 0;
    timers.push(
      setTimeout(() => {
        timers.push(setInterval(() => board.setPresence({ cursor: [++moves, i], draft: null }), CURSOR_MS));
      }, offset * CURSOR_MS),
      setTimeout(() => {
        timers.push(
          setInterval(() => {
            const points = Array.from({ length: STROKE_POINTS }, (_, p) => [p * 3 + 0.25, (p % 7) + 0.5, 0.5]).flat();
            board.addShape({
              id: `s${index}-${drawn++}`,
              kind: 'stroke',
              pos: [i * 10, drawn],
              points,
              color: 'ink',
              size: 'm',
            });
            strokes++;
          }, STROKE_MS),
        );
      }, offset * STROKE_MS),
    );
  });
  await sleep(seconds * 1000);
  for (const timer of timers) clearTimeout(timer);
  const elapsed = (now() - started) / 1000;
  const cpu = process.cpuUsage(cpuBefore);
  loopDelay.disable();
  const loadGenerator = {
    cpuCores: +((cpu.user + cpu.system) / 1e6 / elapsed).toFixed(2),
    eventLoopDelayP99Ms: +(loopDelay.percentile(99) / 1e6).toFixed(1),
  };
  const sentInWindow = framesSent;
  const receivedInWindow = framesReceived;
  measuring = false;

  const expectedStrokes = strokes * (clients - 1);
  await waitFor(() => members.every((m) => m.board.getStatus().state === 'saved'));
  await waitFor(() => strokeLatency.length >= expectedStrokes);
  await sleep(500);

  // Convergence: everyone in a room agrees, and so does a client that joins afterwards.
  const views = boards.map((boardId) => {
    const room = members.filter((m) => m.boardId === boardId).map((m) => JSON.stringify(m.board.getShapes()));
    return { boardId, view: room[0]!, agree: room.every((v) => v === room[0]) };
  });
  let converged = views.every((v) => v.agree) && strokes > 0;
  closing = true;
  await Promise.all(members.map((m) => m.board.destroy()));
  for (const { boardId, view } of views) {
    const late = open(boardId, 'late');
    converged &&= await waitFor(() => late.getStatus().state === 'saved', 10_000);
    converged &&= JSON.stringify(late.getShapes()) === view && late.getShapes().length === strokes / rooms;
    await late.destroy();
  }
  await sleep(300);
  await server.stop();
  const storage = readStorage(server.persistDir);
  await server.dispose();

  return {
    rooms,
    clientsPerRoom: clients,
    seconds: +elapsed.toFixed(1),
    strokesSent: strokes,
    strokeDeliveries: { expected: expectedStrokes, measured: strokeLatency.length },
    strokeLatencyMs: percentiles(strokeLatency),
    cursorLatencyMs: percentiles(cursorLatency),
    cursorMovesSent: cursorSent.size,
    framesPerSecond: { sentByClients: Math.round(sentInWindow / elapsed), receivedByClients: Math.round(receivedInWindow / elapsed) },
    unexpectedCloses,
    loadGenerator,
    converged,
    storage,
  };
}

/** Reads the Durable Object SQLite files the local server wrote. */
function readStorage(dir: string) {
  const total = { objects: 0, logRows: 0, snapshotRows: 0, dataBytes: 0, fileBytes: 0 };
  for (const name of readdirSync(dir, { recursive: true }) as string[]) {
    if (!name.endsWith('.sqlite')) continue;
    const path = join(dir, name);
    const db = new DatabaseSync(path);
    const has = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN ('log','snapshot')").get()!;
    if (has.n === 2) {
      const stat = (table: string) =>
        db.prepare(`SELECT COUNT(*) AS rows, COALESCE(SUM(length(data)), 0) AS bytes FROM ${table}`).get()!;
      const log = stat('log');
      const snapshot = stat('snapshot');
      total.objects++;
      total.logRows += Number(log.rows);
      total.snapshotRows += Number(snapshot.rows);
      total.dataBytes += Number(log.bytes) + Number(snapshot.bytes);
      for (const suffix of ['', '-wal']) total.fileBytes += statSync(path + suffix, { throwIfNoEntry: false })?.size ?? 0;
    }
    db.close();
  }
  return total;
}

const git = (...a: string[]) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const version = (pkg: string) =>
  execFileSync('node', ['-p', `require('./node_modules/${pkg}/package.json').version`], { encoding: 'utf8' }).trim();

const environment = {
  date: new Date().toISOString(),
  commit: git('rev-parse', 'HEAD'),
  // Only the paths this bench exercises.
  uncommittedChanges: git('status', '--porcelain', '--', 'packages', 'apps/server', 'bench', 'tests') !== '',
  cpu: `${cpus().length} x ${cpus()[0]!.model}`,
  ramGiB: +(totalmem() / 1024 ** 3).toFixed(1),
  os: `${process.platform} ${release()}`,
  node: process.version,
  wrangler: version('wrangler'),
  workerd: version('workerd'),
  command: `npm run bench -- --seconds ${seconds}`,
  // Other work on the machine skews timings.
  loadAverage1mAtStart: +loadavg()[0]!.toFixed(2),
};

const results = [];
for (const scenario of SCENARIOS) {
  console.log(`running ${scenario.rooms} room(s) x ${scenario.clients} clients for ${seconds} s`);
  results.push(await runScenario(scenario));
  console.log(JSON.stringify(results.at(-1)));
}

const cell = (p: ReturnType<typeof percentiles>) => `${p.p50} / ${p.p95} / ${p.p99}`;
const report = `# Bench report (local loopback, not edge latency)

Server (\`wrangler dev\`) and all clients ran on one machine and shared its CPU. These
figures say nothing about internet or Cloudflare edge latency. There is no pass or fail
threshold on speed.

| | |
|---|---|
${Object.entries(environment).map(([k, v]) => `| ${k} | ${v} |`).join('\n')}

## Workload

Each client moved its cursor every ${CURSOR_MS} ms and committed one ${STROKE_POINTS}-point stroke every
${STROKE_MS} ms, for ${seconds} s per scenario. A fresh server and storage for each scenario.

- Stroke latency: \`addShape\` on the sender to the shape appearing on a peer. Goes through storage.
- Cursor latency: the sender's socket send to the peer's client applying it. Relayed, not stored.
- One clock: all clients are in one process, so their own event loop delay is included.
- Percentiles are nearest rank over every delivery, in milliseconds.
- The load generator's CPU and event loop delay are listed: where they are high, latency
  includes time spent waiting inside the generator, not only in the server.

## Results

| Rooms x clients | Strokes delivered / expected | Stroke p50 / p95 / p99 (ms) | Cursor p50 / p95 / p99 (ms) | Frames/s sent, received | Generator CPU (cores) / loop delay p99 (ms) | Unexpected closes | Converged |
|---|---|---|---|---|---|---|---|
${results
  .map(
    (r) =>
      `| ${r.rooms} x ${r.clientsPerRoom} | ${r.strokeDeliveries.measured} / ${r.strokeDeliveries.expected} | ${cell(r.strokeLatencyMs)} | ${cell(r.cursorLatencyMs)} | ${r.framesPerSecond.sentByClients}, ${r.framesPerSecond.receivedByClients} | ${r.loadGenerator.cpuCores} / ${r.loadGenerator.eventLoopDelayP99Ms} | ${r.unexpectedCloses} | ${r.converged ? 'yes' : 'NO'} |`,
  )
  .join('\n')}

## Storage at the end of each scenario

Rows present and bytes, read from the local SQLite files. This is not a count of rows written.

| Rooms x clients | Strokes | Log rows | Snapshot rows | Stored data bytes | SQLite file bytes |
|---|---|---|---|---|---|
${results
  .map(
    (r) =>
      `| ${r.rooms} x ${r.clientsPerRoom} | ${r.strokesSent} | ${r.storage.logRows} | ${r.storage.snapshotRows} | ${r.storage.dataBytes} | ${r.storage.fileBytes} |`,
  )
  .join('\n')}
`;

mkdirSync(args.out, { recursive: true });
writeFileSync(join(args.out, 'report.md'), report);
writeFileSync(join(args.out, 'report.json'), JSON.stringify({ environment, results }, null, 2) + '\n');
console.log(`wrote ${args.out}/report.md`);
process.exit(0);
