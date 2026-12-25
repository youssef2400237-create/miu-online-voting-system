import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globalSetup: ['tests/global-setup.js'],
    setupFiles: ['tests/setup-env.js'],
    include: ['tests/**/*.test.js'],
    // All suites share one MySQL test database, so files run one after another.
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 30000
  }
});
