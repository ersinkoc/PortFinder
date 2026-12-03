import { describe, it, expect, afterEach } from 'vitest';
import { Server } from 'net';
import {
  validatePort,
  validatePortRange,
  checkPort,
  getPortStatus,
  scanPorts,
  scanPortsParallel,
  resolveTargets,
  classifyBindError,
  probeTargets,
  reservedPorts,
  holdPort,
  reserve,
  type ProbeTarget,
  DEFAULT_HOSTS,
  DEFAULT_TIMEOUT,
  validateTimeout,
} from '../src/core';
import { PortFinderError } from '../src/types';
import {
  listen,
  close,
  portOf,
  ephemeralPort,
  openServerHandles,
  hasIPv6Loopback,
  privilegedPortsRestricted,
  itIf,
} from './helpers';

const ipv6 = hasIPv6Loopback();

async function rejection(promise: Promise<unknown>): Promise<PortFinderError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(PortFinderError);
    return error as PortFinderError;
  }
  throw new Error('expected the promise to reject');
}

function thrown(fn: () => unknown): PortFinderError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(PortFinderError);
    return error as PortFinderError;
  }
  throw new Error('expected the call to throw');
}

describe('core', () => {
  let servers: Server[] = [];
  const hold = async (port: number, host: string): Promise<Server> => {
    const server = await listen(port, host);
    servers.push(server);
    return server;
  };

  afterEach(async () => {
    await Promise.all(servers.map(close));
    servers = [];
  });

  describe('validatePort', () => {
    it('accepts integers between 1 and 65535', () => {
      for (const port of [1, 80, 3000, 65535]) {
        expect(() => validatePort(port)).not.toThrow();
      }
    });

    it.each([0, -1, 65536, 1.5, NaN, Infinity])('rejects %p with INVALID_PORT', (port) => {
      expect(thrown(() => validatePort(port)).code).toBe('INVALID_PORT');
    });
  });

  describe('validatePortRange', () => {
    it('accepts valid ranges', () => {
      expect(() => validatePortRange(1, 100)).not.toThrow();
      expect(() => validatePortRange(3000, 3000)).not.toThrow();
      expect(() => validatePortRange(1, 65535)).not.toThrow();
    });

    it('rejects start > end with INVALID_RANGE', () => {
      expect(thrown(() => validatePortRange(100, 50)).code).toBe('INVALID_RANGE');
    });

    it('rejects out-of-range or fractional bounds with INVALID_PORT', () => {
      expect(thrown(() => validatePortRange(0, 100)).code).toBe('INVALID_PORT');
      expect(thrown(() => validatePortRange(100, 70000)).code).toBe('INVALID_PORT');
      expect(thrown(() => validatePortRange(100.5, 200)).code).toBe('INVALID_PORT');
    });
  });

  describe('classifyBindError', () => {
    it('separates in-use, permission and unsupported-address errors', () => {
      expect(classifyBindError('EADDRINUSE', false)).toBe('in-use');
      expect(classifyBindError('EACCES', false)).toBe('permission-denied');
      expect(classifyBindError('EPERM', false)).toBe('permission-denied');
      expect(classifyBindError('EAFNOSUPPORT', true)).toBe('skip');
      expect(classifyBindError('EADDRNOTAVAIL', true)).toBe('skip');
      expect(classifyBindError('EADDRNOTAVAIL', false)).toBe('error');
      expect(classifyBindError('EMFILE', true)).toBe('error');
      expect(classifyBindError(undefined, true)).toBe('error');
    });
  });

  describe('resolveTargets', () => {
    it('checks every wildcard and loopback address by default, IPv6 ones optional', async () => {
      const targets = await resolveTargets();
      expect(targets.map((target) => target.address)).toEqual([...DEFAULT_HOSTS]);
      expect(targets.filter((target) => target.optional).map((target) => target.address)).toEqual([
        '::',
        '::1',
      ]);
    });

    it('uses IP literals as given', async () => {
      expect(await resolveTargets('127.0.0.1')).toEqual([
        { address: '127.0.0.1', optional: false },
      ]);
      expect(await resolveTargets('::1')).toEqual([{ address: '::1', optional: false }]);
    });

    it('resolves host names once', async () => {
      const [target] = await resolveTargets('localhost');
      expect(['127.0.0.1', '::1']).toContain(target?.address);
    });

    it('rejects empty or non-string hosts with INVALID_OPTIONS', async () => {
      expect((await rejection(resolveTargets(''))).code).toBe('INVALID_OPTIONS');
      expect((await rejection(resolveTargets(42 as unknown as string))).code).toBe(
        'INVALID_OPTIONS'
      );
    });

    it('rejects unresolvable host names with CHECK_FAILED', async () => {
      const error = await rejection(resolveTargets('bad..host'));
      expect(error.code).toBe('CHECK_FAILED');
      expect(error.message).toContain('bad..host');
    });
  });

  describe('probeTargets', () => {
    it('skips optional addresses that do not exist on this machine', async () => {
      const port = await ephemeralPort();
      const status = await probeTargets(port, [
        { address: '192.0.2.1', optional: true },
        { address: '127.0.0.1', optional: false },
      ]);
      expect(status).toBe('available');
    });

    it('fails when no address could be checked at all', async () => {
      const error = await rejection(
        probeTargets(await ephemeralPort(), [{ address: '192.0.2.1', optional: true }])
      );
      expect(error.code).toBe('CHECK_FAILED');
    });

    it('fails with CHECK_FAILED for a required address that is not local', async () => {
      const error = await rejection(
        probeTargets(await ephemeralPort(), [{ address: '192.0.2.1', optional: false }])
      );
      expect(error.code).toBe('CHECK_FAILED');
      expect(error.details).toMatchObject({ host: '192.0.2.1', cause: 'EADDRNOTAVAIL' });
    });
  });

  describe('checkPort / getPortStatus', () => {
    it('reports a free port as available', async () => {
      const port = await ephemeralPort();
      expect(await checkPort(port, '127.0.0.1')).toBe(true);
      expect(await getPortStatus(port, '127.0.0.1')).toBe('available');
    });

    it('reports a port held on the same host as in use', async () => {
      const port = portOf(await hold(0, '127.0.0.1'));
      expect(await checkPort(port, '127.0.0.1')).toBe(false);
      expect(await getPortStatus(port, '127.0.0.1')).toBe('in-use');
    });

    it('by default reports a port held on 127.0.0.1 only as in use', async () => {
      const port = portOf(await hold(0, '127.0.0.1'));
      expect(await getPortStatus(port)).toBe('in-use');
    });

    it('by default reports a port held on 0.0.0.0 as in use', async () => {
      const port = portOf(await hold(0, '0.0.0.0'));
      expect(await getPortStatus(port)).toBe('in-use');
    });

    itIf(ipv6)('by default reports a port held on ::1 only as in use (dual-stack)', async () => {
      const port = portOf(await hold(0, '::1'));
      expect(await getPortStatus(port)).toBe('in-use');
      // An explicit IPv4 host only answers for that address.
      expect(await getPortStatus(port, '127.0.0.1')).toBe('available');
    });

    itIf(ipv6)('by default reports a port held on :: as in use', async () => {
      const port = portOf(await hold(0, '::'));
      expect(await getPortStatus(port)).toBe('in-use');
    });

    itIf(privilegedPortsRestricted())(
      'reports privileged ports as permission-denied, not in use',
      async () => {
        expect(await getPortStatus(81, '127.0.0.1')).toBe('permission-denied');
        expect(await checkPort(81, '127.0.0.1')).toBe(false);
      }
    );

    it('treats ports reserved in this process as in use', async () => {
      const port = await ephemeralPort();
      reservedPorts.add(port);
      try {
        expect(await getPortStatus(port, '127.0.0.1')).toBe('in-use');
      } finally {
        reservedPorts.delete(port);
      }
    });

    it('rejects invalid ports instead of probing them (port 0 is not "available")', async () => {
      expect((await rejection(checkPort(0))).code).toBe('INVALID_PORT');
      expect((await rejection(checkPort(70000))).code).toBe('INVALID_PORT');
    });

    it('rejects a host that is not local instead of reporting the port as taken', async () => {
      const error = await rejection(checkPort(await ephemeralPort(), '192.0.2.1'));
      expect(error.code).toBe('CHECK_FAILED');
    });

    it('closes every probe socket, even after many probes', async () => {
      // libuv finishes closing handles at the end of a loop turn, so let earlier tests settle first.
      const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));
      await settle();
      const before = openServerHandles();
      const base = await ephemeralPort();
      const start = Math.min(base, 65535 - 400);
      const found = await scanPortsParallel(
        start,
        start + 399,
        '127.0.0.1',
        new Set(),
        undefined,
        400,
        200
      );
      expect(found.length).toBeGreaterThan(300);
      await settle();
      expect(openServerHandles()).toBe(before);
    });
  });

  describe('scanPorts', () => {
    it('finds the lowest free port in the range', async () => {
      const blocked = portOf(await hold(0, '127.0.0.1'));
      const [port] = await scanPorts(blocked, Math.min(blocked + 50, 65535), '127.0.0.1');
      expect(port).toBeGreaterThan(blocked);
    });

    it('respects exclude and validator', async () => {
      const start = Math.min(await ephemeralPort(), 65000);
      const results = await scanPorts(
        start,
        start + 30,
        '127.0.0.1',
        new Set([start, start + 1]),
        (port) => port % 2 === 0,
        3
      );
      expect(results).toHaveLength(3);
      for (const port of results) {
        expect(port).toBeGreaterThan(start + 1);
        expect(port % 2).toBe(0);
      }
    });

    it('returns an empty array when the validator rejects everything', async () => {
      expect(await scanPorts(40000, 40005, '127.0.0.1', new Set(), () => false)).toEqual([]);
    });

    it('finds consecutive ports and restarts the run after a taken port', async () => {
      const blocked = portOf(await hold(0, '127.0.0.1'));
      const start = Math.max(1024, blocked - 1);
      const results = await scanPorts(
        start,
        Math.min(start + 60, 65535),
        '127.0.0.1',
        new Set(),
        undefined,
        3,
        true
      );
      expect(results).toHaveLength(3);
      expect(results[1]).toBe((results[0] as number) + 1);
      expect(results[2]).toBe((results[0] as number) + 2);
      expect(results).not.toContain(blocked);
    });

    it('restarts a consecutive run at excluded ports', async () => {
      const start = Math.min(await ephemeralPort(), 65000);
      const results = await scanPorts(
        start,
        start + 40,
        '127.0.0.1',
        new Set([start + 1]),
        undefined,
        2,
        true
      );
      expect(results[0]).toBeGreaterThan(start + 1);
    });

    it('validates its arguments', async () => {
      expect((await rejection(scanPorts(10, 5))).code).toBe('INVALID_RANGE');
      expect(
        (await rejection(scanPorts(1000, 1001, '127.0.0.1', new Set(), undefined, 0))).code
      ).toBe('INVALID_COUNT');
    });

    it('uses every default host when no host is given', async () => {
      const start = Math.min(await ephemeralPort(), 65000);
      expect(await scanPorts(start, start + 20)).toHaveLength(1);
    });
  });

  describe('scanPortsParallel', () => {
    it('returns the lowest available ports in ascending order', async () => {
      const start = Math.min(await ephemeralPort(), 65000);
      const results = await scanPortsParallel(
        start,
        start + 100,
        '127.0.0.1',
        new Set(),
        undefined,
        10,
        7
      );
      expect(results).toHaveLength(10);
      expect([...results].sort((a, b) => a - b)).toEqual(results);
    });

    it('skips taken ports', async () => {
      const blocked = portOf(await hold(0, '127.0.0.1'));
      const results = await scanPortsParallel(blocked, Math.min(blocked + 20, 65535), '127.0.0.1');
      expect(results).toHaveLength(1);
      expect(results[0]).not.toBe(blocked);
    });

    it('applies exclude and validator', async () => {
      const start = Math.min(await ephemeralPort(), 65000);
      const exclude = new Set([start + 1, start + 3]);
      const results = await scanPortsParallel(
        start,
        start + 30,
        '127.0.0.1',
        exclude,
        (port) => port % 2 === 1,
        5
      );
      for (const port of results) {
        expect(exclude.has(port)).toBe(false);
        expect(port % 2).toBe(1);
      }
    });

    it('rejects maxConcurrency <= 0 instead of looping forever', async () => {
      const error = await rejection(
        scanPortsParallel(41000, 41010, '127.0.0.1', new Set(), undefined, 1, 0)
      );
      expect(error.code).toBe('INVALID_OPTIONS');
      expect(
        (
          await rejection(
            scanPortsParallel(41000, 41010, '127.0.0.1', new Set(), undefined, 1, 1.5)
          )
        ).code
      ).toBe('INVALID_OPTIONS');
    });

    it('rejects port 0 and out-of-range bounds', async () => {
      expect((await rejection(scanPortsParallel(0, 0, '127.0.0.1'))).code).toBe('INVALID_PORT');
      expect((await rejection(scanPortsParallel(1, 70000))).code).toBe('INVALID_PORT');
    });

    it('stops at the first host error instead of scanning the whole range', async () => {
      const started = Date.now();
      const error = await rejection(scanPortsParallel(20000, 65535, '192.0.2.1'));
      expect(error.code).toBe('CHECK_FAILED');
      expect(Date.now() - started).toBeLessThan(5000);
    });
  });
});

