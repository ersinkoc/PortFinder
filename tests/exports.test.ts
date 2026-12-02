import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import * as portFinder from '../src/index';

describe('package entry', () => {
  it('exports the documented API', () => {
    const functions = [
      'isPortAvailable',
      'getPortStatus',
      'findPort',
      'findPorts',
      'reservePort',
      'addValidator',
      'removeValidator',
      'getValidator',
      'applyValidators',
      'validatePort',
      'validatePortRange',
      'checkPort',
      'scanPorts',
      'scanPortsParallel',
      'PortFinderError',
    ] as const;
    for (const name of functions) {
      expect(typeof portFinder[name]).toBe('function');
    }
    expect(typeof portFinder.builtInValidators).toBe('object');
  });

  it('VERSION matches package.json', () => {
    const manifest = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as {
      version: string;
    };
    expect(portFinder.VERSION).toBe(manifest.version);
  });
});
