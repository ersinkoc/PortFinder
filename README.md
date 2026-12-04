# @oxog/port-finder

Zero-dependency port finder for Node.js applications with plugin support.

## Features

- **Zero runtime dependencies** - Pure Node.js implementation
- **TypeScript support** - Full type safety with strict mode
- **Dual package support** - Works with both CommonJS and ESM
- **Plugin system** - Extensible validator system
- **CLI tool** - Command-line interface included
- **High performance** - Efficient parallel port scanning
- **100% test coverage** - Comprehensive test suite

## Installation

```bash
npm install @oxog/port-finder
```

## Usage

### Programmatic API

#### Finding a single port

```javascript
const { findPort } = require('@oxog/port-finder');
// or
import { findPort } from '@oxog/port-finder';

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
```

#### Finding multiple ports

```javascript
const { findPorts } = require('@oxog/port-finder');

// Find 3 available ports
const ports = await findPorts(3);
console.log(`Found ports: ${ports.join(', ')}`);

// Find 3 consecutive ports
const consecutivePorts = await findPorts(3, {
  start: 4000,
  consecutive: true
});
console.log(`Found consecutive ports: ${consecutivePorts.join(', ')}`);
```

#### Checking port availability

```javascript
const { isPortAvailable, getPortStatus } = require('@oxog/port-finder');

const available = await isPortAvailable(3000);
console.log(`Port 3000 is ${available ? 'available' : 'in use'}`);

// 'available' | 'in-use' | 'permission-denied' (privileged port without root)
const status = await getPortStatus(80);
```

#### Which addresses are checked

Without a `host` option a port only counts as available if it can be bound on
every local wildcard and loopback address: `::`, `0.0.0.0`, `127.0.0.1` and
`::1` (IPv6 addresses are skipped on systems without IPv6). A port that is free
on `0.0.0.0` can still be taken on `::1` - for example by a dev server listening
on `localhost` - and `server.listen(port)` would then fail with `EADDRINUSE`.

With `host` set, only that address is checked (host names are resolved once,
like `server.listen(port, host)` does). A host that cannot be bound at all, such
as an address that does not belong to this machine, rejects with
`CHECK_FAILED` instead of reporting every port as taken.

#### Timeouts

Each port check binds and closes a socket. If that does not finish within
`timeout` milliseconds (default `2000`) the call rejects with a `PortFinderError`
whose code is `TIMEOUT` instead of hanging. Pass `timeout` in the options of
`findPort()`, `findPorts()` and `reservePort()`, or as the third argument of
`isPortAvailable()` / `getPortStatus()`; `Infinity` disables the limit.

```javascript
const port = await findPort({ start: 8000, timeout: 500 });
const free = await isPortAvailable(8080, '127.0.0.1', { timeout: 500 });
```

#### Avoiding races: reserving a port

