// Runs against the installed package archive (see scripts/check-package.mjs).
import { createServer } from 'node:net';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as esm from '@oxog/port-finder';

const require = createRequire(import.meta.url);
const cjs = require('@oxog/port-finder');
const assert = (condition, message) => {
  if (!condition) throw new Error(`smoke.mjs: ${message}`);
};
const listen = (port, host) =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen({ port, host }, () => resolve(server));
  });
const close = (server) => new Promise((resolve) => server.close(() => resolve()));

const { version } = JSON.parse(
  readFileSync(new URL('./node_modules/@oxog/port-finder/package.json', import.meta.url), 'utf8')
);
assert(esm.VERSION === version, `VERSION ${esm.VERSION} !== ${version}`);
assert(cjs.VERSION === version, 'CJS VERSION mismatch');

// README examples
const port = await esm.findPort({ start: 40000 });
assert(Number.isInteger(port) && port >= 40000, `findPort returned ${port}`);
const ports = await esm.findPorts(3, { start: 40000, consecutive: true });
assert(ports.length === 3 && ports[2] === ports[0] + 2, `findPorts returned ${ports}`);

// A port held by someone else is reported as taken.
const held = await listen(0, '127.0.0.1');
const heldPort = held.address().port;
assert((await esm.isPortAvailable(heldPort)) === false, 'held port reported available');
assert((await esm.getPortStatus(heldPort, '127.0.0.1')) === 'in-use', 'held port status');
await close(held);

// Errors are PortFinderError instances with codes.
try {
  await esm.findPort({ validators: ['nope'] });
  throw new Error('expected UNKNOWN_VALIDATOR');
} catch (error) {
  assert(
    error instanceof esm.PortFinderError && error.code === 'UNKNOWN_VALIDATOR',
    `got ${error}`
  );
}

// Reservations hold the port until released and are never shared.
const [a, b] = await Promise.all([
  esm.reservePort({ start: 41000 }),
  esm.reservePort({ start: 41000 }),
]);
assert(a.port !== b.port, 'concurrent reservations share a port');
await Promise.all([a.release(), b.release()]);
console.log('smoke.mjs ok');
