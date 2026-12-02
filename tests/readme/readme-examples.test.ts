/**
 * README examples, verbatim. Every ```javascript block of README.md is reproduced below
 * between `README` markers and run. The lines that load a module (`require()` / `import`)
 * are left out: the package functions are imported at the top of this file from the
 * package source, and the `http` module the reservation example uses is a stand-in declared
 * before it. Names the examples take for granted (`handler`) are declared just before each
 * block. A line marked `// (test)` inside a block is not part of the README (the drift
 * guard leaves it out); it only uses a value the example computes and leaves unused.
 *
 * No real socket is bound: `net.createServer` is replaced at the package's own seam by an
 * in-memory port table (ports below 1024 need privileges, a few ports are taken), so the
 * results do not depend on the machine running the tests.
 *
 * The drift guard at the bottom fails when the README changes without this file, and checks
 * that every name a README block loads is exported by the package.
 */
import { describe, it, expect, expectTypeOf, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import type * as net from 'net';
import {
  findPort,
  findPorts,
  isPortAvailable,
  getPortStatus,
  reservePort,
  addValidator,
  removeValidator,
  PortFinderError,
  type PortFinderOptions,
  type PortReservation,
} from '../../src/index';

/** The in-memory port table that stands in for the host's sockets. */
const table = vi.hoisted(() => ({
  /** Ports something else holds, with the addresses it holds them on. */
  taken: new Map<number, readonly string[]>(),
  /** `address:port` pairs currently bound by the package's own (fake) servers. */
  bound: new Set<string>(),
}));

vi.mock('net', async (importOriginal) => {
  const actual = await importOriginal<typeof net>();
  const { EventEmitter } = await import('events');
  class FakeServer extends EventEmitter {
    private key: string | undefined;
    private port = 0;
    listen(options: { port: number; host: string }): this {
      process.nextTick(() => {
        const key = `${options.host}:${options.port}`;
        const code =
          options.port < 1024
            ? 'EACCES'
            : table.taken.get(options.port)?.includes(options.host) || table.bound.has(key)
              ? 'EADDRINUSE'
              : undefined;
        if (code) {
          this.emit('error', Object.assign(new Error(`listen ${code} ${key}`), { code }));
          return;
        }
        table.bound.add(key);
        this.key = key;
        this.port = options.port;
        this.emit('listening');
      });
      return this;
    }
    close(callback?: () => void): this {
      if (this.key) table.bound.delete(this.key);
      this.key = undefined;
      if (callback) process.nextTick(callback);
      return this;
    }
    unref(): this {
      return this;
    }
    address(): { port: number } {
      return { port: this.port };
    }
  }
  const createServer = () => new FakeServer();
  return { ...actual, createServer, default: { ...actual, createServer } };
});

const EVERYWHERE = ['::', '0.0.0.0', '127.0.0.1', '::1'];

beforeEach(() => {
  table.taken.clear();
  table.bound.clear();
  // A dev server on 3000 and 3001, a proxy on 8000 and 8080
  for (const port of [3000, 3001, 8000, 8080]) table.taken.set(port, EVERYWHERE);
});

afterEach(() => {
  vi.restoreAllMocks();
  // Every probe and reservation socket was closed again
  expect([...table.bound]).toEqual([]);
});

function captureLogs(method: 'log' | 'error' = 'log'): unknown[][] {
  const logs: unknown[][] = [];
  vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
    logs.push(args);
  });
  return logs;
}

