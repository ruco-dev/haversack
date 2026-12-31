import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Tests live next to the code (src/**/*.test.ts) or in test/.
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    environment: 'node',
    // Every test file gets its own conversations folder, never the real one in the home folder.
    setupFiles: ['test/setup-data-dir.ts'],
    // Storage tests touch the filesystem and Git; keep them isolated per file.
    pool: 'forks',
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts'],
    },
  },
});
