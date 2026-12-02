import {
  type CheckOptions,
  type PortFinderOptions,
  PortFinderError,
  type PortReservation,
  type PortStatus,
} from './types';
import {
  getPortStatus as getStatus,
  validatePortRange,
  scanPorts,
  scanPortsParallel,
  reserve,
  reservedPorts,
  holdPort,
  validateTimeout,
  DEFAULT_TIMEOUT,
} from './core';
import { resolveValidators } from './validators';

const DEFAULT_START_PORT = 3000;
const DEFAULT_END_PORT = 65535;

interface NormalizedOptions {
  start: number;
  end: number;
  exclude: number[];
  excludeSet: Set<number>;
  host: string | undefined;
  validatorNames: string[];
  validator: ((port: number) => boolean) | undefined;
  consecutive: boolean;
  timeout: number;
}

function invalidOption(message: string, details: unknown): PortFinderError {
  return new PortFinderError(message, 'INVALID_OPTIONS', details);
}

/**
 * Validates every option up front, so mistakes fail fast instead of silently
 * scanning the wrong ports.
 */
function normalizeOptions(options: PortFinderOptions | undefined): NormalizedOptions {
  if (options === undefined || options === null) {
    options = {};
  }
  if (typeof options !== 'object') {
    throw invalidOption('Options must be an object', { options });
  }

  const {
    start = DEFAULT_START_PORT,
    end = DEFAULT_END_PORT,
    exclude = [],
    host,
    validators = [],
    consecutive = false,
    timeout = DEFAULT_TIMEOUT,
  } = options;

  validatePortRange(start, end);
  validateTimeout(timeout);

  if (!Array.isArray(exclude)) {
    throw invalidOption('exclude must be an array of port numbers', { exclude });
  }
  for (const port of exclude) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw invalidOption('exclude must only contain integers between 1 and 65535', {
        exclude,
        port,
      });
    }
  }

  if (host !== undefined && (typeof host !== 'string' || host.length === 0)) {
    throw invalidOption('host must be a non-empty string', { host });
  }

  if (!Array.isArray(validators)) {
    throw invalidOption('validators must be an array of validator names', { validators });
  }
  const resolved = resolveValidators(validators);
  const validator =
    resolved.length > 0
      ? (port: number): boolean => resolved.every((check) => check(port))
      : undefined;

  return {
    start,
    end,
    exclude,
    excludeSet: new Set(exclude),
    host,
    validatorNames: validators,
    validator,
    consecutive: Boolean(consecutive),
    timeout,
  };
}

function checkTimeout(options: CheckOptions | undefined): number {
  if (options === undefined || options === null) {
    return DEFAULT_TIMEOUT;
  }
  if (typeof options !== 'object') {
    throw invalidOption('Options must be an object', { options });
  }
  return options.timeout ?? DEFAULT_TIMEOUT;
}

/**
 * Checks if a specific port is available
 * @param port - The port number to check
 * @param host - The host to check (default: every local wildcard and loopback address)
 * @param options - `timeout`: limit in ms for each bind attempt (default: 2000)
 * @returns Promise resolving to true if the port can be bound, false if it is in use or not permitted
 * @throws {PortFinderError} `INVALID_PORT`, `INVALID_OPTIONS`, `CHECK_FAILED` if the host cannot be bound at all, or `TIMEOUT`
 */
export async function isPortAvailable(
  port: number,
  host?: string,
  options?: CheckOptions
): Promise<boolean> {
  return (await getStatus(port, host, checkTimeout(options))) === 'available';
}

/**
 * Reports whether a port is `available`, `in-use` or `permission-denied`
 * (privileged port without the rights to bind it).
 * @param port - The port number to check
 * @param host - The host to check (default: every local wildcard and loopback address)
 * @param options - `timeout`: limit in ms for each bind attempt (default: 2000)
 * @throws {PortFinderError} `INVALID_PORT`, `INVALID_OPTIONS`, `CHECK_FAILED` if the host cannot be bound at all, or `TIMEOUT`
 */
export async function getPortStatus(
  port: number,
  host?: string,
  options?: CheckOptions
): Promise<PortStatus> {
  return getStatus(port, host, checkTimeout(options));
}

/**
 * Finds a single available port
 * @param options - Port finder options
 * @returns Promise resolving to an available port number
 * @throws {PortFinderError} If no available port is found
 */
export async function findPort(options: PortFinderOptions = {}): Promise<number> {
  const { start, end, exclude, excludeSet, host, validatorNames, validator, timeout } =
    normalizeOptions(options);

  const results = await scanPortsParallel(
    start,
    end,
    host,
    excludeSet,
    validator,
    1,
    undefined,
    timeout
  );

  if (results.length === 0) {
    throw new PortFinderError(
      `No available port found between ${start} and ${end}`,
      'NO_AVAILABLE_PORT',
      { start, end, exclude, validators: validatorNames }
    );
  }

  return results[0] as number;
}

/**
 * Finds multiple available ports
 * @param count - Number of ports to find
 * @param options - Port finder options
 * @returns Promise resolving to an array of available port numbers
 * @throws {PortFinderError} If not enough available ports are found
 */
export async function findPorts(count: number, options: PortFinderOptions = {}): Promise<number[]> {
  if (!Number.isInteger(count) || count <= 0) {
    throw new PortFinderError('Count must be a positive integer', 'INVALID_COUNT', { count });
  }

  const { start, end, excludeSet, host, validator, consecutive, timeout } =
    normalizeOptions(options);

  const results = consecutive
    ? await scanPorts(start, end, host, excludeSet, validator, count, true, timeout)
    : await scanPortsParallel(start, end, host, excludeSet, validator, count, undefined, timeout);

  if (results.length < count) {
    throw new PortFinderError(
      `Could only find ${results.length} available ports out of ${count} requested`,
      'INSUFFICIENT_PORTS',
      { requested: count, found: results.length, ports: results }
    );
  }

  return results;
}

/**
 * Finds an available port and keeps it bound until `release()` is called.
 *
 * `findPort()` only reports that a port was free at the moment it was checked;
 * another process (or another `findPort()` call) may take it before you use
 * it. A reservation holds the port with a real socket instead, and every
 * search in this process skips reserved ports, so concurrent `reservePort()`
 * calls never return the same port. Call `release()` right before binding
 * the port yourself.
 *
 * The holding socket is unref'd, so a forgotten reservation does not keep the
 * process alive.
 * @param options - Port finder options (`consecutive` is ignored)
 * @throws {PortFinderError} `NO_AVAILABLE_PORT` if every port in the range is taken
 */
export async function reservePort(options: PortFinderOptions = {}): Promise<PortReservation> {
  const { start, end, exclude, excludeSet, host, validatorNames, validator, timeout } =
    normalizeOptions(options);

  const held = await reserve(start, end, host, excludeSet, validator, holdPort, timeout);
  if (!held) {
    throw new PortFinderError(
      `No available port found between ${start} and ${end}`,
      'NO_AVAILABLE_PORT',
      { start, end, exclude, validators: validatorNames }
    );
  }

  const { port, server } = held;
  let released: Promise<void> | undefined;
  return {
    port,
    host,
    release(): Promise<void> {
      if (!released) {
        released = new Promise<void>((resolve) => {
          server.close(() => {
            reservedPorts.delete(port);
            resolve();
          });
        });
      }
      return released;
    },
  };
}

export { VERSION } from './version';
export {
  addValidator,
  removeValidator,
  getValidator,
  applyValidators,
  builtInValidators,
} from './validators';
export { validatePort, validatePortRange, checkPort, scanPorts, scanPortsParallel } from './core';
export * from './types';
