import { describe, it, expect } from 'vitest';
import { PortFinderError } from '../src/types';

describe('PortFinderError', () => {
  it('carries message, code and name', () => {
    const error = new PortFinderError('Test error', 'TEST_CODE');
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(PortFinderError);
    expect(error.message).toBe('Test error');
    expect(error.code).toBe('TEST_CODE');
    expect(error.name).toBe('PortFinderError');
    expect(error.details).toBeUndefined();
  });

  it('keeps details', () => {
    const details = { port: 3000, nested: { reason: 'occupied' } };
    const error = new PortFinderError('Port unavailable', 'PORT_UNAVAILABLE', details);
    expect(error.details).toEqual(details);
  });

  it('has a stack trace', () => {
    expect(new PortFinderError('Test', 'TEST').stack).toContain('PortFinderError');
  });

  it('keeps null details', () => {
    expect(new PortFinderError('Null details', 'NULL', null).details).toBeNull();
  });
});
