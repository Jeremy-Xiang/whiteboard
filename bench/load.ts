/**
 * Steps up clients and rooms against a local `wrangler dev` until something degrades.
 * Server and load generator share one machine: local loopback, not edge latency.
 * Usage: npm run load -- [--seconds 10] [--out bench/results]
 *        --only 16x8x0.5,16x8x0.02 runs just those rooms x clients x strokes/s steps.
 *        --name load sets the output file name.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, release, totalmem } from 'node:os';
import { join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { parseArgs } from 'node:util';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { SYNC_STEP2, decodeSyncFrame, encodeStep1, encodeUpdate, newBoardId } from '../packages/protocol/src';
import { DevServer } from '../tests/integration/server';

const { values: args } = parseArgs({
  options: {
    seconds: { type: 'string', default: '10' },
    out: { type: 'string', default: 'bench/results' },
    name: { type: 'string', default: 'load' },
    only: { type: 'string' },
  },
});
const seconds = Number(args.seconds);

/** A step is degraded past this p95, or on any lost delivery or unexpected close. */
const SLOW_MS = 250;
const CURSOR_HZ = 10;
const STROKE_POINTS = 50;

interface Step {
  rooms: number;
  clients: number;
  strokesPerSecond: number;
}
const RAMPS: { name: string; steps: Step[] }[] = [
  { name: 'One room, more people', steps: [2, 4, 8, 16, 24, 32].map((clients) => ({ rooms: 1, clients, strokesPerSecond: 0.5 })) },
  { name: 'One full room, more drawing', steps: [1, 2, 4].map((strokesPerSecond) => ({ rooms: 1, clients: 32, strokesPerSecond })) },
  { name: 'More rooms of 8', steps: [2, 4, 8, 16, 32, 64, 128].map((rooms) => ({ rooms, clients: 8, strokesPerSecond: 0.5 })) },
];

const now = () => performance.now();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(check: () => boolean, ms: number): Promise<boolean> {
  const end = now() + ms;
  while (!check()) {
    if (now() > end) return false;
    await sleep(20);
  }
  return true;
}

/** Nearest rank. */
function percentile(sorted: number[], p: number): number | null {
  return sorted.length ? +sorted[Math.ceil(p * sorted.length) - 1]!.toFixed(1) : null;
}

/** CPU seconds used by the server's process group (wrangler and workerd). Linux only. */
function serverCpuSeconds(group: number): { workerd: number; wrangler: number } {
  const out = { workerd: 0, wrangler: 0 };
  const ticks = Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }));
  for (const pid of readdirSync('/proc').filter((n) => /^\d+$/.test(n))) {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const comm = stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')'));
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      if (Number(fields[2]) !== group) continue;
      out[comm.startsWith('workerd') ? 'workerd' : 'wrangler'] += (Number(fields[11]) + Number(fields[12])) / ticks;
    } catch {
      // Exited while being read.
    }
  }
  return out;
}