describe('reservation internals', () => {
  it('holdPort returns undefined when the port was taken in the meantime', async () => {
    const server = await listen(0, '127.0.0.1');
    try {
      expect(
        await holdPort(portOf(server), [{ address: '127.0.0.1', optional: false }])
      ).toBeUndefined();
    } finally {
      await close(server);
    }
  });

  it('holdPort skips unsupported optional addresses', async () => {
    const port = await ephemeralPort();
    const held = await holdPort(port, [
      { address: '192.0.2.1', optional: true },
      { address: '127.0.0.1', optional: false },
    ]);
    expect(held).toBeDefined();
    await close(held as Server);
    expect(await holdPort(port, [{ address: '192.0.2.1', optional: true }])).toBeUndefined();
  });

  it('reserve moves on when another process wins the race between check and bind', async () => {
    const start = Math.min(await ephemeralPort(), 65000);
    const lost: number[] = [];
    const holder = async (
      port: number,
      targets: readonly ProbeTarget[]
    ): Promise<Server | undefined> => {
      if (lost.length === 0) {
        lost.push(port);
        return undefined;
      }
      return holdPort(port, targets);
    };
    const held = await reserve(start, start + 20, '127.0.0.1', new Set(), undefined, holder);
    expect(held).toBeDefined();
    expect(held?.port).toBeGreaterThan(lost[0] as number);
    expect(reservedPorts.has(lost[0] as number)).toBe(false);
    expect(reservedPorts.has(held?.port as number)).toBe(true);
    reservedPorts.delete(held?.port as number);
    await close(held?.server as Server);
  });

  it('searches do not return a port that a reservation claimed while it was being probed', async () => {
    const searches = [
      (port: number) => scanPortsParallel(port, port, '127.0.0.1'),
      (port: number) => scanPorts(port, port, '127.0.0.1', new Set(), undefined, 1, true),
    ];
    for (const search of searches) {
      const port = await ephemeralPort();
      const realListen = Server.prototype.listen;
      // The search's probe of `port` waits until released; later binds go through.
      let releaseProbe!: () => void;
      const probing = new Promise<void>((resolve) => {
        Server.prototype.listen = function (this: Server, ...args: unknown[]): Server {
          Server.prototype.listen = realListen;
          releaseProbe = () => realListen.apply(this, args as Parameters<typeof realListen>);
          resolve();
          return this;
        };
      });
      let held: { port: number; server: Server } | undefined;
      try {
        const found = search(port);
        await probing;
        let holderEntered!: () => void;
        let releaseHolder!: () => void;
        const entered = new Promise<void>((resolve) => (holderEntered = resolve));
        const gate = new Promise<void>((resolve) => (releaseHolder = resolve));
        const reservation = reserve(port, port, '127.0.0.1', new Set(), undefined, async (p, t) => {
          holderEntered();
          await gate;
          return holdPort(p, t);
        });
        await entered; // claimed, holding socket not bound yet
        releaseProbe();
        expect(await found).toEqual([]);
        releaseHolder();
        held = await reservation;
        expect(held?.port).toBe(port);
      } finally {
        Server.prototype.listen = realListen;
        if (held) {
          reservedPorts.delete(held.port);
          await close(held.server);
        }
      }
    }
  });
});

