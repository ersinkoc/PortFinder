import { it } from 'vitest';
import { readFileSync } from 'fs';
import { networkInterfaces } from 'os';
import { createServer, type Server, type AddressInfo } from 'net';

/** Binds a real server owned by the test. Port 0 asks the OS for an ephemeral port. */
export function listen(port: number, host: string): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen({ port, host }, () => resolve(server));
  });
}

export function portOf(server: Server): number {
  return (server.address() as AddressInfo).port;
}

export function close(server: Server): Promise<void> {
  return new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
  });
}

/** Resolves with the bind error code, or 'ok' (and closes the server again). */
export async function tryListen(port: number, host: string): Promise<string> {
  try {
    await close(await listen(port, host));
    return 'ok';
  } catch (error) {
    return String((error as NodeJS.ErrnoException).code);
  }
}

/** An ephemeral port the OS reported as free a moment ago. */
export async function ephemeralPort(host = '127.0.0.1'): Promise<number> {
  const server = await listen(0, host);
  const port = portOf(server);
  await close(server);
  return port;
}

/** Number of listening TCP server handles still open in this process. */
export function openServerHandles(): number {
  return process.getActiveResourcesInfo().filter((name) => name === 'TCPServerWrap').length;
}

/** Whether the loopback interface has an IPv6 address (decided synchronously, for `itIf`). */
export function hasIPv6Loopback(): boolean {
  return Object.values(networkInterfaces()).some((addresses) =>
    (addresses ?? []).some((address) => address.address === '::1')
  );
}

/** True when this process cannot bind privileged ports (non-root Linux with the default sysctl). */
export function privilegedPortsRestricted(): boolean {
  if (
    process.platform !== 'linux' ||
    typeof process.getuid !== 'function' ||
    process.getuid() === 0
  ) {
    return false;
  }
  try {
    return Number(readFileSync('/proc/sys/net/ipv4/ip_unprivileged_port_start', 'utf8')) > 80;
  } catch {
    return false;
  }
}

export const itIf = (condition: boolean): typeof it.skip => (condition ? it : it.skip);
