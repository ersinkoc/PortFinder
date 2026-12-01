#!/usr/bin/env node
// The `port-finder` executable (package.json "bin" → dist/cli.js).
import { main } from './cli';

void main(process.argv.slice(2)).then((code) => {
  // exitCode instead of process.exit() so piped output is never cut off.
  process.exitCode = code;
});