describe('README examples', () => {
  it('Finding a single port', async () => {
    const logs = captureLogs();
    // README:begin
    // Find any available port starting from 3000
    const port = await findPort();
    console.log(`Found available port: ${port}`);

    // Find port with options
    const apiPort = await findPort({
      start: 8000,
      end: 9000,
      exclude: [8080, 8443],
      host: '127.0.0.1'
    });
    // README:end
    expect(port).toBe(3002);
    expect(logs).toEqual([['Found available port: 3002']]);
    expect(apiPort).toBe(8001);
  });

  it('Finding multiple ports', async () => {
    table.taken.set(4001, EVERYWHERE);
    const logs = captureLogs();
    // README:begin
    // Find 3 available ports
    const ports = await findPorts(3);
    console.log(`Found ports: ${ports.join(', ')}`);

    // Find 3 consecutive ports
    const consecutivePorts = await findPorts(3, {
      start: 4000,
      consecutive: true
    });
    console.log(`Found consecutive ports: ${consecutivePorts.join(', ')}`);
    // README:end
    expect(logs).toEqual([
      ['Found ports: 3002, 3003, 3004'],
      // 4000 is free, but 4001 is taken: the first run of 3 starts after it
      ['Found consecutive ports: 4002, 4003, 4004'],
    ]);
  });

  it('Checking port availability', async () => {
    const logs = captureLogs();
    // README:begin
    const available = await isPortAvailable(3000);
    console.log(`Port 3000 is ${available ? 'available' : 'in use'}`);

    // 'available' | 'in-use' | 'permission-denied' (privileged port without root)
    const status = await getPortStatus(80);
    // README:end
    expect(logs).toEqual([['Port 3000 is in use']]);
    expect(status).toBe('permission-denied');
    expect(await getPortStatus(3000)).toBe('in-use');
    expect(await getPortStatus(3002)).toBe('available');
  });

  it('Which addresses are checked (README prose)', async () => {
    // Free on 0.0.0.0, taken on ::1 (a dev server listening on `localhost`)
    table.taken.set(5000, ['::1']);
    expect(await isPortAvailable(5000)).toBe(false);
    expect(await isPortAvailable(5000, '0.0.0.0')).toBe(true);
    expect(await findPort({ start: 5000 })).toBe(5001);
    // A host that cannot be bound at all rejects instead of reporting every port taken
    const error = await findPort({ host: 'invalid.invalid' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PortFinderError);
    expect((error as PortFinderError).code).toBe('CHECK_FAILED');
  });

  it('Timeouts', async () => {
    // README:begin
    const port = await findPort({ start: 8000, timeout: 500 });
    const free = await isPortAvailable(8080, '127.0.0.1', { timeout: 500 });
    // README:end
    expect(port).toBe(8001);
    expect(free).toBe(false);
  });

  it('Avoiding races: reserving a port', async () => {
    const handler = vi.fn();
    const listened: { port: number; boundByReservation: boolean }[] = [];
    // Stands in for `require('http')`: records the port and whether the reservation still held it
    const http = {
      createServer: (requestListener: typeof handler) => {
        expect(requestListener).toBe(handler);
        return {
          listen: (port: number) => {
            listened.push({ port, boundByReservation: table.bound.has(`::${port}`) });
          },
        };
      },
    };
    // README:begin
    const reservation = await reservePort({ start: 8000 });
    // ... hand reservation.port to whatever needs to know it ...
    const concurrent = await reservePort({ start: 8000 }); // (test)
    await reservation.release(); // release right before binding
    http.createServer(handler).listen(reservation.port);
    // README:end
    expect(reservation.port).toBe(8001);
    // A concurrent reservation never gets the same port
    expect(concurrent.port).toBe(8002);
    expect(listened).toEqual([{ port: 8001, boundByReservation: false }]);
    // release() can be called more than once
    await reservation.release();
    await concurrent.release();
  });

  it('Custom Validators', async () => {
    table.taken.set(3002, EVERYWHERE);
    // README:begin
    // Add a custom validator
    addValidator('even-only', (port) => port % 2 === 0);

    // Use the validator
    const port = await findPort({
      validators: ['even-only', 'privileged']
    });

    // Remove validator when done
    removeValidator('even-only');
    // README:end
    expect(port).toBe(3004);
    const error = await findPort({ validators: ['even-only'] }).catch((e: unknown) => e);
    expect((error as PortFinderError).code).toBe('UNKNOWN_VALIDATOR');
  });

  it('API Reference: Types (README fragment, see the drift guard)', () => {
    // The README declarations, as written there
    interface ReadmePortFinderOptions {
      start?: number;       // Starting port (default: 3000)
      end?: number;         // Ending port (default: 65535)
      exclude?: number[];   // Ports to exclude from search
      host?: string;        // Host to check (default: all wildcard + loopback addresses)
      consecutive?: boolean; // For findPorts, whether ports must be consecutive
      validators?: string[]; // Named validators to apply
      timeout?: number;      // Limit in ms for each port check (default: 2000)
    }
    interface ReadmePortReservation {
      readonly port: number;
      readonly host: string | undefined;
      release(): Promise<void>;
    }
    expectTypeOf<PortFinderOptions>().toEqualTypeOf<ReadmePortFinderOptions>();
    expectTypeOf<PortReservation>().toEqualTypeOf<ReadmePortReservation>();
    expectTypeOf<PortFinderError>().toExtend<Error>();
    expectTypeOf<PortFinderError['code']>().toEqualTypeOf<string>();
    expectTypeOf<PortFinderError['details']>().toEqualTypeOf<unknown>();
    const error = new PortFinderError('message', 'TIMEOUT', { port: 1 });
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ name: 'PortFinderError', code: 'TIMEOUT', details: { port: 1 } });
  });

  it('Error Handling', async () => {
    const logs = captureLogs('error');
    // README:begin
    try {
      const port = await findPort({ start: 80, end: 80 });
      expect.unreachable(`found ${port}`); // (test)
    } catch (error) {
      if (error instanceof PortFinderError && error.code === 'NO_AVAILABLE_PORT') {
        console.error('No available port found in the specified range');
      }
    }
    // README:end
    // Port 80 needs privileges this process does not have: it does not count as available
    expect(logs).toEqual([['No available port found in the specified range']]);
  });
});

