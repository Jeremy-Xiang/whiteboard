// Fills apps/server/dist: the web app if apps/web has one, else a placeholder.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const web = at('../../web/');
const out = at('../dist/');

// Tests only need the directory to exist, and must not depend on the web app.
const forTests = process.argv.includes('--if-missing');
if (forTests && existsSync(out)) process.exit(0);

rmSync(out, { recursive: true, force: true });
if (!forTests && existsSync(`${web}index.html`)) {
  execFileSync('npx', ['vite', 'build', '--outDir', out, '--emptyOutDir'], { cwd: web, stdio: 'inherit' });
} else {
  cpSync(at('../placeholder/'), out, { recursive: true });
}
