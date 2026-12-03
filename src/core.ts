import { createServer, isIP, type Server } from 'net';
import { promises as dns } from 'dns';
import { PortFinderError, type PortStatus } from './types';

const MIN_PORT = 1;
const MAX_PORT = 65535;
const DEFAULT_CONCURRENCY = 100;

/** Default limit, in ms, for binding and closing one probe socket. */
export const DEFAULT_TIMEOUT = 2000;

/** Longest delay `setTimeout` supports; longer timeouts (and `Infinity`) mean "no limit". */
const MAX_TIMER_DELAY = 2_147_483_647;

/**
 * Addresses checked when no host is given. A port that is free on `0.0.0.0`
 * can still be held on `::1` (e.g. a dev server bound to `localhost`), and on
 * BSD/macOS a specific address can coexist with a wildcard bind, so every
 * wildcard and loopback address is checked. IPv6 ones are skipped on systems
 * without IPv6.
 */
export const DEFAULT_HOSTS: readonly string[] = ['::', '0.0.0.0', '127.0.0.1', '::1'];

/** Error codes that mean "this address family/address does not exist here". */
const UNSUPPORTED_ADDRESS_CODES = new Set(['EAFNOSUPPORT', 'EADDRNOTAVAIL', 'EPROTONOSUPPORT']);

/** A resolved address to probe; `optional` addresses are skipped when unsupported. */
export interface ProbeTarget {
  address: string;
  optional: boolean;
}

/**
 * Ports currently held by `reservePort()` in this process. Every search skips
 * them, so concurrent callers in one process never receive the same reserved port.
 */
export const reservedPorts = new Set<number>();

/**
 * Validates that a port number is within the valid range (1-65535)
 * @param port - The port number to validate
 * @throws {PortFinderError} If the port is invalid
 */
export function validatePort(port: number): void {
  if (!Number.isInteger(port) || port < MIN_PORT || port > MAX_PORT) {
    throw new PortFinderError(
      `Port must be an integer between ${MIN_PORT} and ${MAX_PORT}`,
      'INVALID_PORT',
      { port }
    );
  }
}

/**
 * Validates that a port range is valid
 * @param start - The starting port number
 * @param end - The ending port number
 * @throws {PortFinderError} If the range is invalid
 */
export function validatePortRange(start: number, end: number): void {
  validatePort(start);
  validatePort(end);
  if (start > end) {
    throw new PortFinderError(
      'Start port must be less than or equal to end port',
      'INVALID_RANGE',
      { start, end }
    );
  }
}

/**
 * Validates a probe timeout: a positive number of milliseconds (`Infinity` disables it).
 * @throws {PortFinderError} `INVALID_OPTIONS`
 */
export function validateTimeout(timeout: number): void {
  if (typeof timeout !== 'number' || Number.isNaN(timeout) || timeout <= 0) {
    throw new PortFinderError(
      'timeout must be a positive number of milliseconds (Infinity disables it)',
      'INVALID_OPTIONS',
      { timeout }
    );
  }
}

/**
 * Starts the timer that bounds one bind attempt; returns `undefined` for "no limit".
 * The caller owns the timer and clears it once the attempt settles.
 */
function startProbeTimer(
  port: number,
  target: ProbeTarget,
  timeout: number,
  onTimeout: (error: PortFinderError) => void
): NodeJS.Timeout | undefined {
  if (timeout > MAX_TIMER_DELAY) {
    return undefined;
  }
  return setTimeout(() => {
    onTimeout(
      new PortFinderError(
        `Checking port ${port} on ${target.address} timed out after ${timeout}ms`,
        'TIMEOUT',
        { port, host: target.address, timeout }
      )
    );
  }, timeout);
}

function validatePositiveInteger(value: number, name: string, code: string): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new PortFinderError(`${name} must be a positive integer`, code, { [name]: value });
  }
}

