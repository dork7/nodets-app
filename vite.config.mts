import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      exclude: ['**/node_modules/**', '**/commitlint.config.ts', '**/release.config.cjs', '**/index.ts'],
    },
    // Needs a build and a browser: npm run test:browser
    exclude: [...configDefaults.exclude, '**/*.browser.test.ts'],
    globals: true,
    restoreMocks: true,
    mockReset: true,
  },
  resolve: { tsconfigPaths: true },
});