describe('probe timeouts', () => {
  const loopback: ProbeTarget[] = [{ address: '127.0.0.1', optional: false }];
  const realListen = Server.prototype.listen;
  const realClose = Server.prototype.close;

  afterEach(() => {
    Server.prototype.listen = realListen;
    Server.prototype.close = realClose;
  });

  /** listen() that never binds; the server it was called on and its arguments are kept. */
  function stallListen(): { calls: Array<{ server: Server; args: unknown[] }> } {
    const calls: Array<{ server: Server; args: unknown[] }> = [];
    Server.prototype.listen = function (this: Server, ...args: unknown[]): Server {
      calls.push({ server: this, args });
      return this;
    };
    return { calls };
  }

  /** Lets the stalled listen() bind now, then waits until the server has closed again. */
  function completeLate(call: { server: Server; args: unknown[] }): Promise<void> {
    Server.prototype.listen = realListen;
    const closed = new Promise<void>((resolve) => call.server.once('close', () => resolve()));
    realListen.apply(call.server, call.args as Parameters<typeof realListen>);
    return closed;
  }

  it('defaults to 2000 ms and validates the value', () => {
    expect(DEFAULT_TIMEOUT).toBe(2000);
    for (const timeout of [0, -1, NaN, '5' as unknown as number]) {
      expect(thrown(() => validateTimeout(timeout)).code).toBe('INVALID_OPTIONS');
    }
    expect(() => validateTimeout(Infinity)).not.toThrow();
  });

  it('rejects with TIMEOUT when listen() never completes, and closes a late bind', async () => {
    const port = await ephemeralPort();
    const { calls } = stallListen();
    const error = await rejection(probeTargets(port, loopback, 50));
    expect(error.code).toBe('TIMEOUT');
    expect(error.details).toEqual({ port, host: '127.0.0.1', timeout: 50 });
    await completeLate(calls[0]!);
    expect(calls[0]!.server.listening).toBe(false);
    expect(await checkPort(port, '127.0.0.1')).toBe(true);
  });

  it('rejects with TIMEOUT when close() never calls back', async () => {
    const port = await ephemeralPort();
    Server.prototype.close = function (this: Server): Server {
      return realClose.call(this);
    };
    expect((await rejection(checkPort(port, '127.0.0.1', 50))).code).toBe('TIMEOUT');
  });

  it('bounds scans and reservations too', async () => {
    const port = await ephemeralPort();
    stallListen();
    expect(
      (await rejection(scanPorts(port, port, '127.0.0.1', new Set(), undefined, 1, false, 50))).code
    ).toBe('TIMEOUT');
    expect(
      (await rejection(scanPortsParallel(port, port, '127.0.0.1', new Set(), undefined, 1, 10, 50)))
        .code
    ).toBe('TIMEOUT');
    expect(
      (await rejection(scanPorts(port, port, '127.0.0.1', new Set(), undefined, 1, false, 0))).code
    ).toBe('INVALID_OPTIONS');
    expect(
      (await rejection(scanPortsParallel(port, port, '127.0.0.1', new Set(), undefined, 1, 10, -1)))
        .code
    ).toBe('INVALID_OPTIONS');
  });

  it('holdPort rejects with TIMEOUT, reserve frees its claim, and a late bind is closed', async () => {
    const port = await ephemeralPort();
    // The availability probe binds normally; only the holding listen() stalls.
    let stalled: Array<{ server: Server; args: unknown[] }> = [];
    const holder = (
      p: number,
      targets: readonly ProbeTarget[],
      timeout?: number
    ): Promise<Server | undefined> => {
      stalled = stallListen().calls;
      return holdPort(p, targets, timeout);
    };
    const error = await rejection(
      reserve(port, port, '127.0.0.1', new Set(), undefined, holder, 50)
    );
    expect(error.code).toBe('TIMEOUT');
    expect(reservedPorts.has(port)).toBe(false);
    await completeLate(stalled[0]!);
    expect(stalled[0]!.server.listening).toBe(false);
    expect(await checkPort(port, '127.0.0.1')).toBe(true);
  });

  it('holdPort ignores a bind error that arrives after the timeout', async () => {
    const port = await ephemeralPort();
    const { calls } = stallListen();
    expect((await rejection(holdPort(port, loopback, 30))).code).toBe('TIMEOUT');
    Server.prototype.listen = realListen;
    const occupant = await listen(port, '127.0.0.1');
    try {
      const failed = new Promise<string>((resolve) =>
        calls[0]!.server.once('error', (error: NodeJS.ErrnoException) =>
          resolve(String(error.code))
        )
      );
      realListen.apply(calls[0]!.server, calls[0]!.args as Parameters<typeof realListen>);
      expect(await failed).toBe('EADDRINUSE');
    } finally {
      await close(occupant);
    }
  });

  it('Infinity (or anything above the timer limit) disables the limit', async () => {
    const port = await ephemeralPort();
    expect(await checkPort(port, '127.0.0.1', Infinity)).toBe(true);
    const held = await holdPort(port, loopback, 2 ** 40);
    expect(held).toBeDefined();
    await close(held as Server);
  });
});
