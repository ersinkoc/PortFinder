// Runs against the installed package archive (see scripts/check-package.mjs).
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const portFinder = require('@oxog/port-finder');
const { version } = require('@oxog/port-finder/package.json');

const assert = (condition, message) => {
  if (!condition) throw new Error(`smoke.cjs: ${message}`);
};

(async () => {
  const port = await portFinder.findPort({ start: 42000, host: '127.0.0.1' });
  assert(Number.isInteger(port), 'findPort');
  assert(typeof portFinder.addValidator === 'function', 'addValidator export');

  // The installed bin.
  const bin = join(
    __dirname,
    'node_modules',
    '@oxog',
    'port-finder',
    require('@oxog/port-finder/package.json').bin['port-finder']
  );
  const run = (...args) =>
    execFileSync(process.execPath, [bin, ...args], { encoding: 'utf8' }).trim();
  assert(run('--version') === version, '--version');
  assert(run('--help').includes('port-finder - Find available network ports'), '--help');
  const found = JSON.parse(run('--json', '--start', '43000', '--count', '2'));
  assert(found.ports.length === 2, '--count 2 --json');
  let failed = false;
  try {
    execFileSync(process.execPath, [bin, '--start', '0'], { stdio: 'pipe' });
  } catch (error) {
    failed = error.status === 1 && String(error.stderr).startsWith('Error:');
  }
  assert(failed, 'invalid input exits with code 1');
  console.log('smoke.cjs ok');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
