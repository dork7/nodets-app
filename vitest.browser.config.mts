import { defineConfig } from 'vitest/config';

// Runs against the production build in a real browser: `npm run test:browser`.
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    // Each file starts its own copy of the app.
    fileParallelism: false,
    include: ['src/**/*.browser.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 180_000,
  },
});
