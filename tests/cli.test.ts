import { describe, it, expect, afterEach, vi } from 'vitest';
import { type Server } from 'net';
import { parseArgs, printHelp, helpText, main, type CLIOutput } from '../src/cli';
import { VERSION } from '../src/version';
import { listen, close, portOf, ephemeralPort, privilegedPortsRestricted, itIf } from './helpers';

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

async function run(args: string[]): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const output: CLIOutput = { out: (line) => out.push(line), err: (line) => err.push(line) };
  const code = await main(args, output);
  return { code, stdout: out.join('\n'), stderr: err.join('\n') };
}

describe('CLI', () => {
  let servers: Server[] = [];

  afterEach(async () => {
    await Promise.all(servers.map(close));
    servers = [];
  });

  describe('parseArgs', () => {
    it('parses every option', () => {
      expect(
        parseArgs([
          '-s',
          '3000',
          '-e',
          '4000',
          '-x',
          '3001, 3002',
          '-H',
          '127.0.0.1',
          '-c',
          '5',
          '--consecutive',
          '-v',
          'privileged,common-ports',
          '-j',
        ])
      ).toEqual({
        start: 3000,
        end: 4000,
        exclude: [3001, 3002],
        host: '127.0.0.1',
        count: 5,
        consecutive: true,
        validators: ['privileged', 'common-ports'],
        json: true,
      });
      expect(
        parseArgs([
          '--start',
          '1',
          '--end',
          '2',
          '--exclude',
          '1',
          '--host',
          '::1',
          '--count',
          '1',
          '--validators',
          'a',
          '--json',
        ])
      ).toEqual({
        start: 1,
        end: 2,
        exclude: [1],
        host: '::1',
        count: 1,
        validators: ['a'],
        json: true,
      });
      expect(parseArgs(['--check', '3000'])).toEqual({ check: 3000 });
      expect(parseArgs(['-h'])).toEqual({ help: true });
      expect(parseArgs(['--help'])).toEqual({ help: true });
      expect(parseArgs(['-V'])).toEqual({ version: true });
      expect(parseArgs(['--version'])).toEqual({ version: true });
      expect(parseArgs([])).toEqual({});
    });

    it('accepts negative numbers as values so range errors are reported later', () => {
      expect(parseArgs(['-c', '-1'])).toEqual({ count: -1 });
    });

    it.each([
      [['-s', 'not-a-number'], 'Invalid start port'],
      [['-s', '80abc'], 'Invalid start port: "80abc"'],
      [['-e', '3000.5'], 'Invalid end port'],
      [['-c', 'abc'], 'Invalid count'],
      [['--check', 'invalid'], 'Invalid check port'],
      [['-x', '80,abc'], 'Invalid excluded port: "abc"'],
      [['-s'], 'Option -s requires a value'],
      [['-x'], 'Option -x requires a value'],
      [['-H'], 'Option -H requires a value'],
      [['-H', '--json'], 'Option -H requires a value'],
      [['-v'], 'Option -v requires a value'],
      [['--bogus'], 'Unknown option: "--bogus"'],
      [['3000'], 'Unknown option: "3000"'],
    ])('rejects %p', (args, message) => {
      expect(() => parseArgs(args)).toThrow(message);
    });
  });

  describe('help and version', () => {
    it('prints help', async () => {
      const result = await run(['--help']);
      expect(result.code).toBe(0);
      expect(result.stdout).toBe(helpText());
      for (const text of [
        'Usage:',
        'Options:',
        'Examples:',
        '-V, --version',
        '--check',
        'Exit codes:',
      ]) {
        expect(result.stdout).toContain(text);
      }
    });

    it('printHelp writes the help text to stdout', () => {
      const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      try {
        printHelp();
        expect(spy).toHaveBeenCalledWith(helpText());
      } finally {
        spy.mockRestore();
      }
    });

    it('prints the version', async () => {
      expect(await run(['-V'])).toEqual({ code: 0, stdout: VERSION, stderr: '' });
    });

    it('writes to the console by default', async () => {
      const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      try {
        expect(await main(['--version'])).toBe(0);
        expect(spy).toHaveBeenCalledWith(VERSION);
      } finally {
        spy.mockRestore();
      }
    });
  });

  describe('finding ports', () => {
    it('prints one port', async () => {
      const start = await ephemeralPort();
      const result = await run(['-s', String(start), '-e', String(Math.min(start + 20, 65535))]);
      expect(result.code).toBe(0);
      expect(Number(result.stdout)).toBeGreaterThanOrEqual(start);
    });

    it('prints JSON', async () => {
      const start = await ephemeralPort();
      const result = await run(['-j', '-s', String(start), '-H', '127.0.0.1']);
      expect(result.code).toBe(0);
      expect((JSON.parse(result.stdout) as { port: number }).port).toBeGreaterThanOrEqual(start);
    });

    it('prints several (consecutive) ports', async () => {
      const start = Math.min(await ephemeralPort(), 65000);
      const plain = await run(['-c', '3', '-s', String(start), '-H', '127.0.0.1']);
      expect(plain.code).toBe(0);
      expect(plain.stdout.split(' ')).toHaveLength(3);

      const consecutive = await run([
        '-c',
        '3',
        '--consecutive',
        '-j',
        '-s',
        String(start),
        '-H',
        '127.0.0.1',
      ]);
      const { ports } = JSON.parse(consecutive.stdout) as { ports: number[] };
      expect(ports).toHaveLength(3);
      expect(ports[2]).toBe((ports[0] as number) + 2);
    });

    it('keeps the single-port output for --consecutive with --count 1', async () => {
      const start = await ephemeralPort();
      const result = await run(['--consecutive', '-j', '-s', String(start), '-H', '127.0.0.1']);
      expect((JSON.parse(result.stdout) as { port: number }).port).toBeGreaterThanOrEqual(start);
    });

    it('excludes ports and applies validators', async () => {
      const start = await ephemeralPort();
      const result = await run([
        '-s',
        String(start),
        '-x',
        `${start},${start + 1}`,
        '-v',
        'privileged',
        '-H',
        '127.0.0.1',
      ]);
      expect(Number(result.stdout)).toBeGreaterThan(start + 1);
    });
  });

  describe('--check', () => {
    it('exits 0 for a free port', async () => {
      const port = await ephemeralPort();
      const result = await run(['--check', String(port), '-H', '127.0.0.1']);
      expect(result).toEqual({ code: 0, stdout: `Port ${port} is available`, stderr: '' });
    });

    it('exits 1 for a port in use', async () => {
      const server = await listen(0, '127.0.0.1');
      servers.push(server);
      const port = portOf(server);
      expect(await run(['--check', String(port)])).toEqual({
        code: 1,
        stdout: `Port ${port} is in use`,
        stderr: '',
      });
      const json = await run(['--check', String(port), '--json']);
      expect(JSON.parse(json.stdout)).toEqual({ port, available: false, status: 'in-use' });
    });

    itIf(privilegedPortsRestricted())('explains privileged ports', async () => {
      const result = await run(['--check', '80', '-H', '127.0.0.1']);
      expect(result.code).toBe(1);
      expect(result.stdout).toContain('requires elevated privileges');
    });
  });

  describe('errors', () => {
    it.each([
      [['--check', '0']],
      [['-s', '0']],
      [['-e', '70000']],
      [['-c', '-1']],
      [['-c', '0']],
      [['-v', 'unknown-validator']],
      [['-s', '45000', '-e', '45000', '-x', '45000']],
      [['-c', '10', '-s', '49000', '-e', '49002']],
      [['--nope']],
      [['-s']],
    ])('%p exits 1 with a message on stderr', async (args) => {
      const result = await run(args);
      expect(result.code).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toMatch(/^Error: /);
    });

    it('reports PortFinderError details as JSON', async () => {
      const result = await run(['-j', '-s', '45000', '-e', '45000', '-x', '45000']);
      expect(result.code).toBe(1);
      const { error } = JSON.parse(result.stderr) as {
        error: { message: string; code: string; details: unknown };
      };
      expect(error.code).toBe('NO_AVAILABLE_PORT');
      expect(error.details).toMatchObject({ start: 45000 });
    });

    it('reports argument errors as JSON when --json was requested', async () => {
      const result = await run(['--json', '-s', 'abc']);
      expect(result.code).toBe(1);
      expect(JSON.parse(result.stderr)).toEqual({
        error: { message: 'Invalid start port: "abc". Must be a number.' },
      });
    });

    it('writes errors to stderr by default', async () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        expect(await main(['--bogus'])).toBe(1);
        expect(spy).toHaveBeenCalledWith(
          'Error: Unknown option: "--bogus". Run port-finder --help for usage.'
        );
      } finally {
        spy.mockRestore();
      }
    });

    it('reports non-Error throwables', async () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        const output: CLIOutput = {
          out: () => {
            // eslint-disable-next-line @typescript-eslint/only-throw-error -- the CLI must report non-Error throwables
            throw 'boom';
          },
          err: (line) => console.error(line),
        };
        expect(await main(['--version'], output)).toBe(1);
        expect(spy).toHaveBeenCalledWith('Error: Unknown error');
      } finally {
        spy.mockRestore();
      }
    });
  });
});
