import { describe, it, expect, afterEach } from 'vitest';
import { Server, connect } from 'net';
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
} from '../src/index';
import {
  listen,
  close,
  portOf,
  ephemeralPort,
  tryListen,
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

/** Connects a client and resolves once the server side has dropped it. */
function connectAndWaitForClose(port: number): Promise<void> {
  return new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1');
    socket.on('error', () => undefined);
    socket.once('close', () => resolve());
  });
}

/** Start of a short range that begins at a port the OS just reported free. */
async function freeStart(): Promise<number> {
  return Math.min(await ephemeralPort(), 65000);
}

describe('public API', () => {
  let servers: Server[] = [];
  let reservations: PortReservation[] = [];
  const hold = async (port: number, host: string): Promise<Server> => {
    const server = await listen(port, host);
    servers.push(server);
    return server;
  };

  afterEach(async () => {
    await Promise.all(servers.map(close));
    await Promise.all(reservations.map((reservation) => reservation.release()));
    servers = [];
    reservations = [];
  });

  describe('isPortAvailable / getPortStatus', () => {
    it('returns true for a free port and false for a taken one', async () => {
      const server = await hold(0, '127.0.0.1');
      expect(await isPortAvailable(portOf(server), '127.0.0.1')).toBe(false);
      expect(await isPortAvailable(await ephemeralPort(), '127.0.0.1')).toBe(true);
    });

    itIf(ipv6)('without a host, a port held only on ::1 is not available', async () => {
      const port = portOf(await hold(0, '::1'));
      expect(await isPortAvailable(port)).toBe(false);
      // That is what a default listen() would run into:
      expect(await tryListen(port, '::')).toBe('EADDRINUSE');
    });

    itIf(privilegedPortsRestricted())(
      'tells permission problems apart from ports in use',
      async () => {
        expect(await getPortStatus(80)).toBe('permission-denied');
        expect(await isPortAvailable(80)).toBe(false);
      }
    );

    it('settles when a client connects while the port is being probed', async () => {
      const port = await ephemeralPort();
      // Gate: hold back the probe's close() until its server has accepted a client.
      const originalClose = Server.prototype.close;
      let clientClosed: Promise<void> | undefined;
      Server.prototype.close = function (this: Server, callback?: (error?: Error) => void) {
        Server.prototype.close = originalClose;
        clientClosed = connectAndWaitForClose(port);
        this.once('connection', () => originalClose.call(this, callback));
        return this;
      };
      try {
        expect(await isPortAvailable(port, '127.0.0.1')).toBe(true);
      } finally {
        Server.prototype.close = originalClose;
      }
      await clientClosed;
    });

    it('takes a per-probe timeout option', async () => {
      const port = await ephemeralPort();
      expect(await isPortAvailable(port, '127.0.0.1', { timeout: 1000 })).toBe(true);
      expect(await getPortStatus(port, '127.0.0.1', null as unknown as undefined)).toBe(
        'available'
      );
      expect(await getPortStatus(port, '127.0.0.1', {})).toBe('available');
      expect((await rejection(isPortAvailable(port, '127.0.0.1', { timeout: 0 }))).code).toBe(
        'INVALID_OPTIONS'
      );
      expect((await rejection(getPortStatus(port, '127.0.0.1', 5 as never))).code).toBe(
        'INVALID_OPTIONS'
      );
    });

    it('rejects with TIMEOUT instead of hanging when a probe never completes', async () => {
      const port = await ephemeralPort();
      const realListen = Server.prototype.listen;
      Server.prototype.listen = function (this: Server): Server {
        return this;
      };
      try {
        expect((await rejection(isPortAvailable(port, '127.0.0.1', { timeout: 50 }))).code).toBe(
          'TIMEOUT'
        );
        expect(
          (await rejection(findPort({ start: port, end: port, host: '127.0.0.1', timeout: 50 })))
            .code
        ).toBe('TIMEOUT');
        expect(
          (
            await rejection(
              findPorts(2, { start: port, end: port + 1, host: '127.0.0.1', timeout: 50 })
            )
          ).code
        ).toBe('TIMEOUT');
        expect(
          (
            await rejection(
              findPorts(2, {
                start: port,
                end: port + 1,
                host: '127.0.0.1',
                consecutive: true,
                timeout: 50,
              })
            )
          ).code
        ).toBe('TIMEOUT');
        expect(
          (await rejection(reservePort({ start: port, end: port, host: '127.0.0.1', timeout: 50 })))
            .code
        ).toBe('TIMEOUT');
      } finally {
        Server.prototype.listen = realListen;
      }
    });

    it('validates the port', async () => {
      expect((await rejection(isPortAvailable(0))).code).toBe('INVALID_PORT');
      expect((await rejection(getPortStatus(70000))).code).toBe('INVALID_PORT');
    });

    it('rejects hosts that are not local with CHECK_FAILED', async () => {
      expect((await rejection(isPortAvailable(45678, '192.0.2.1'))).code).toBe('CHECK_FAILED');
    });
  });

  describe('findPort', () => {
    it('finds a port >= 3000 by default', async () => {
      const port = await findPort();
      expect(port).toBeGreaterThanOrEqual(3000);
      expect(port).toBeLessThanOrEqual(65535);
    });

    it('returns a port that a default listen() can bind', async () => {
      const port = await findPort({ start: await freeStart() });
      expect(await tryListen(port, ipv6 ? '::' : '0.0.0.0')).toBe('ok');
    });

    itIf(ipv6)('does not return a port held on ::1 (dual-stack)', async () => {
      const port = portOf(await hold(0, '::1'));
      const error = await rejection(findPort({ start: port, end: port }));
      expect(error.code).toBe('NO_AVAILABLE_PORT');
    });

    it('skips a port held on 127.0.0.1', async () => {
      const port = portOf(await hold(0, '127.0.0.1'));
      const found = await findPort({ start: port, end: Math.min(port + 20, 65535) });
      expect(found).toBeGreaterThan(port);
    });

    it('respects start, end and exclude', async () => {
      const start = await freeStart();
      const port = await findPort({
        start,
        end: start + 10,
        exclude: [start, start + 1],
        host: '127.0.0.1',
      });
      expect(port).toBeGreaterThanOrEqual(start + 2);
      expect(port).toBeLessThanOrEqual(start + 10);
    });

    it('applies validators', async () => {
      const port = await findPort({
        start: 1000,
        end: 2000,
        validators: ['privileged'],
        host: '127.0.0.1',
      });
      expect(port).toBeGreaterThanOrEqual(1024);
    });

    it('throws NO_AVAILABLE_PORT with details when nothing is left', async () => {
      const error = await rejection(findPort({ start: 30000, end: 30000, exclude: [30000] }));
      expect(error.code).toBe('NO_AVAILABLE_PORT');
      expect(error.details).toEqual({ start: 30000, end: 30000, exclude: [30000], validators: [] });
    });

    it('rejects a host that is not local quickly instead of reporting NO_AVAILABLE_PORT', async () => {
      const error = await rejection(findPort({ start: 20000, end: 65535, host: '192.0.2.1' }));
      expect(error.code).toBe('CHECK_FAILED');
    });

    describe('option validation', () => {
      const cases: Array<[string, unknown, string]> = [
        ['start > end', { start: 100, end: 50 }, 'INVALID_RANGE'],
        ['start 0', { start: 0 }, 'INVALID_PORT'],
        ['end out of range', { end: 70000 }, 'INVALID_PORT'],
        ['fractional start', { start: 3000.5 }, 'INVALID_PORT'],
        ['string start', { start: '3000' }, 'INVALID_PORT'],
        ['exclude not an array', { exclude: 3000 }, 'INVALID_OPTIONS'],
        ['exclude with a string', { exclude: ['3000'] }, 'INVALID_OPTIONS'],
        ['exclude with NaN', { exclude: [NaN] }, 'INVALID_OPTIONS'],
        ['exclude out of range', { exclude: [70000] }, 'INVALID_OPTIONS'],
        ['empty host', { host: '' }, 'INVALID_OPTIONS'],
        ['numeric host', { host: 127 }, 'INVALID_OPTIONS'],
        ['validators not an array', { validators: 'privileged' }, 'INVALID_OPTIONS'],
        ['unknown validator', { validators: ['nope'] }, 'UNKNOWN_VALIDATOR'],
        ['inherited property as validator', { validators: ['toString'] }, 'UNKNOWN_VALIDATOR'],
        ['options not an object', 'fast', 'INVALID_OPTIONS'],
      ];

      it.each(cases)('%s -> %s', async (_name, options, code) => {
        const error = await rejection(findPort(options as PortFinderOptions));
        expect(error.code).toBe(code);
      });

      it('rejects an invalid timeout', async () => {
        for (const timeout of [0, -5, NaN]) {
          expect((await rejection(findPort({ timeout }))).code).toBe('INVALID_OPTIONS');
        }
      });

      it('accepts null options as defaults', async () => {
        expect(await findPort(null as unknown as PortFinderOptions)).toBeGreaterThanOrEqual(3000);
      });

      it('rejects an unknown validator even when the range is empty after exclusions', async () => {
        const error = await rejection(
          findPort({ start: 30000, end: 30000, exclude: [30000], validators: ['nope'] })
        );
        expect(error.code).toBe('UNKNOWN_VALIDATOR');
      });
    });
  });

  describe('findPorts', () => {
    it('finds distinct ports', async () => {
      const ports = await findPorts(3, { start: await freeStart() });
      expect(ports).toHaveLength(3);
      expect(new Set(ports).size).toBe(3);
    });

    it.each([0, -1, 1.5, NaN])('rejects count %p with INVALID_COUNT', async (count) => {
      expect((await rejection(findPorts(count))).code).toBe('INVALID_COUNT');
    });

    it('finds consecutive ports', async () => {
      const ports = await findPorts(3, {
        start: await freeStart(),
        consecutive: true,
        host: '127.0.0.1',
      });
      expect(ports).toHaveLength(3);
      expect(ports[1]).toBe((ports[0] as number) + 1);
      expect(ports[2]).toBe((ports[0] as number) + 2);
    });

    it('uses custom validators', async () => {
      addValidator('even-only', (port) => port % 2 === 0);
      try {
        const ports = await findPorts(2, {
          start: await freeStart(),
          validators: ['even-only', 'privileged'],
        });
        for (const port of ports) {
          expect(port % 2).toBe(0);
        }
      } finally {
        removeValidator('even-only');
      }
    });

    it('throws INSUFFICIENT_PORTS with details', async () => {
      const error = await rejection(findPorts(5, { start: 37000, end: 37002 }));
      expect(error.code).toBe('INSUFFICIENT_PORTS');
      expect(error.details).toMatchObject({ requested: 5 });
    });

    it('validates options', async () => {
      expect((await rejection(findPorts(2, { exclude: ['x' as unknown as number] }))).code).toBe(
        'INVALID_OPTIONS'
      );
    });
  });

  describe('reservePort', () => {
    it('keeps the port bound until release()', async () => {
      const reservation = await reservePort({ start: await freeStart(), host: '127.0.0.1' });
      reservations.push(reservation);
      expect(reservation.host).toBe('127.0.0.1');
      expect(await tryListen(reservation.port, '127.0.0.1')).toBe('EADDRINUSE');
      expect(await isPortAvailable(reservation.port, '127.0.0.1')).toBe(false);

      await reservation.release();
      expect(await tryListen(reservation.port, '127.0.0.1')).toBe('ok');
    });

    it('blocks a default listen() while reserved for all hosts', async () => {
      const reservation = await reservePort({ start: await freeStart() });
      reservations.push(reservation);
      expect(reservation.host).toBeUndefined();
      expect(await tryListen(reservation.port, ipv6 ? '::' : '0.0.0.0')).toBe('EADDRINUSE');
      expect(await tryListen(reservation.port, '127.0.0.1')).toBe('EADDRINUSE');
      await reservation.release();
      expect(await isPortAvailable(reservation.port)).toBe(true);
    });

    it('never hands the same port to concurrent callers', async () => {
      const start = await freeStart();
      const batch = await Promise.all(
        Array.from({ length: 20 }, () => reservePort({ start, end: Math.min(start + 200, 65535) }))
      );
      reservations.push(...batch);
      const ports = batch.map((reservation) => reservation.port);
      expect(new Set(ports).size).toBe(ports.length);
    });

    it('makes findPort skip reserved ports in this process', async () => {
      const start = await freeStart();
      const reservation = await reservePort({ start, host: '127.0.0.1' });
      reservations.push(reservation);
      const port = await findPort({
        start: reservation.port,
        end: Math.min(reservation.port + 20, 65535),
        host: '127.0.0.1',
      });
      expect(port).not.toBe(reservation.port);
    });

    it('skips taken ports and validator rejections', async () => {
      const taken = portOf(await hold(0, '127.0.0.1'));
      const reservation = await reservePort({
        start: taken,
        end: Math.min(taken + 30, 65535),
        exclude: [taken + 1],
        validators: ['privileged'],
        host: '127.0.0.1',
      });
      reservations.push(reservation);
      expect(reservation.port).toBeGreaterThan(taken + 1);
    });

    it('release() is idempotent', async () => {
      const reservation = await reservePort({ start: await freeStart(), host: '127.0.0.1' });
      await Promise.all([reservation.release(), reservation.release()]);
      await reservation.release();
      expect(await isPortAvailable(reservation.port, '127.0.0.1')).toBe(true);
    });

    it('does not keep the process alive and closes its socket on release', async () => {
      const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));
      const start = await freeStart();
      await settle();
      const before = openServerHandles();
      const reservation = await reservePort({ start, host: '127.0.0.1' });
      await settle();
      // The holding server is unref'd, so it is not an active (process-keeping) resource.
      expect(openServerHandles()).toBe(before);
      expect(await tryListen(reservation.port, '127.0.0.1')).toBe('EADDRINUSE');
      await reservation.release();
      await settle();
      expect(openServerHandles()).toBe(before);
    });

    it('release() settles even after a client connected to the reserved port', async () => {
      const reservation = await reservePort({ start: await freeStart(), host: '127.0.0.1' });
      // The holding socket drops the client instead of keeping the connection
      // open, which would make close() - and so release() - wait forever.
      await connectAndWaitForClose(reservation.port);
      await reservation.release();
      expect(await isPortAvailable(reservation.port, '127.0.0.1')).toBe(true);
    });

    it('throws NO_AVAILABLE_PORT when the range is exhausted', async () => {
      const taken = portOf(await hold(0, '127.0.0.1'));
      const error = await rejection(reservePort({ start: taken, end: taken, host: '127.0.0.1' }));
      expect(error.code).toBe('NO_AVAILABLE_PORT');
    });

    it('rejects a host that is not local with CHECK_FAILED and frees its claim', async () => {
      const start = await freeStart();
      expect((await rejection(reservePort({ start, end: start, host: '192.0.2.1' }))).code).toBe(
        'CHECK_FAILED'
      );
      const reservation = await reservePort({ start, end: start, host: '127.0.0.1' });
      reservations.push(reservation);
      expect(reservation.port).toBe(start);
    });

    it('works without options', async () => {
      const reservation = await reservePort();
      reservations.push(reservation);
      expect(reservation.port).toBeGreaterThanOrEqual(3000);
    });

    it('validates options', async () => {
      expect((await rejection(reservePort({ start: 10, end: 5 }))).code).toBe('INVALID_RANGE');
    });
  });
});
