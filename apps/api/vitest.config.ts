import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'api',
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // Must run before any engine module loads: points DATA_DIR at a throwaway folder.
    setupFiles: ['test/helpers/isolatedDataDir.ts'],
    // DuckDB is a native module: one process per test file keeps workspaces and handles apart.
    pool: 'forks',
    testTimeout: 60_000,
    hookTimeout: 120_000
  }
});
