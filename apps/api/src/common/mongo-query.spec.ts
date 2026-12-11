import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  assertSafeMongoRecord,
  escapeJsStringLiteral,
  mongoCaseInsensitiveRegex,
  mongoEq,
  mongoFilter,
  mongoIn,
  mongoNumberOrTextIn,
  mongoSetUpdate,
  mongoUpdate,
  normalizeSlugSegment,
  requireFiniteNumber,
  requireObjectId,
  requireObjectIdHex,
  requireObjectIdValue,
  requireOneOf,
  requirePlainString,
  requireStrictFiniteNumber,
  requireTrimmedString,
  requireValidDate,
  sanitizeAllowlistedMongoFilter,
  sanitizeMongoRecord,
} from './mongo-query';

describe('mongo-query helpers', () => {
  it('requireObjectId > given invalid id > then throws', () => {
    expect(() => requireObjectId('not-an-id')).toThrow(BadRequestException);
  });

  it.each([123, { $ne: null }, ['507f1f77bcf86cd799439011'], null])(
    'requireObjectId > given non-string input %p > then rejects before coercion',
    (value) => {
      expect(() => requireObjectId(value)).toThrow(BadRequestException);
    },
  );

  it('requireObjectId > given valid id > then returns ObjectId', () => {
    const id = new Types.ObjectId().toHexString();
    expect(requireObjectId(id).toHexString()).toBe(id);
  });

  it('requireObjectIdHex > given valid id > then returns hex string', () => {
    const id = new Types.ObjectId().toHexString();
    expect(requireObjectIdHex(id)).toBe(id);
  });

  it('mongoCaseInsensitiveRegex > given metacharacters > then escapes input', () => {
    expect(mongoCaseInsensitiveRegex('a.*').$regex).toBe('a\\.\\*');
  });

  it('requireOneOf > given unknown value > then throws', () => {
    expect(() => requireOneOf('x', ['a', 'b'] as const, 'type')).toThrow(
      BadRequestException,
    );
  });

  it('normalizeSlugSegment > given long hyphen padding > then trims safely', () => {
    expect(normalizeSlugSegment('---hello---')).toBe('hello');
  });

  it('escapeJsStringLiteral > given quotes and backslashes > then escapes', () => {
    expect(escapeJsStringLiteral(`a\\'b`)).toBe(`a\\\\\\'b`);
  });

  it('mongoEq > given validated scalar > then wraps with $eq', () => {
    expect(mongoEq('pending')).toEqual({ $eq: 'pending' });
  });

  it('mongoIn > given validated values > then wraps with $in', () => {
    expect(mongoIn([1, 2, 3])).toEqual({ $in: [1, 2, 3] });
  });

  // #3053: aggregation `$match` does not cast, so a typed id must be offered
  // in both BSON types to find a row stored as a number or as text.
  it('mongoNumberOrTextIn > given an integer id > then matches it as text or as a number', () => {
    expect(mongoNumberOrTextIn('763322654')).toEqual({
      $in: ['763322654', 763322654],
    });
  });

  it('mongoNumberOrTextIn > given a negative integer id > then keeps the sign', () => {
    expect(mongoNumberOrTextIn('-42')).toEqual({ $in: ['-42', -42] });
  });

  it.each(['CV123', 'opt:123', '1e3', '12.5', '0x1F', '99999999999999999999'])(
    'mongoNumberOrTextIn > given %p > then matches the text only',
    (value) => {
      expect(mongoNumberOrTextIn(value)).toEqual({ $in: [value] });
    },
  );

  it('mongoFilter > given validated filter > then returns same object', () => {
    const filter = { status: mongoEq('active') };
    expect(mongoFilter(filter)).toBe(filter);
  });

  it('mongoUpdate > given validated update > then returns same object', () => {
    const update = { status: 'approved' };
    expect(mongoUpdate(update)).toBe(update);
  });

  it('mongoSetUpdate > given validated fields > then wraps with $set', () => {
    expect(mongoSetUpdate({ status: 'approved' })).toEqual({
      $set: { status: 'approved' },
    });
  });

  it('requireTrimmedString > given blank input > then throws', () => {
    expect(() => requireTrimmedString('   ', 10, 'name')).toThrow(
      BadRequestException,
    );
  });

  it.each([123, { $gt: '' }, ['valid-looking'], null])(
    'requireTrimmedString > given non-string input %p > then rejects before trimming',
    (value) => {
      expect(() => requireTrimmedString(value, 20, 'name')).toThrow(
        BadRequestException,
      );
    },
  );

  it('requireFiniteNumber > given NaN > then throws', () => {
    expect(() => requireFiniteNumber('abc', 'score')).toThrow(
      BadRequestException,
    );
  });

  it('requirePlainString > rejects non-string injection payloads and keeps strings', () => {
    expect(requirePlainString('', 'key')).toBe('');
    expect(requirePlainString('abc', 'key')).toBe('abc');
    for (const bad of [{ $ne: null }, 123, null, undefined, ['x']]) {
      expect(() => requirePlainString(bad, 'key')).toThrow(BadRequestException);
    }
  });

  it('requireStrictFiniteNumber > rejects objects, numeric strings, NaN, and null', () => {
    expect(requireStrictFiniteNumber(0, 'id')).toBe(0);
    expect(requireStrictFiniteNumber(42, 'id')).toBe(42);
    for (const bad of [{ $gt: 0 }, '42', null, NaN, Infinity]) {
      expect(() => requireStrictFiniteNumber(bad, 'id')).toThrow(
        BadRequestException,
      );
    }
  });

  it('requireValidDate > rejects invalid dates and objects', () => {
    const now = new Date('2026-12-07T00:00:00.000Z');
    expect(requireValidDate(now, 'now')).toBe(now);
    for (const bad of [new Date('invalid'), '2026-12-07', { $gt: 0 }, null]) {
      expect(() => requireValidDate(bad, 'now')).toThrow(BadRequestException);
    }
  });

  it('requireObjectIdValue > accepts ObjectId instances and valid hex strings', () => {
    const oid = new Types.ObjectId();
    expect(requireObjectIdValue(oid, 'id')).toBe(oid);
    expect(requireObjectIdValue(oid.toHexString(), 'id').toHexString()).toBe(
      oid.toHexString(),
    );
    expect(() => requireObjectIdValue({ $ne: null }, 'id')).toThrow(
      BadRequestException,
    );
  });

  it('sanitizeMongoRecord and assertSafeMongoRecord > reject $-operators and prototype keys while copying safely', () => {
    const clean = sanitizeMongoRecord(
      {
        name: 'Shop',
        nested: { tags: ['a'], dt: new Date('2026-12-07T00:00:00.000Z') },
      },
      'fields',
    );
    expect(clean).toEqual({
      name: 'Shop',
      nested: { tags: ['a'], dt: new Date('2026-12-07T00:00:00.000Z') },
    });
    const obj = { ok: true };
    expect(assertSafeMongoRecord(obj, 'changes')).toBe(obj);
    expect(() => sanitizeMongoRecord({ $set: { a: 1 } }, 'fields')).toThrow(
      BadRequestException,
    );
    expect(() =>
      sanitizeMongoRecord({ nested: { $gt: '' } }, 'fields'),
    ).toThrow(BadRequestException);
    const protoPayload = JSON.parse(
      '{"__proto__":{"polluted":true}}',
    ) as Record<string, unknown>;
    expect(() => sanitizeMongoRecord(protoPayload, 'fields')).toThrow(
      BadRequestException,
    );
    expect(() => assertSafeMongoRecord({ constructor: {} }, 'fields')).toThrow(
      BadRequestException,
    );
  });

  it('sanitizeAllowlistedMongoFilter > accepts allowlisted scalar/$eq/$in and rejects operators/unlisted fields', () => {
    const allowed = new Set(['status']);
    expect(
      sanitizeAllowlistedMongoFilter({ status: 'approved' }, allowed),
    ).toEqual({ status: 'approved' });
    expect(
      sanitizeAllowlistedMongoFilter(
        { status: { $in: ['pending', 'open'] } },
        allowed,
      ),
    ).toEqual({ status: { $in: ['pending', 'open'] } });
    expect(() =>
      sanitizeAllowlistedMongoFilter({ status: { $ne: null } }, allowed),
    ).toThrow(BadRequestException);
    expect(() =>
      sanitizeAllowlistedMongoFilter({ $where: '1==1' }, allowed),
    ).toThrow(BadRequestException);
    expect(() =>
      sanitizeAllowlistedMongoFilter({ other: 'x' }, allowed),
    ).toThrow(BadRequestException);
  });
});
