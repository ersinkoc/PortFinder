import { defineConfig } from 'tsup';

const shared = {
  // Keep the syntax level of the 1.x builds.
  target: 'node14',
  platform: 'node',
  // Class names stay as written (e.g. PortFinderError.name).
  keepNames: true,
  // dist/ is emptied by the build script: the configs build in parallel.
  clean: false,
} as const;

export default defineConfig([
  {
    ...shared,
    // Library: ESM (dist/index.js + index.d.ts) and CommonJS (dist/index.cjs + index.d.cts).
    entry: { index: 'src/index.ts' },
    format: ['esm', 'cjs'],
    dts: true,
    sourcemap: true,
    splitting: false,
    treeshake: true,
  },
  {
    ...shared,
    // CLI: a single ESM file at the 1.x bin path (dist/cli.js); the shebang is kept.
    entry: { cli: 'src/bin.ts' },
    format: ['esm'],
    dts: false,
    sourcemap: false,
  },
]);