async function runStep({ rooms, clients, strokesPerSecond }: Step) {
  const server = new DevServer();
  await server.start();
  let closing = false;
  let closes = 0;
  const sentAt = new Map<string, number>();
  const strokeMs: number[] = [];
  const cursorMs: number[] = [];

  interface Client {
    socket: WebSocket;
    doc: Y.Doc;
    ready: boolean;
  }
  const open = (boardId: string, onMessage: (data: Buffer, binary: boolean) => void): Client => {
    const socket = new WebSocket(`${server.ws}/api/boards/${boardId}/ws?v=1`, { origin: server.http });
    const client: Client = { socket, doc: new Y.Doc(), ready: false };
    socket.on('message', onMessage);
    socket.on('error', () => {});
    socket.on('close', () => !closing && closes++);
    return client;
  };

  const boards = Array.from({ length: rooms }, () => newBoardId());
  const members: (Client & { room: number; i: number })[] = [];
  for (const [room, boardId] of boards.entries()) {
    for (let i = 0; i < clients; i++) {
      const client = open(boardId, (data, binary) => {
        const at = now();
        let key: string | undefined;
        if (binary) {
          key = /k\d+_\d+_\d+z/.exec(data.toString('latin1'))?.[0];
          const sent = key === undefined ? undefined : sentAt.get(key);
          if (sent !== undefined) strokeMs.push(at - sent);
          return;
        }
        const text = data.toString();
        if (text.startsWith('{"t":"welcome"')) member.ready = true;
        if (!text.startsWith('{"t":"presence"')) return;
        const [n, from] = JSON.parse(text).cursor as [number, number];
        const sent = sentAt.get(`c${room}_${from}_${n}`);
        if (sent !== undefined) cursorMs.push(at - sent);
      });
      const member = Object.assign(client, { room, i });
      member.socket.on('open', () => {
        member.socket.send(JSON.stringify({ t: 'hello', name: `c${i}`, color: 'ink' }));
        member.socket.send(encodeStep1(member.doc));
      });
      member.doc.on('update', (update: Uint8Array) => member.socket.send(encodeUpdate(update)));
      members.push(member);
    }
  }
  const connected = await waitFor(() => members.every((m) => m.ready), 60_000);
  await sleep(500);

  const loopDelay = monitorEventLoopDelay({ resolution: 10 });
  loopDelay.enable();
  const group = (server as unknown as { child: { pid: number } }).child.pid;
  const serverBefore = serverCpuSeconds(group);
  const cpuBefore = process.cpuUsage();
  const started = now();
  let strokes = 0;
  let moves = 0;
  const timers: NodeJS.Timeout[] = [];
  members.forEach((m, index) => {
    // Spread clients over each interval so they do not all send at once.
    const every = (ms: number, send: (n: number) => void) => {
      let n = 0;
      timers.push(setTimeout(() => timers.push(setInterval(() => send(++n), ms)), (index / members.length) * ms));
    };
    every(1000 / CURSOR_HZ, (n) => {
      if (m.socket.readyState !== WebSocket.OPEN) return;
      moves++;
      sentAt.set(`c${m.room}_${m.i}_${n}`, now());
      m.socket.send(JSON.stringify({ t: 'presence', cursor: [n, m.i], draft: null }));
    });
    every(1000 / strokesPerSecond, (n) => {
      if (m.socket.readyState !== WebSocket.OPEN) return;
      const id = `k${m.room}_${m.i}_${n}z`;
      const points = Array.from({ length: STROKE_POINTS * 3 }, (_, p) => (p % 97) + 0.25);
      strokes++;
      sentAt.set(id, now());
      m.doc.getMap('shapes').set(id, new Y.Map(Object.entries({ kind: 'stroke', pos: [0, 0], color: 'ink', size: 'm', z: n, points })));
    });
  });
  await sleep(seconds * 1000);
  for (const timer of timers) clearTimeout(timer);
  const elapsed = (now() - started) / 1000;
  const cpu = process.cpuUsage(cpuBefore);
  const serverAfter = serverCpuSeconds(group);
  loopDelay.disable();

  const expectedStrokes = strokes * (clients - 1);
  const expectedCursors = moves * (clients - 1);
  await waitFor(() => strokeMs.length >= expectedStrokes && cursorMs.length >= expectedCursors, 10_000);

  const closedDuringRun = closes;
  // A client joining afterwards must get every stroke from every room.
  let stored = 0;
  let joinMs = 0;
  for (const boardId of boards) {
    // A full room has no place for a newcomer until a member leaves.
    if (clients >= 32) {
      closing = true;
      members.find((m) => m.room === boards.indexOf(boardId))!.socket.close();
      await sleep(300);
    }
    const at = now();
    let done = false;
    const late = open(boardId, (data, binary) => {
      const frame = binary ? decodeSyncFrame(data) : null;
      if (frame?.type !== SYNC_STEP2) return;
      Y.applyUpdate(late.doc, frame.payload);
      done = true;
    });
    late.socket.on('open', () => late.socket.send(encodeStep1(late.doc)));
    await waitFor(() => done, 20_000);
    joinMs = Math.max(joinMs, now() - at);
    stored += late.doc.getMap('shapes').size;
  }
  closing = true;
  for (const m of members) m.socket.terminate();
  await server.dispose();

  strokeMs.sort((a, b) => a - b);
  cursorMs.sort((a, b) => a - b);
  const result = {
    rooms,
    clients,
    strokesPerSecond,
    stroke: { expected: expectedStrokes, delivered: strokeMs.length, p50: percentile(strokeMs, 0.5), p95: percentile(strokeMs, 0.95), p99: percentile(strokeMs, 0.99) },
    cursor: { expected: expectedCursors, delivered: cursorMs.length, p50: percentile(cursorMs, 0.5), p95: percentile(cursorMs, 0.95), p99: percentile(cursorMs, 0.99) },
    storedStrokes: stored,
    strokesSent: strokes,
    slowestJoinMs: Math.round(joinMs),
    unexpectedCloses: closedDuringRun,
    cpuCores: {
      workerd: +((serverAfter.workerd - serverBefore.workerd) / elapsed).toFixed(2),
      wrangler: +((serverAfter.wrangler - serverBefore.wrangler) / elapsed).toFixed(2),
      generator: +((cpu.user + cpu.system) / 1e6 / elapsed).toFixed(2),
    },
    generatorLoopDelayP99Ms: +(loopDelay.percentile(99) / 1e6).toFixed(1),
  };
  const reasons = [
    !connected && 'not all clients connected',
    expectedStrokes > 0 && (result.stroke.p95 ?? Infinity) > SLOW_MS && 'slow strokes',
    (result.cursor.p95 ?? Infinity) > SLOW_MS && 'slow cursors',
    result.stroke.delivered < expectedStrokes && 'lost stroke deliveries',
    result.cursor.delivered < expectedCursors && 'lost cursor deliveries',
    stored < strokes && 'strokes missing for a late joiner',
    closedDuringRun > 0 && 'unexpected closes',
  ].filter(Boolean) as string[];
  return { ...result, degraded: reasons };
}

