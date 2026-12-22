import { execFileSync } from 'node:child_process';
import { defineConfig } from 'vitest/config';

// The dev server serves apps/server/dist, so build it first.
execFileSync('node', ['apps/server/scripts/assets.mjs'], { stdio: 'inherit' });

export default defineConfig({
  test: {
    include: ['tests/integration/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 90_000,
  },
});
