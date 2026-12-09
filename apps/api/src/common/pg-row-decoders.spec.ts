import { Types } from 'mongoose';

import {
  applyCompatField,
  castError,
  decodeDateColumn,
  decodeJsonExtraValue,
  decodeNumericValue,
  decodeObjectIdValue,
  decodeStoredUserCompatRow,
  dedupeStrings,
  encodeJsonExtraValue,
  fromUtcIso,
  isPlainObject,
  pgPatchTextArrayKeysSql,
  utcColSql,
} from './pg-row-decoders';

describe('pg-row-decoders', () => {
  it('utcColSql strips table prefix from default alias and preserves explicit alias', () => {
    expect(utcColSql('created_at')).toBe(
      `to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at`,
    );
    expect(utcColSql('c.created_at')).toBe(
      `to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at`,
    );
    expect(utcColSql('occurred_at', 'occurred_at_utc')).toBe(
      `to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS occurred_at_utc`,
    );
  });

  it('fromUtcIso parses ISO strings, passes Date through, and throws on invalid timestamp', () => {
    const d = new Date('2026-01-02T03:04:05.678Z');
    expect(fromUtcIso(null)).toBeUndefined();
    expect(fromUtcIso(undefined)).toBeUndefined();
    expect(fromUtcIso(d)).toBe(d);
    expect(fromUtcIso('2026-01-02T03:04:05.678Z')?.toISOString()).toBe(
      '2026-01-02T03:04:05.678Z',
    );
    expect(() => fromUtcIso('not-a-timestamp')).toThrow(
      'Invalid UTC timestamp',
    );
  });

  it('round-trips Date and ObjectId through encodeJsonExtraValue / decodeJsonExtraValue', () => {
    const id = new Types.ObjectId('64b000000000000000000001');
    const when = new Date('2026-05-06T07:08:09.000Z');
    const encoded = encodeJsonExtraValue({
      id,
      when,
      skip: undefined,
      nested: [{ oid: id }],
    });
    const decoded = decodeJsonExtraValue(encoded) as Record<string, unknown>;
    expect(decoded.id).toBeInstanceOf(Types.ObjectId);
    expect((decoded.id as Types.ObjectId).toHexString()).toBe(id.toHexString());
    expect(decoded.when).toEqual(when);
    expect('skip' in decoded).toBe(false);
    expect(
      (
        (decoded.nested as Record<string, unknown>[])[0].oid as Types.ObjectId
      ).toHexString(),
    ).toBe(id.toHexString());
  });

  it('decodes extended $oid wrappers only when decodeExtendedOid is enabled', () => {
    const hex = '64b000000000000000000002';
    const input = { ref: { $oid: hex } };
    expect(decodeJsonExtraValue(input)).toEqual({ ref: { $oid: hex } });
    const decoded = decodeJsonExtraValue(input, {
      decodeExtendedOid: true,
    }) as { ref: unknown };
    expect(decoded.ref).toBeInstanceOf(Types.ObjectId);
    expect((decoded.ref as Types.ObjectId).toHexString()).toBe(hex);
  });

  it('decodes numeric, ObjectId, plain-object, and date compat helpers cleanly', () => {
    expect(decodeNumericValue(null)).toBeUndefined();
    expect(decodeNumericValue('42.5')).toBe(42.5);
    expect(decodeNumericValue('abc')).toBeUndefined();

    expect(
      (
        decodeObjectIdValue('64b0000000000000000000AA') as Types.ObjectId
      ).toHexString(),
    ).toBe('64b0000000000000000000aa');
    expect(decodeObjectIdValue('raw-tag')).toBe('raw-tag');

    expect(isPlainObject({ a: 1 })).toBe(true);
    expect(isPlainObject(new Date())).toBe(false);
    expect(isPlainObject(new Types.ObjectId())).toBe(false);

    expect(
      decodeDateColumn('2026-01-01T00:00:00.000Z', 'null', null),
    ).toBeNull();
    expect(decodeDateColumn(null, 'string', 'legacy')).toBe('legacy');
    expect(decodeDateColumn(null, 'number', 12345)).toBe(12345);
    expect(decodeDateColumn('2026-01-01T00:00:00.000Z', null, null)).toEqual(
      new Date('2026-01-01T00:00:00.000Z'),
    );

    const err = castError('ObjectId', '_id', 'bad');
    expect(err.name).toBe('CastError');
  });

  it('applyCompatField honors absent and null marker sets', () => {
    const out: Record<string, unknown> = {};
    const nulls = new Set(['email']);
    const absent = new Set(['deleted']);
    applyCompatField(out, 'deleted', 'x', { nulls, absent });
    applyCompatField(out, 'email', 'ignored', { nulls, absent });
    applyCompatField(out, 'market', 'TH', { nulls, absent });
    applyCompatField(out, 'empty', undefined, { nulls, absent });
    expect(out).toEqual({ email: null, market: 'TH' });
  });

  it('pgPatchTextArrayKeysSql builds linear parameterized SQL and rejects unsafe idents', () => {
    const removeOnly = pgPatchTextArrayKeysSql('stored_null_keys', [
      'needs_update_at',
      'updatedAt',
      'needs_update_at',
    ]).compile();
    expect(removeOnly.text).toContain('NULLIF(');
    expect(removeOnly.text).toContain('array_remove(');
    expect(removeOnly.values).toEqual(['needs_update_at', 'updatedAt']);

    const removeAndAdd = pgPatchTextArrayKeysSql(
      'stored_null_keys',
      ['needs_update_at', 'updatedAt'],
      ['market', 'currency', 'market'],
    ).compile();
    expect(removeAndAdd.text).toContain('NULLIF(');
    expect(removeAndAdd.text).toContain('unnest(');
    expect(removeAndAdd.values).toEqual([
      'needs_update_at',
      'updatedAt',
      ['market', 'currency'],
    ]);
    expect(() => pgPatchTextArrayKeysSql('stored_null_keys; DROP', [])).toThrow(
      'Invalid SQL text[] identifier',
    );
  });

  it('decodeStoredUserCompatRow preserves username numbers, merged_into_user_id, nulls, extra, and optional lock fields', () => {
    const row = decodeStoredUserCompatRow(
      {
        id: '64b000000000000000000001',
        id_firebase: 'fb-1',
        email: null,
        username: null,
        username_kind: 'number',
        username_raw: 99,
        address: '0xabc',
        country: 'TH',
        market: 'TH',
        locale: 'th',
        disabled: false,
        disabled_text: null,
        wallet_frozen: null,
        merged_into_user_id: '64b000000000000000000002',
        merged_into_user_id_raw: null,
        withdraw_lock_seq: '7',
        created_at: '2026-01-01T00:00:00.000Z',
        created_at_kind: null,
        created_at_raw: null,
        updated_at: '2026-01-02T00:00:00.000Z',
        stored_null_keys: ['email'],
        extra: { customFlag: true, email: 'should-not-overwrite' },
      },
      { includeAddress: true, includeWithdrawLockSeq: true },
    );

    expect(row._id).toBeInstanceOf(Types.ObjectId);
    expect(row.username).toBe(99);
    expect(row.email).toBeNull();
    expect(row.address).toBe('0xabc');
    expect(row.withdraw_lock_seq).toBe(7);
    expect(row.merged_into_user_id).toBeInstanceOf(Types.ObjectId);
    expect(row.customFlag).toBe(true);
  });

  it('dedupeStrings deduplicates values while preserving first-seen order', () => {
    expect(dedupeStrings(['A', 'a', 'b', 'a'], { lowercase: true })).toEqual([
      'a',
      'b',
    ]);
    expect(
      dedupeStrings(
        ['bad', '64b0000000000000000000AA', '64b0000000000000000000aa'],
        {
          lowercase: true,
          pattern: /^[0-9a-f]{24}$/i,
        },
      ),
    ).toEqual(['64b0000000000000000000aa']);
  });
});