const git = (...a: string[]) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const environment = {
  date: new Date().toISOString(),
  commit: git('rev-parse', 'HEAD'),
  uncommittedChanges: git('status', '--porcelain', '--', 'packages', 'apps/server', 'bench/load.ts', 'tests') !== '',
  cpu: `${cpus().length} x ${cpus()[0]!.model}`,
  ramGiB: +(totalmem() / 1024 ** 3).toFixed(1),
  os: `${process.platform} ${release()}`,
  node: process.version,
  command: `npm run load -- ${process.argv.slice(2).join(' ') || `--seconds ${seconds}`}`,
  loadAverage1mAtStart: +loadavg()[0]!.toFixed(2),
};

type Result = Awaited<ReturnType<typeof runStep>>;
const ramps: { name: string; results: Result[] }[] = [];
const chosen = args.only?.split(',').map((s) => {
  const [rooms, clients, strokesPerSecond] = s.split('x').map(Number) as [number, number, number];
  return { rooms, clients, strokesPerSecond };
});
for (const { name, steps } of chosen ? [{ name: 'Chosen steps', steps: chosen }] : RAMPS) {
  const results: Result[] = [];
  ramps.push({ name, results });
  for (const step of steps) {
    const result = await runStep(step);
    results.push(result);
    console.log(JSON.stringify(result));
    if (result.degraded.length && !chosen) break;
  }
}

const table = (results: Result[]) => `| Rooms x clients | Strokes/s each | Stroke p50 / p95 / p99 ms | Cursor p50 / p95 / p99 ms | Delivered: strokes, cursors | Late join ms | CPU cores: workerd, wrangler, generator | Degraded |
|---|---|---|---|---|---|---|---|
${results
  .map(
    (r) =>
      `| ${r.rooms} x ${r.clients} | ${r.strokesPerSecond} | ${r.stroke.p50} / ${r.stroke.p95} / ${r.stroke.p99} | ${r.cursor.p50} / ${r.cursor.p95} / ${r.cursor.p99} | ${r.stroke.delivered}/${r.stroke.expected}, ${r.cursor.delivered}/${r.cursor.expected} | ${r.slowestJoinMs} | ${r.cpuCores.workerd}, ${r.cpuCores.wrangler}, ${r.cpuCores.generator} | ${r.degraded.join(', ') || 'no'} |`,
  )
  .join('\n')}`;

mkdirSync(args.out, { recursive: true });
writeFileSync(
  join(args.out, `${args.name}.md`),
  `# Load ramp (local loopback, not edge latency)

The server (\`wrangler dev\`) and every client ran on one machine and shared its CPU.
All local rooms run in one server process, which is not how Cloudflare runs them.

| | |
|---|---|
${Object.entries(environment).map(([k, v]) => `| ${k} | ${v} |`).join('\n')}

Each client sent ${CURSOR_HZ} cursor moves a second and drew ${STROKE_POINTS}-point strokes at the rate shown, for ${seconds} s.
A step is degraded if either p95 passes ${SLOW_MS} ms, a delivery is missing, or a socket closes.${chosen ? '' : ' Each ramp stops at its first degraded step.'}

${ramps.map((r) => `## ${r.name}\n\n${table(r.results)}`).join('\n\n')}
`,
);
writeFileSync(join(args.out, `${args.name}.json`), JSON.stringify({ environment, ramps }, null, 2) + '\n');
console.log(`wrote ${args.out}/${args.name}.md`);
process.exit(0);