/**
 * Turns the `host` option into the list of addresses to probe. Host names are
 * resolved once, the way `server.listen(port, host)` resolves them.
 * @throws {PortFinderError} `INVALID_OPTIONS` for a non-string host, `CHECK_FAILED` if it cannot be resolved
 */
export async function resolveTargets(host?: string): Promise<ProbeTarget[]> {
  if (host === undefined) {
    return DEFAULT_HOSTS.map((address) => ({ address, optional: isIP(address) === 6 }));
  }
  if (typeof host !== 'string' || host.length === 0) {
    throw new PortFinderError('Host must be a non-empty string', 'INVALID_OPTIONS', { host });
  }
  if (isIP(host) !== 0) {
    return [{ address: host, optional: false }];
  }
  try {
    const { address } = await dns.lookup(host);
    return [{ address, optional: false }];
  } catch (error) {
    throw new PortFinderError(
      `Cannot resolve host "${host}": ${(error as Error).message}`,
      'CHECK_FAILED',
      { host, cause: (error as NodeJS.ErrnoException).code }
    );
  }
}

/**
 * Maps a bind error to a port status. `undefined` means the address itself is
 * unsupported and may be skipped; anything else unknown is a real failure.
 */
export function classifyBindError(
  code: string | undefined,
  optional: boolean
): PortStatus | 'skip' | 'error' {
  if (code === 'EADDRINUSE') {
    return 'in-use';
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return 'permission-denied';
  }
  if (optional && code !== undefined && UNSUPPORTED_ADDRESS_CODES.has(code)) {
    return 'skip';
  }
  return 'error';
}

/**
 * A server for probing or holding a port. A client may connect while it is
 * bound (e.g. something polling the port until a server comes up); such
 * connections are dropped at once, because `close()` waits for every open
 * connection and an accepted socket would keep the process alive.
 */
function createPortServer(): Server {
  return createServer((socket) => socket.destroy());
}

/**
 * Binds `port` on `target`. Resolves once the probe socket is fully closed, or
 * rejects with `TIMEOUT` if binding and closing take longer than `timeout` ms.
 */
function probe(port: number, target: ProbeTarget, timeout: number): Promise<PortStatus | 'skip'> {
  return new Promise((resolve, reject) => {
    const server = createPortServer();
    let settled = false;
    const settle = (finish: () => void): void => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        finish();
      }
    };
    const timer = startProbeTimer(port, target, timeout, (error) => {
      settle(() => reject(error));
      // Release whatever is bound; a listen() that completes later is closed below.
      server.close();
    });

    server.once('error', (error: NodeJS.ErrnoException) => {
      // A failed listen() leaves no bound handle behind.
      const result = classifyBindError(error.code, target.optional);
      if (result !== 'error') {
        settle(() => resolve(result));
        return;
      }
      settle(() =>
        reject(
          new PortFinderError(
            `Cannot check port ${port} on ${target.address}: ${error.message}`,
            'CHECK_FAILED',
            { port, host: target.address, cause: error.code }
          )
        )
      );
    });

    server.once('listening', () => {
      server.close(() => settle(() => resolve('available')));
    });

    // `exclusive` makes cluster workers bind for real instead of sharing a
    // handle with the primary, which would hide ports the primary holds.
    server.listen({ port, host: target.address, exclusive: true });
  });
}

/**
 * Checks `port` on every target, stopping at the first one that is not available.
 */
export async function probeTargets(
  port: number,
  targets: readonly ProbeTarget[],
  timeout: number = DEFAULT_TIMEOUT
): Promise<PortStatus> {
  let checked = 0;
  for (const target of targets) {
    const result = await probe(port, target, timeout);
    if (result === 'skip') {
      continue;
    }
    if (result !== 'available') {
      return result;
    }
    checked++;
  }
  if (checked === 0) {
    throw new PortFinderError(
      `Cannot check port ${port}: none of the addresses are supported`,
      'CHECK_FAILED',
      { port, hosts: targets.map((target) => target.address) }
    );
  }
  return 'available';
}

