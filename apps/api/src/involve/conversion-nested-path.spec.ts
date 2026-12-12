import { setNestedPath, unsetNestedPath } from './conversion-nested-path';

/*
 * The Postgres conversion adapter replays Mongo-style `$set` / `$inc` /
 * `$unset` updates onto a stored row by dotted path. A path segment of
 * `__proto__`, `constructor` or `prototype` would write through to
 * Object.prototype (CodeQL js/prototype-pollution-utility, alert #301), so the
 * helpers refuse those segments instead of following them.
 */

describe('setNestedPath', () => {
  it('given a dotted path > then writes a copy of each nested object', () => {
    const raw = { status: 'pending' };
    const row: Record<string, unknown> = { raw };
    setNestedPath(row, 'raw.status', 'approved');
    expect(row).toEqual({ raw: { status: 'approved' } });
    expect(raw).toEqual({ status: 'pending' });
  });

  it('given a missing parent > then creates it', () => {
    const row: Record<string, unknown> = {};
    setNestedPath(row, 'a.b.c', 1);
    expect(row).toEqual({ a: { b: { c: 1 } } });
  });

  it.each([
    '__proto__.polluted',
    'constructor.prototype.polluted',
    'raw.__proto__',
    'prototype',
  ])(
    'given the path %s > then throws and leaves Object.prototype alone',
    (path) => {
      const row: Record<string, unknown> = { raw: {} };
      expect(() => setNestedPath(row, path, 'yes')).toThrow(
        /unsafe update path/,
      );
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect(Object.prototype).not.toHaveProperty('polluted');
    },
  );
});

describe('unsetNestedPath', () => {
  it('given a dotted path > then deletes the leaf', () => {
    const row: Record<string, unknown> = { raw: { a: 1, b: 2 } };
    unsetNestedPath(row, 'raw.a');
    expect(row).toEqual({ raw: { b: 2 } });
  });

  it('given a missing parent > then does nothing', () => {
    const row: Record<string, unknown> = { raw: 1 };
    unsetNestedPath(row, 'x.y');
    expect(row).toEqual({ raw: 1 });
  });

  it.each(['missing.__proto__', 'raw.status.constructor'])(
    'given an unsafe leaf under a missing or scalar parent (%s) > then still throws',
    (path) => {
      const row: Record<string, unknown> = { raw: { status: 'x' } };
      expect(() => unsetNestedPath(row, path)).toThrow(/unsafe update path/);
    },
  );

  it.each([
    '__proto__.toString',
    'constructor.prototype.toString',
    'raw.__proto__',
  ])('given the path %s > then throws', (path) => {
    const row: Record<string, unknown> = { raw: {} };
    expect(() => unsetNestedPath(row, path)).toThrow(/unsafe update path/);
    expect(typeof Object.prototype.toString).toBe('function');
  });
});
