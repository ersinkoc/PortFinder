import { describe, it, expect, afterEach } from 'vitest';
import {
  addValidator,
  removeValidator,
  getValidator,
  applyValidators,
  builtInValidators,
} from '../src/validators';
import { PortFinderError } from '../src/types';

function thrown(fn: () => unknown): PortFinderError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(PortFinderError);
    return error as PortFinderError;
  }
  throw new Error('expected the call to throw');
}

describe('validators', () => {
  afterEach(() => {
    for (const name of [
      'test-validator',
      'always-false',
      'always-true',
      'test-overwrite',
      '__proto__',
      'constructor',
    ]) {
      removeValidator(name);
    }
  });

  describe('builtInValidators', () => {
    it('common-ports rejects well-known ports', () => {
      const validator = builtInValidators['common-ports'] as (port: number) => boolean;
      expect(validator(80)).toBe(false);
      expect(validator(443)).toBe(false);
      expect(validator(3000)).toBe(false);
      expect(validator(12345)).toBe(true);
    });

    it('privileged rejects ports below 1024', () => {
      const validator = builtInValidators['privileged'] as (port: number) => boolean;
      expect(validator(80)).toBe(false);
      expect(validator(1023)).toBe(false);
      expect(validator(1024)).toBe(true);
      expect(validator(8080)).toBe(true);
    });
  });

  describe('addValidator', () => {
    it('registers a custom validator', () => {
      const custom = (port: number): boolean => port > 5000;
      addValidator('test-validator', custom);
      expect(getValidator('test-validator')).toBe(custom);
    });

    it('rejects invalid names with INVALID_VALIDATOR', () => {
      expect(thrown(() => addValidator('', () => true)).message).toBe(
        'Validator name must be a non-empty string'
      );
      expect(thrown(() => addValidator(null as unknown as string, () => true)).code).toBe(
        'INVALID_VALIDATOR'
      );
    });

    it('rejects non-functions with INVALID_VALIDATOR', () => {
      expect(thrown(() => addValidator('test', null as unknown as () => boolean)).message).toBe(
        'Validator must be a function'
      );
      expect(thrown(() => addValidator('test', 'nope' as unknown as () => boolean)).code).toBe(
        'INVALID_VALIDATOR'
      );
    });

    it('overwrites an existing validator', () => {
      const first = (): boolean => true;
      const second = (): boolean => false;
      addValidator('test-overwrite', first);
      addValidator('test-overwrite', second);
      expect(getValidator('test-overwrite')).toBe(second);
    });

    it('stores "__proto__" and "constructor" as ordinary names', () => {
      const proto = (): boolean => true;
      const ctor = (): boolean => false;
      addValidator('__proto__', proto);
      addValidator('constructor', ctor);
      expect(getValidator('__proto__')).toBe(proto);
      expect(getValidator('constructor')).toBe(ctor);
      // The registry itself was not rewritten.
      expect(getValidator('call')).toBeUndefined();
      expect(getValidator('bind')).toBeUndefined();
    });
  });

  describe('removeValidator', () => {
    it('removes a validator', () => {
      addValidator('test-validator', () => true);
      removeValidator('test-validator');
      expect(getValidator('test-validator')).toBeUndefined();
    });

    it('rejects invalid names', () => {
      expect(thrown(() => removeValidator('')).code).toBe('INVALID_VALIDATOR');
      expect(thrown(() => removeValidator(null as unknown as string)).code).toBe(
        'INVALID_VALIDATOR'
      );
    });

    it('ignores unknown names', () => {
      expect(() => removeValidator('non-existent')).not.toThrow();
    });
  });

  describe('getValidator', () => {
    it('prefers custom validators over built-ins', () => {
      const custom = (): boolean => true;
      addValidator('test-validator', custom);
      expect(getValidator('test-validator')).toBe(custom);
      expect(getValidator('common-ports')).toBe(builtInValidators['common-ports']);
    });

    it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty', 'non-existent'])(
      'returns undefined for %p',
      (name) => {
        expect(getValidator(name)).toBeUndefined();
      }
    );
  });

  describe('applyValidators', () => {
    it('passes when every validator passes', () => {
      expect(applyValidators(2000, ['privileged'])).toBe(true);
      expect(applyValidators(1234, [])).toBe(true);
    });

    it('fails when any validator fails', () => {
      expect(applyValidators(80, ['privileged', 'common-ports'])).toBe(false);
      addValidator('always-false', () => false);
      addValidator('always-true', () => true);
      expect(applyValidators(1234, ['always-false', 'always-true'])).toBe(false);
    });

    it('works with custom validators', () => {
      addValidator('test-validator', (port) => port === 1234);
      expect(applyValidators(1234, ['test-validator'])).toBe(true);
      expect(applyValidators(5678, ['test-validator'])).toBe(false);
    });

    it('throws UNKNOWN_VALIDATOR for unknown or inherited names', () => {
      const error = thrown(() => applyValidators(1234, ['unknown-validator']));
      expect(error.code).toBe('UNKNOWN_VALIDATOR');
      expect(error.message).toBe('Unknown validator: unknown-validator');
      expect(thrown(() => applyValidators(1234, ['constructor'])).code).toBe('UNKNOWN_VALIDATOR');
    });

    it('reports an unknown name even after a failing validator', () => {
      expect(thrown(() => applyValidators(80, ['privileged', 'nope'])).code).toBe(
        'UNKNOWN_VALIDATOR'
      );
    });

    it('ignores a non-function entry placed on builtInValidators', () => {
      (builtInValidators as Record<string, unknown>)['broken'] = 42;
      try {
        expect(getValidator('broken')).toBeUndefined();
      } finally {
        delete (builtInValidators as Record<string, unknown>)['broken'];
      }
    });
  });
});