/**
 * Reports whether a port can be bound, is in use, or needs elevated privileges.
 * @param port - The port to check
 * @param host - The host to check (default: every local wildcard and loopback address)
 * @param timeout - Limit in ms for each bind attempt (default: 2000; `Infinity` disables it)
 * @throws {PortFinderError} `INVALID_PORT`, `INVALID_OPTIONS`, `CHECK_FAILED` when the host cannot be used at all, or `TIMEOUT`
 */
export async function getPortStatus(
  port: number,
  host?: string,
  timeout: number = DEFAULT_TIMEOUT
): Promise<PortStatus> {
  validatePort(port);
  validateTimeout(timeout);
  if (reservedPorts.has(port)) {
    return 'in-use';
  }
  return probeTargets(port, await resolveTargets(host), timeout);
}

/**
 * Checks if a port is available by attempting to bind it
 * @param port - The port to check
 * @param host - The host to check (default: every local wildcard and loopback address)
 * @param timeout - Limit in ms for each bind attempt (default: 2000; `Infinity` disables it)
 * @returns Promise resolving to true if available, false if in use or not permitted
 * @throws {PortFinderError} `INVALID_PORT`, `INVALID_OPTIONS`, `CHECK_FAILED` when the host cannot be used at all, or `TIMEOUT`
 */
export async function checkPort(
  port: number,
  host?: string,
  timeout: number = DEFAULT_TIMEOUT
): Promise<boolean> {
  return (await getPortStatus(port, host, timeout)) === 'available';
}

function candidatePorts(
  start: number,
  end: number,
  exclude: Set<number>,
  validator?: (port: number) => boolean
): number[] {
  const ports: number[] = [];
  for (let port = start; port <= end; port++) {
    if (!exclude.has(port) && !reservedPorts.has(port) && (!validator || validator(port))) {
      ports.push(port);
    }
  }
  return ports;
}

/**
 * Scans ports sequentially to find available ones
 * @param start - Starting port number
 * @param end - Ending port number
 * @param host - Host to check (default: every local wildcard and loopback address)
 * @param exclude - Set of ports to exclude
 * @param validator - Optional validator function
 * @param count - Number of ports to find
 * @param consecutive - Whether to find consecutive ports
 * @param timeout - Limit in ms for each bind attempt (default: 2000; `Infinity` disables it)
 * @returns Promise resolving to array of available ports
 */
export async function scanPorts(
  start: number,
  end: number,
  host?: string,
  exclude: Set<number> = new Set(),
  validator?: (port: number) => boolean,
  count: number = 1,
  consecutive: boolean = false,
  timeout: number = DEFAULT_TIMEOUT
): Promise<number[]> {
  validatePortRange(start, end);
  validatePositiveInteger(count, 'count', 'INVALID_COUNT');
  validateTimeout(timeout);
  const targets = await resolveTargets(host);
  const found: number[] = [];
  let runStart = -1;
  let runLength = 0;

  for (let port = start; port <= end && found.length < count; port++) {
    if (exclude.has(port) || reservedPorts.has(port) || (validator && !validator(port))) {
      runLength = 0;
      continue;
    }

    // A reservePort() that started meanwhile owns the port, even if it is not bound yet.
    if ((await probeTargets(port, targets, timeout)) !== 'available' || reservedPorts.has(port)) {
      runLength = 0;
      continue;
    }

    if (!consecutive) {
      found.push(port);
      continue;
    }

    if (runLength === 0) {
      runStart = port;
    }
    runLength++;
    if (runLength === count) {
      for (let i = 0; i < count; i++) {
        found.push(runStart + i);
      }
    }
  }

  return found;
}

