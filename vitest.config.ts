import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    setupFiles: process.env.GPTB_GLOBAL_WASM === '1' ? ['tests/wasm-global-setup.ts'] : [],
    testTimeout: 30000,
  },
});
