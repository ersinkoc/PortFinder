import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Tests bind real sockets; running files one at a time keeps port ranges from colliding.
    fileParallelism: false,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // The executable wrapper is run by the packed-archive smoke tests (tests/package).
      exclude: ['src/**/*.d.ts', 'src/bin.ts'],
      reporter: ['text', 'lcov', 'html'],
      // Enforced by `npm run test:coverage`; the 1.x jest thresholds.
      thresholds: {
        branches: 100,
        functions: 100,
        lines: 100,
        statements: 100,
      },
    },
  },
});
