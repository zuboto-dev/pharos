import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // Allow sufficient headroom for SQLite/HTTP integration tests under concurrent workspace runs
    // without throttling root pnpm -r test concurrency.
    testTimeout: 30_000,
  },
});