describe('README drift guard', () => {
  const readme = readFileSync(join(__dirname, '..', '..', 'README.md'), 'utf8');
  const blocks = [...readme.matchAll(/```(?:typescript|ts|js|javascript)\n([\s\S]*?)```/g)].map(
    (m) => m[1]!
  );
  const isLoad = (line: string) => /^import |^const .* = require\(/.test(line);
  const normalize = (text: string) =>
    text
      .split('\n')
      .filter((line) => !isLoad(line) && line !== '// or')
      .join('\n')
      .replace(/\s+/g, ' ')
      .trim();
  /** README blocks that are not code to run, each with the reason. */
  const FRAGMENTS = new Map([
    [
      normalize(`interface PortFinderOptions {
  start?: number;       // Starting port (default: 3000)
  end?: number;         // Ending port (default: 65535)
  exclude?: number[];   // Ports to exclude from search
  host?: string;        // Host to check (default: all wildcard + loopback addresses)
  consecutive?: boolean; // For findPorts, whether ports must be consecutive
  validators?: string[]; // Named validators to apply
  timeout?: number;      // Limit in ms for each port check (default: 2000)
}

interface PortReservation {
  readonly port: number;
  readonly host: string | undefined;
  release(): Promise<void>;
}

class PortFinderError extends Error {
  readonly code: string;
  readonly details?: unknown;
}`),
      'API reference: type declarations, compared with the exported types in "API Reference: Types"',
    ],
  ]);
  /** Every line of the README that loads a module, in order. */
  const README_LOADS = [
    "const { findPort } = require('@oxog/port-finder');",
    "import { findPort } from '@oxog/port-finder';",
    "const { findPorts } = require('@oxog/port-finder');",
    "const { isPortAvailable, getPortStatus } = require('@oxog/port-finder');",
    "const http = require('http');",
    "const { reservePort } = require('@oxog/port-finder');",
    "const { addValidator, removeValidator, findPort } = require('@oxog/port-finder');",
    "const { findPort, PortFinderError } = require('@oxog/port-finder');",
  ];

  it('every README example is reproduced verbatim in this file', () => {
    const source = readFileSync(join(__dirname, 'readme-examples.test.ts'), 'utf8');
    // lines marked "(test)" are not part of the README
    const reproduced = [...source.matchAll(/\/\/ README:begin\n([\s\S]*?)\/\/ README:end/g)].map((m) =>
      normalize(m[1]!.replace(/^.*\/\/ \(test\).*\n/gm, ''))
    );
    const code = blocks.map(normalize);
    expect(code.filter((text) => FRAGMENTS.has(text))).toEqual([...FRAGMENTS.keys()]);
    for (const text of code) {
      if (!FRAGMENTS.has(text)) expect(reproduced, text.slice(0, 60)).toContain(text);
    }
    expect(blocks).toHaveLength(8);
    expect(reproduced).toHaveLength(7);
  });

  it('README lines that load a module are the recorded ones', () => {
    const loads = blocks.flatMap((block) => block.split('\n').filter(isLoad));
    expect(loads).toEqual(README_LOADS);
  });

  it('every name a README block loads is exported by the package', async () => {
    const entry = (await import('../../src/index')) as Record<string, unknown>;
    let names = 0;
    for (const line of README_LOADS) {
      const m = /^(?:const|import) \{([^}]*)\} (?:= require\(|from )'([^']+)'/.exec(line);
      if (!m) continue;
      expect(m[2]).toBe('@oxog/port-finder');
      for (const name of m[1]!.split(',').map((n) => n.trim())) {
        expect(entry, name).toHaveProperty(name);
        names++;
      }
    }
    expect(names).toBe(11);
  });
});
