#!/usr/bin/env node

import { findPort, findPorts, getPortStatus } from './index';
import { PortFinderError } from './types';
import { VERSION } from './version';

export interface CLIOptions {
  start?: number;
  end?: number;
  exclude?: number[];
  host?: string;
  count?: number;
  consecutive?: boolean;
  validators?: string[];
  check?: number;
  json?: boolean;
  help?: boolean;
  version?: boolean;
}

/** Writes one line; injectable so `main()` can be tested in-process. */
export interface CLIOutput {
  out(line: string): void;
  err(line: string): void;
}

const consoleOutput: CLIOutput = {
  out: (line) => console.log(line),
  err: (line) => console.error(line)
};

function requireValue(flag: string, value: string | undefined): string {
  if (value === undefined || (value.startsWith('-') && value.length > 1 && !/^-\d/.test(value))) {
    throw new Error(`Option ${flag} requires a value.`);
  }
  return value;
}

function parseInteger(flag: string, label: string, value: string | undefined): number {
  const raw = requireValue(flag, value).trim();
  // parseInt() would accept "80abc" or "3000.5"; only whole decimal numbers are valid.
  if (!/^-?\d+$/.test(raw)) {
    throw new Error(`Invalid ${label}: "${raw}". Must be a number.`);
  }
  return Number(raw);
}

function parseList(flag: string, value: string | undefined): string[] {
  return requireValue(flag, value)
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function parseArgs(args: string[]): CLIOptions {
  const options: CLIOptions = {};

  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    const next = args[i + 1];

    switch (arg) {
      case '-h':
      case '--help':
        options.help = true;
        break;
      case '-V':
      case '--version':
        options.version = true;
        break;
      case '-s':
      case '--start':
        options.start = parseInteger(arg, 'start port', next);
        i++;
        break;
      case '-e':
      case '--end':
        options.end = parseInteger(arg, 'end port', next);
        i++;
        break;
      case '-x':
      case '--exclude':
        options.exclude = parseList(arg, next).map((item) => parseInteger(arg, 'excluded port', item));
        i++;
        break;
      case '-H':
      case '--host':
        options.host = requireValue(arg, next);
        i++;
        break;
      case '-c':
      case '--count':
        options.count = parseInteger(arg, 'count', next);
        i++;
        break;
      case '--consecutive':
        options.consecutive = true;
        break;
      case '-v':
      case '--validators':
        options.validators = parseList(arg, next);
        i++;
        break;
      case '--check':
        options.check = parseInteger(arg, 'check port', next);
        i++;
        break;
      case '-j':
      case '--json':
        options.json = true;
        break;
      default:
        throw new Error(`Unknown option: "${arg}". Run port-finder --help for usage.`);
    }
  }

  return options;
}

export function helpText(): string {
  return `
port-finder - Find available network ports

Usage:
  port-finder [options]

Options:
  -h, --help           Show this help message
  -V, --version        Show the version number
  -s, --start <port>   Starting port (default: 3000)
  -e, --end <port>     Ending port (default: 65535)
  -x, --exclude <ports> Comma-separated list of ports to exclude
  -H, --host <host>    Host to check (default: all local wildcard and loopback addresses)
  -c, --count <n>      Number of ports to find (default: 1)
  --consecutive        Find consecutive ports
  -v, --validators <names> Comma-separated list of validators
  --check <port>       Check if a specific port is available
  -j, --json           Output in JSON format

Exit codes:
  0  success (for --check: the port is available)
  1  no port found, the checked port is in use or not permitted, or invalid input

Examples:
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
`;
}

export function printHelp(): void {
  console.log(helpText());
}

function reportError(error: unknown, json: boolean | undefined, output: CLIOutput): void {
  const message = error instanceof Error ? error.message : 'Unknown error';
  if (json) {
    const payload = error instanceof PortFinderError
      ? { message, code: error.code, details: error.details }
      : { message };
    output.err(JSON.stringify({ error: payload }));
  } else {
    output.err(`Error: ${message}`);
  }
}

/**
 * Runs the CLI and resolves to the process exit code.
 */
export async function main(args: string[], output: CLIOutput = consoleOutput): Promise<number> {
  let options: CLIOptions = {};

  try {
    options = parseArgs(args);

    if (options.help) {
      output.out(helpText());
      return 0;
    }

    if (options.version) {
      output.out(VERSION);
      return 0;
    }

    if (options.check !== undefined) {
      const status = await getPortStatus(options.check, options.host);
      const available = status === 'available';
      if (options.json) {
        output.out(JSON.stringify({ port: options.check, available, status }));
      } else if (status === 'permission-denied') {
        output.out(`Port ${options.check} is not permitted (binding it requires elevated privileges)`);
      } else {
        output.out(`Port ${options.check} is ${available ? 'available' : 'in use'}`);
      }
      return available ? 0 : 1;
    }

    const count = options.count ?? 1;
    const searchOptions = {
      start: options.start,
      end: options.end,
      exclude: options.exclude,
      host: options.host,
      validators: options.validators,
      consecutive: options.consecutive
    };

    if (count === 1) {
      const port = await findPort(searchOptions);
      output.out(options.json ? JSON.stringify({ port }) : String(port));
    } else {
      const ports = await findPorts(count, searchOptions);
      output.out(options.json ? JSON.stringify({ ports }) : ports.join(' '));
    }
    return 0;
  } catch (error) {
    reportError(error, options.json ?? args.some((arg) => arg === '-j' || arg === '--json'), output);
    return 1;
  }
}

/* istanbul ignore next -- only runs when executed as the bin */
if (require.main === module) {
  void main(process.argv.slice(2)).then((code) => {
    // exitCode instead of process.exit() so piped output is never cut off.
    process.exitCode = code;
  });
}
