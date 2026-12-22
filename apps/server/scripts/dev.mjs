import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
execFileSync('node', ['scripts/assets.mjs'], { cwd: root, stdio: 'inherit' });

// The Vite dev server proxies /api here but keeps its own Origin.
const origins = 'http://localhost:5173,http://127.0.0.1:5173';
spawn('npx', ['wrangler', 'dev', '--ip', '127.0.0.1', '--var', `ALLOWED_ORIGINS:${origins}`, ...process.argv.slice(2)], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_CF_FETCH_ENABLED: 'false' },
}).on('exit', (code) => process.exit(code ?? 1));
