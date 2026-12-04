# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.3.3] - 2026-12-04

### Documentation
- README: new "ESM and CommonJS" section. When one process loads both builds (an ESM app imports
  `@oxog/port-finder` and a CommonJS dependency requires it), each build has its own validator
  registry, its own set of reserved ports and its own `PortFinderError` class: a validator added
  through one build is unknown to the other, the other build can return a reserved port when it
  checks a different `host`, and `instanceof PortFinderError` fails for the other build's errors.
  The section says to load one format, and to check `error.name`/`error.code` instead of `instanceof`.

## [1.3.2] - 2026-12-03

### Fixed
- `findPort()`, `findPorts()` and `scanPorts()`/`scanPortsParallel()` could return a port that a concurrent
  `reservePort()` in the same process claimed while the search was probing it (before the reservation's socket was
  bound), so both callers got the same port. Searches now re-check reservations after probing and skip such ports.

## [1.3.1] - 2026-12-02

### Documentation
- README "Error Handling" example compiles under TypeScript `strict`: the caught `error` is `unknown` there, so the
  example checks `error instanceof PortFinderError` before reading `error.code`, and loads `PortFinderError` with
  `findPort`. The `PortFinderError` declaration under "Types" marks `code` and `details` `readonly`, as the class
  declares them.

### Internal
- `tests/readme/readme-examples.test.ts` runs every README example verbatim against an in-memory port table
  (`net.createServer` faked at the package seam, no real socket bound) and checks the results the README states.
  A drift guard fails when a README block changes without the test, and checks that every name a README block
  loads is exported by the package.

## [1.3.0] - 2026-12-02

### Added
- `timeout` option (milliseconds, default `2000`, `Infinity` disables it) for `findPort()`,
  `findPorts()` and `reservePort()`, and an optional `{ timeout }` third argument for
  `isPortAvailable()` and `getPortStatus()`. `checkPort()`, `scanPorts()` and
  `scanPortsParallel()` take it as an extra last argument. New error code `TIMEOUT`.

### Fixed
- A port check whose socket never finished binding or closing made `findPort()`,
  `findPorts()`, `reservePort()`, `isPortAvailable()` and `getPortStatus()` hang
  forever. Each check is now limited by `timeout` and rejects with `TIMEOUT`; a socket
  that binds after the timeout is closed again.

## [1.2.1] - 2026-12-02

### Fixed
- `reservation.release()` never resolved once any client had connected to the reserved
  port (for example a health check or a script polling the port), and a client
  connecting while `isPortAvailable()`, `getPortStatus()`, `findPort()` or `findPorts()`
  was probing a port made that call hang forever. The probing and holding sockets now
  drop incoming connections immediately.

## [1.2.0] - 2026-12-02

### Changed
- The package is now `"type": "module"`. The ESM build moved from `dist/index.mjs` to
  `dist/index.js` (types `dist/index.d.ts`) and the CommonJS build from `dist/index.js`
  to `dist/index.cjs` (types `dist/index.d.cts`); `main`, `module` and `types` point to
  the new files. `import` and `require` of `@oxog/port-finder` resolve through
  `exports` as before and expose the same exports. Tools that ignore `exports` and
  load `dist/index.js` directly now get the ESM build.
- The `port-finder` executable keeps its path (`dist/cli.js`) and is now an ESM file.
- Node.js 18 or newer is required (`engines` was `>=14.0.0`; Node 14 and 16 are
  end-of-life and were not tested).

### Internal
- Tests run on vitest 4 instead of jest (every test kept, 100% coverage still
  enforced); lint is ESLint 10 with typescript-eslint recommended-type-checked; tooling
  follows the shared @oxog standard (managed CI, Trusted Publishing release workflow,
  packed-archive checks with publint and Are The Types Wrong).
- The examples are CommonJS and were renamed to `.cjs`; they load `dist/index.cjs`.
- Tooling: adopted oxog-standard.

## [1.1.0] - 2026-11-30

This release also contains the fixes previously listed as "Unreleased" (CLI
numeric validation, example fixes, dev-dependency security updates); 1.0.0 is
the only version published before it.

### Fixed
- **ESM import was broken**: `import { findPort } from '@oxog/port-finder'` failed with
  `ERR_UNSUPPORTED_DIR_IMPORT` because the ESM build used extensionless imports and
  lived in a CommonJS package. The package is now built with tsup into `dist/index.mjs`
  (ESM) and `dist/index.js` (CommonJS), with separate type declarations per format.
- **Ports taken on another address were reported free**: with the default host the
  check only bound `0.0.0.0`, so a port held on `::1` (e.g. a dev server on `localhost`)
  was returned by `findPort()` and `server.listen(port)` then failed with `EADDRINUSE`.
  Without a `host` the port must now be free on `::`, `0.0.0.0`, `127.0.0.1` and `::1`.
