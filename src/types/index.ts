/**
 * Options for port finding operations
 */
export interface PortFinderOptions {
  /** First port to consider (default: 3000). */
  start?: number;
  /** Last port to consider, inclusive (default: 65535). */
  end?: number;
  /** Ports that must never be returned. Every entry must be an integer between 1 and 65535. */
  exclude?: number[];
  /**
   * Address the port has to be free on.
   *
   * When omitted, a port only counts as available if it can be bound on every
   * local wildcard and loopback address (`::`, `0.0.0.0`, `127.0.0.1`, `::1`;
   * IPv6 addresses are skipped when the system has no IPv6 support). That is
   * what `server.listen(port)` and `server.listen(port, 'localhost')` need.
   *
   * When given, only that address is checked. Host names are resolved once,
   * the same way `server.listen(port, host)` resolves them.
   */
  host?: string;
  /** For `findPorts`: whether the ports must be consecutive. */
  consecutive?: boolean;
  /** Names of registered validators every returned port must pass. */
  validators?: string[];
  /**
   * Limit in milliseconds for binding and closing the socket that checks one
   * port on one address (default: 2000). A check that takes longer rejects
   * with `TIMEOUT` instead of hanging. `Infinity` disables the limit.
   */
  timeout?: number;
}

/**
 * Options for `isPortAvailable()` and `getPortStatus()`.
 */
export interface CheckOptions {
  /** Limit in milliseconds for each bind attempt (default: 2000; `Infinity` disables it). */
  timeout?: number;
}

/**
 * Result of checking a single port.
 *
 * - `available`: the port could be bound.
 * - `in-use`: another socket already holds the port (`EADDRINUSE`).
 * - `permission-denied`: the process may not bind this port (`EACCES`/`EPERM`),
 *   usually a privileged port (< 1024) without root rights.
 */
export type PortStatus = 'available' | 'in-use' | 'permission-denied';

/**
 * A port held open by `reservePort()` until `release()` is called.
 */
export interface PortReservation {
  /** The reserved port. */
  readonly port: number;
  /** The host the port was searched for (`undefined` means all local addresses). */
  readonly host: string | undefined;
  /** Closes the socket that holds the port. Safe to call more than once. */
  release(): Promise<void>;
}

/**
 * Error codes used by `PortFinderError`.
 */
export type PortFinderErrorCode =
  | 'INVALID_PORT'
  | 'INVALID_RANGE'
  | 'INVALID_COUNT'
  | 'INVALID_OPTIONS'
  | 'INVALID_VALIDATOR'
  | 'UNKNOWN_VALIDATOR'
  | 'NO_AVAILABLE_PORT'
  | 'INSUFFICIENT_PORTS'
  | 'CHECK_FAILED'
  | 'TIMEOUT';

/**
 * Custom error class for port finder operations
 */
export class PortFinderError extends Error {
  public readonly code: string;
  public readonly details?: unknown;

  constructor(message: string, code: string, details?: unknown) {
    super(message);
    this.name = 'PortFinderError';
    this.code = code;
    this.details = details;
    Object.setPrototypeOf(this, PortFinderError.prototype);
  }
}

/**
 * Function type for port validators
 * @param port - The port number to validate
 * @returns True if the port is valid, false otherwise
 */
export type PortValidator = (port: number) => boolean;

/**
 * Registry for storing port validators
 */
export interface ValidatorRegistry {
  [name: string]: PortValidator;
}