/**
 * Scans ports in parallel for better performance
 * @param start - Starting port number
 * @param end - Ending port number
 * @param host - Host to check (default: every local wildcard and loopback address)
 * @param exclude - Set of ports to exclude
 * @param validator - Optional validator function
 * @param count - Number of ports to find
 * @param maxConcurrency - Maximum concurrent port checks
 * @param timeout - Limit in ms for each bind attempt (default: 2000; `Infinity` disables it)
 * @returns Promise resolving to the lowest available ports, in ascending order
 */
export async function scanPortsParallel(
  start: number,
  end: number,
  host?: string,
  exclude: Set<number> = new Set(),
  validator?: (port: number) => boolean,
  count: number = 1,
  maxConcurrency: number = DEFAULT_CONCURRENCY,
  timeout: number = DEFAULT_TIMEOUT
): Promise<number[]> {
  validatePortRange(start, end);
  validatePositiveInteger(count, 'count', 'INVALID_COUNT');
  validatePositiveInteger(maxConcurrency, 'maxConcurrency', 'INVALID_OPTIONS');
  validateTimeout(timeout);
  const targets = await resolveTargets(host);
  const ports = candidatePorts(start, end, exclude, validator);
  const found: number[] = [];

  for (let i = 0; i < ports.length && found.length < count; i += maxConcurrency) {
    const batch = ports.slice(i, i + maxConcurrency);
    const statuses = await Promise.all(batch.map((port) => probeTargets(port, targets, timeout)));
    batch.forEach((port, index) => {
      // Re-checked: a reservePort() may have claimed the port while it was probed.
      if (statuses[index] === 'available' && !reservedPorts.has(port) && found.length < count) {
        found.push(port);
      }
    });
  }

  return found;
}

/**
 * Binds and keeps `port`, or returns `undefined` if someone took it first.
 * @throws {PortFinderError} `TIMEOUT` if binding takes longer than `timeout` ms
 */
export async function holdPort(
  port: number,
  targets: readonly ProbeTarget[],
  timeout: number = DEFAULT_TIMEOUT
): Promise<Server | undefined> {
  for (const target of targets) {
    const server = createPortServer();
    const result = await new Promise<'ok' | PortStatus | 'skip' | 'error'>((resolve, reject) => {
      let settled = false;
      const settle = (finish: () => void): void => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          finish();
        }
      };
      const timer = startProbeTimer(port, target, timeout, (error) => {
        settle(() => reject(error));
        server.close();
      });
      server.once('error', (error: NodeJS.ErrnoException) => {
        settle(() => resolve(classifyBindError(error.code, target.optional)));
      });
      server.once('listening', () => {
        if (settled) {
          // listen() completed after the timeout: nobody holds this server.
          server.close();
          return;
        }
        settle(() => resolve('ok'));
      });
      server.listen({ port, host: target.address, exclusive: true });
    });
    if (result === 'ok') {
      // A forgotten reservation must not keep the process alive.
      server.unref();
      return server;
    }
    if (result !== 'skip') {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Finds the lowest available port in the range and keeps it bound.
 * The port is claimed synchronously, so concurrent calls never share a port.
 */
export async function reserve(
  start: number,
  end: number,
  host: string | undefined,
  exclude: Set<number>,
  validator?: (port: number) => boolean,
  holder: typeof holdPort = holdPort,
  timeout: number = DEFAULT_TIMEOUT
): Promise<{ port: number; server: Server } | undefined> {
  const targets = await resolveTargets(host);
  for (let port = start; port <= end; port++) {
    if (exclude.has(port) || reservedPorts.has(port) || (validator && !validator(port))) {
      continue;
    }
    reservedPorts.add(port);
    let server: Server | undefined;
    try {
      if ((await probeTargets(port, targets, timeout)) === 'available') {
        // The first target is the widest address (`::` by default), which covers the others.
        server = await holder(port, targets, timeout);
      }
    } catch (error) {
      reservedPorts.delete(port);
      throw error;
    }
    if (server) {
      return { port, server };
    }
    reservedPorts.delete(port);
  }
  return undefined;
}
