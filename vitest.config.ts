import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    // Keep expected error logs (e.g. deliberately broken devices) out of the test output.
    env: { LOG_LEVEL: 'silent' },
    // End-to-end tests start the real server, which waits ~2s for retained MQTT messages.
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
