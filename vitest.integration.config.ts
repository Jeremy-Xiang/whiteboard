import { execFileSync } from 'node:child_process';
import { defineConfig } from 'vitest/config';

// wrangler refuses to start without the assets directory in its config.
execFileSync('node', ['apps/server/scripts/assets.mjs', '--if-missing'], { stdio: 'inherit' });

export default defineConfig({
  test: {
    include: ['tests/integration/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 90_000,
  },
});
