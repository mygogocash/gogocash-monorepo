import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  escapeJsStringLiteral,
  mongoCaseInsensitiveRegex,
  mongoEq,
  mongoFilter,
  mongoIn,
  mongoNumberOrTextIn,
  mongoSetUpdate,
  mongoUpdate,
  normalizeSlugSegment,
  trustMongoOperators,
  requireFiniteNumber,
  requireObjectId,
  requireObjectIdHex,
  requireOneOf,
  requireTrimmedString,
} from './mongo-query';

function hasTrustedMark(value: object): boolean {
  return Object.getOwnPropertySymbols(value).some(
    (symbol) => symbol.description === 'mongoose#trustedSymbol',
  );
}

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

  it('trustMongoOperators > given an operator-only object > then marks that object', () => {
    const clause = trustMongoOperators({ $in: ['ok'] });
    expect(clause).toEqual({ $in: ['ok'] });
    expect(hasTrustedMark(clause)).toBe(true);
  });

  it('trustMongoOperators > given a spread copy > then an operator-only copy keeps the mark', () => {
    const original = trustMongoOperators({ $gte: new Date(0) });
    const copy = { ...original, $lte: new Date(1) };
    expect(hasTrustedMark(copy)).toBe(true);
    expect(hasTrustedMark(original)).toBe(true);
    expect(trustMongoOperators(copy)).toBe(copy);
    expect(hasTrustedMark(copy)).toBe(true);
  });

  it('trustMongoOperators > given a spread that adds a user key > then the mark is stripped', () => {
    const original = trustMongoOperators({ $gte: new Date(0) });
    const mixed = { ...original, status: 'ok' };
    expect(hasTrustedMark(mixed)).toBe(true);
    expect(trustMongoOperators(mixed)).toBe(mixed);
    expect(hasTrustedMark(mixed)).toBe(false);
    expect(hasTrustedMark(original)).toBe(true);
  });

  it('trustMongoOperators > given a mixed object, an id, or a scalar > then leaves it unmarked', () => {
    const mixed = { status: 'ok', $gt: 1 };
    const id = new Types.ObjectId();
    expect(trustMongoOperators(mixed)).toBe(mixed);
    expect(hasTrustedMark(mixed)).toBe(false);
    expect(trustMongoOperators(id)).toBe(id);
    expect(hasTrustedMark(id)).toBe(false);
    const empty = {};
    expect(trustMongoOperators(null)).toBeNull();
    expect(trustMongoOperators(['$in'])).toEqual(['$in']);
    expect(trustMongoOperators(empty)).toBe(empty);
    expect(hasTrustedMark(empty)).toBe(false);
  });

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
});