- **Every error counted as "port in use"**: a host that cannot be bound (an address that
  does not belong to the machine, an unresolvable name, too many open files, ...) made
  `isPortAvailable()` return `false` and `findPort()` scan the whole range and report
  `NO_AVAILABLE_PORT`. Such errors now reject with `CHECK_FAILED` on the first probe.
  Privileged ports (`EACCES`/`EPERM`) are reported as `permission-denied` by the new
  `getPortStatus()` and as "not permitted" by `port-finder --check`.
- **Validator registry used a plain object**: names such as `toString` or `constructor`
  resolved to `Object.prototype` members and silently passed every port, and
  `addValidator('__proto__', fn)` replaced the registry's prototype. The registry is now
  a `Map`, and built-in lookups only consider own properties.
- Errors from validators (`Unknown validator: ...`, invalid `addValidator` arguments) are
  now `PortFinderError`s (`UNKNOWN_VALIDATOR`, `INVALID_VALIDATOR`) as documented, and an
  unknown validator name is reported before scanning starts.
- `scanPortsParallel(..., maxConcurrency)` with `0` (or a fraction/negative value) spun in
  an endless microtask loop that froze the whole process; it now rejects with
  `INVALID_OPTIONS`.
- `checkPort(0)` returned `true` (the OS picks a random port for 0); `checkPort`,
  `scanPorts` and `scanPortsParallel` now validate ports, ranges and counts.
- `exclude` entries that are not port numbers (e.g. `['8080']`) were silently ignored;
  they are now rejected with `INVALID_OPTIONS`, as are non-string hosts and a
  non-array `validators` option.
- CLI: values such as `40000abc` or `3000.5` were truncated by `parseInt` and accepted;
  a missing value for `-x`/`-v` crashed with a `TypeError` stack trace; unknown options
  were ignored (`--version` printed a port); `--count 0` silently searched for one port.
  These are now reported as `Error: ...` with exit code 1. The CLI sets
  `process.exitCode` instead of calling `process.exit()`.

### Added
- `reservePort(options)`: finds a port and keeps it bound until `release()`, closing
  the race between "found free" and "in use". Searches in the same process skip
  reserved ports, so concurrent callers never get the same reserved port.
- `getPortStatus(port, host?)` returning `'available' | 'in-use' | 'permission-denied'`.
- `VERSION` export, `port-finder --version` / `-V`, and an "Exit codes" help section.
- `PortStatus`, `PortReservation` and `PortFinderErrorCode` types; new error codes
  `INVALID_OPTIONS`, `INVALID_VALIDATOR`, `UNKNOWN_VALIDATOR` and `CHECK_FAILED`.
- `./package.json` export.

### Changed
- Behavior you may notice: without a `host`, fewer ports count as available (they must
  be free on IPv4 and IPv6 loopback/wildcard addresses); an explicit `host` checks only
  that address. Invalid hosts and invalid options now reject instead of returning
  `false` or being ignored. Host names are resolved once per call.
- Probe servers use `exclusive: true`, so checks inside cluster workers bind for real.
- Build output moved from `dist/cjs`, `dist/esm` and `dist/types` to `dist/index.js`,
  `dist/index.mjs`, `dist/index.d.ts`, `dist/index.d.mts` and `dist/cli.js`. Deep
  imports of the old paths no longer work; use the package name.
- `scanPorts`/`scanPortsParallel` no longer default `host` to `'0.0.0.0'`; an omitted
  host checks all default addresses, like the other functions.
- Tooling: tsup build, `test`/`test:coverage`/`test:package`/`check` scripts, CI on
  Node 18-24, a manual trusted-publishing workflow, and coverage now includes the CLI.
  The `rimraf` and `ts-node` dev dependencies were removed.

### Previously unreleased

#### Fixed
- TypeScript configuration now properly includes Node.js type definitions (removed restrictive `lib` option)
- ESLint configuration now correctly processes test files (added explicit exclude override in tsconfig.test.json)
- Platform-dependent test failure fixed by using consistently invalid IP address for error testing
- Redundant conditional logic in error handler simplified for better maintainability
- Missing `isPortAvailable` import added to advanced.js example file
- CLI argument parser now validates numeric inputs and provides clear error messages for invalid values

#### Security
- Updated `rimraf` from v5.0.10 to v6.1.0 to resolve command injection vulnerability in transitive `glob` dependency
- Resolved prototype pollution vulnerability in `js-yaml` dependency
- All security vulnerabilities eliminated (npm audit shows 0 vulnerabilities)

#### Changed
- Updated test expectations to match new CLI validation behavior

#### Documentation
- Added comprehensive bug analysis documentation (BUG_ANALYSIS.md)
- Added detailed bug fix report (BUG_FIX_REPORT.md)
- Added executive summary of analysis and fixes (COMPREHENSIVE_ANALYSIS_SUMMARY.md)

## [1.0.0] - 2025-07-26

### Added
- Initial release
- Core port finding functionality with `findPort()` and `findPorts()`
- Port availability checking with `isPortAvailable()`
- Plugin system for custom validators
- Built-in validators: `common-ports` and `privileged`
- CLI tool with comprehensive options
- Full TypeScript support with strict mode
- Dual package support (CommonJS and ESM)
- 100% test coverage
- Zero runtime dependencies
- Comprehensive documentation and examples