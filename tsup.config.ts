import { defineConfig } from 'tsup';

export default defineConfig([
  {
    // Library: CommonJS (dist/index.js + index.d.ts) and ESM (dist/index.mjs + index.d.mts).
    entry: { index: 'src/index.ts' },
    format: ['cjs', 'esm'],
    dts: true,
    target: 'node14',
    platform: 'node',
    sourcemap: true,
    clean: false,
    splitting: false,
    treeshake: true,
    keepNames: true
  },
  {
    // CLI: a single CommonJS file used by the `port-finder` bin.
    entry: { cli: 'src/cli.ts' },
    format: ['cjs'],
    dts: false,
    target: 'node14',
    platform: 'node',
    sourcemap: false,
    clean: false,
    keepNames: true
  }
]);