`findPort()` reports that a port was free when it was checked. Another process,
or a concurrent `findPort()` call, can take it before you use it. To close that
gap, reserve the port: the reservation keeps a socket bound until you release
it, and every search in the same process skips reserved ports, so concurrent
`reservePort()` calls never return the same port (see [ESM and CommonJS](#esm-and-commonjs)
if the process loads both builds).

```javascript
const http = require('http');
const { reservePort } = require('@oxog/port-finder');

const reservation = await reservePort({ start: 8000 });
// ... hand reservation.port to whatever needs to know it ...
await reservation.release(); // release right before binding
http.createServer(handler).listen(reservation.port);
```

The holding socket does not keep the process alive, and `release()` can be
called more than once.

### CLI Usage

```bash
# Find a single available port
port-finder

# Find 3 consecutive ports starting from 8000
port-finder --start 8000 --count 3 --consecutive

# Check if port 3000 is available
port-finder --check 3000

# Find ports excluding common ports
port-finder --validators common-ports,privileged

# JSON output
port-finder --count 5 --json
```

`--check` exits with 0 when the port is available and 1 when it is in use or
not permitted; every other error (invalid or unknown options, no port found)
also exits with 1 and prints `Error: ...` (or a JSON `error` object with
`--json`) to stderr.

### CLI Options

- `-h, --help` - Show help message
- `-V, --version` - Show the version number
- `-s, --start <port>` - Starting port (default: 3000)
- `-e, --end <port>` - Ending port (default: 65535)
- `-x, --exclude <ports>` - Comma-separated list of ports to exclude
- `-H, --host <host>` - Host to check (default: all local wildcard and loopback addresses)
- `-c, --count <n>` - Number of ports to find (default: 1)
- `--consecutive` - Find consecutive ports
- `-v, --validators <names>` - Comma-separated list of validators
- `--check <port>` - Check if a specific port is available
- `-j, --json` - Output in JSON format

## Validators

### Built-in Validators

- `common-ports` - Excludes commonly used ports (80, 443, 3306, etc.)
- `privileged` - Only allows non-privileged ports (>=1024)

### Custom Validators

```javascript
const { addValidator, removeValidator, findPort } = require('@oxog/port-finder');

// Add a custom validator
addValidator('even-only', (port) => port % 2 === 0);

// Use the validator
const port = await findPort({
  validators: ['even-only', 'privileged']
});

// Remove validator when done
removeValidator('even-only');
```

## API Reference

### Functions

#### `findPort(options?: PortFinderOptions): Promise<number>`

Finds a single available port.

#### `findPorts(count: number, options?: PortFinderOptions): Promise<number[]>`

Finds multiple available ports.

#### `isPortAvailable(port: number, host?: string, options?: { timeout?: number }): Promise<boolean>`

Checks if a specific port is available.

#### `getPortStatus(port: number, host?: string, options?: { timeout?: number }): Promise<'available' | 'in-use' | 'permission-denied'>`

Like `isPortAvailable`, but tells a port in use (`EADDRINUSE`) apart from one
this process may not bind (`EACCES`/`EPERM`, usually a privileged port).

#### `reservePort(options?: PortFinderOptions): Promise<PortReservation>`

Finds an available port and keeps it bound until `reservation.release()`.

#### `addValidator(name: string, validate: (port: number) => boolean): void`

Adds a custom validator.

#### `removeValidator(name: string): void`

Removes a validator.

### Types

```typescript
interface PortFinderOptions {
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
}
```

## Error Handling

All errors thrown by this package are instances of `PortFinderError` with specific error codes:

- `INVALID_PORT` - Invalid port number (not an integer between 1 and 65535)
- `INVALID_RANGE` - Invalid port range (`start` > `end`)
- `INVALID_COUNT` - Invalid count parameter
- `INVALID_OPTIONS` - Invalid `exclude`, `host` or `validators` option
- `INVALID_VALIDATOR` - Invalid name or function passed to `addValidator`/`removeValidator`
- `UNKNOWN_VALIDATOR` - A validator name that is not registered
- `NO_AVAILABLE_PORT` - No available port found
- `INSUFFICIENT_PORTS` - Not enough available ports found
- `CHECK_FAILED` - The host cannot be used at all (not a local address, cannot be resolved, ...)
- `TIMEOUT` - Binding or closing the socket for one port check took longer than `timeout`

```javascript
const { findPort, PortFinderError } = require('@oxog/port-finder');

try {
  const port = await findPort({ start: 80, end: 80 });
} catch (error) {
  if (error instanceof PortFinderError && error.code === 'NO_AVAILABLE_PORT') {
    console.error('No available port found in the specified range');
  }
}
```

## ESM and CommonJS

`import` loads `dist/index.js` and `require` loads `dist/index.cjs`. If one process
loads both, for example your ESM app imports `@oxog/port-finder` and a CommonJS
dependency requires it, each build has its own state:

- **Validators:** a validator added with `addValidator()` through one build is unknown
  to the other, so passing its name there rejects with `UNKNOWN_VALIDATOR`. The
  built-in validators exist in both.
- **Reservations:** each build skips only the ports reserved through itself. The other
  build still finds the held socket when it checks the same addresses, but it can
  return a reserved port for a different `host` (a port reserved on `127.0.0.1` is
  free on `127.0.0.2`).
- **Errors:** each build has its own `PortFinderError` class, so `instanceof` fails for
  errors thrown by the other build. `error.name === 'PortFinderError'` and
  `error.code` work for both.

Load the package in one format throughout the app.

## Performance

This package uses efficient parallel scanning for finding multiple ports:

- Sequential scanning for consecutive port requirements
- Parallel scanning (100 ports at a time) for non-consecutive ports
- Early termination when enough ports are found
- Every probe socket is closed before its result is used

## Platform Support

- Node.js >= 18
- Windows, macOS, and Linux
- IPv4 and IPv6 support

## License

MIT

## Contributing

Contributions are welcome! Please ensure:
- All tests pass
- 100% test coverage is maintained
- Code follows the existing style
- No external runtime dependencies are added