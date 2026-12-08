import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/{unit,integration}/**/*.{test,spec}.{js,mjs,cjs}'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'lcov'],
      reportsDirectory: './coverage',
      include: ['src/**/*.js'],
      exclude: ['**/*.test.js', '**/*.spec.js', '**/tests/**'],
    },
  },
});
