import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  BLANK_UNIQUE_CONTACT_FIELDS,
  blankValueFilter,
  buildUnsetUpdate,
  nullValueFilter,
  parseBlankContactOptions,
  runBlankUniqueContactCleanup,
  type BlankContactDatabase,
} from './blank-unique-contacts.cleanup';

type Doc = Record<string, unknown> & { _id: string };

/**
 * Minimal in-memory `users` collection that understands exactly the filters
 * the cleanup issues: `$and` / `$or` over field clauses, where a clause is
 * `{ $type: 'null' }`, `{ $type: 'string', $regex }`, `{ $type: 'array' }` or
 * `{ $not: <one of those> }`. Like MongoDB, a string or null clause also
 * matches an array-valued field when one of its elements has that type, so a
 * legacy `['', 'a@b.co']` row is a blank here exactly as it is on the server.
 * Anything else throws, so a filter change cannot silently match nothing here.
 */
function createDatabase(docs: Doc[], indexes: Record<string, unknown>[] = []) {
  type Clause = { $type?: string; $regex?: string; $not?: Clause };
  const typeMatches = (value: unknown, clause: Clause): boolean => {
    if (clause.$type === 'null') return value === null;
    if (clause.$type === 'string') {
      return (
        typeof value === 'string' && new RegExp(clause.$regex ?? '').test(value)
      );
    }
    if (clause.$type === 'array') return Array.isArray(value);
    throw new Error(`unexpected $type ${JSON.stringify(clause)}`);
  };
  const fieldMatches = (doc: Doc, field: string, clause: Clause): boolean => {
    for (const key of Object.keys(clause)) {
      if (!['$type', '$regex', '$not'].includes(key)) {
        throw new Error(`unexpected operator ${key} on ${field}`);
      }
    }
    if (clause.$not) return !fieldMatches(doc, field, clause.$not);
    if (!Object.prototype.hasOwnProperty.call(doc, field)) return false;
    const value = doc[field];
    const candidates = Array.isArray(value) ? [value, ...value] : [value];
    return candidates.some((candidate) => typeMatches(candidate, clause));
  };
  const matches = (doc: Doc, filter: Record<string, unknown>): boolean =>
    Object.entries(filter).every(([key, value]) => {
      if (key === '$and') {
        return (value as Record<string, unknown>[]).every((f) =>
          matches(doc, f),
        );
      }
      if (key === '$or') {
        return (value as Record<string, unknown>[]).some((f) =>
          matches(doc, f),
        );
      }
      if (key.startsWith('$')) {
        throw new Error(`unexpected filter ${JSON.stringify(filter)}`);
      }
      return fieldMatches(doc, key, value as Clause);
    });

  const updateMany = jest.fn(
    async (
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
    ) => {
      const hit = docs.filter((doc) => matches(doc, filter));
      for (const doc of hit) {
        for (const field of Object.keys(
          update.$unset as Record<string, unknown>,
        )) {
          delete doc[field];
        }
      }
      return { matchedCount: hit.length, modifiedCount: hit.length };
    },
  );

  const collection = {
    indexes: jest.fn(async () => indexes),
    countDocuments: jest.fn(
      async (filter: Record<string, unknown>) =>
        docs.filter((doc) => matches(doc, filter)).length,
    ),
    find: jest.fn(
      (filter: Record<string, unknown>, opts: { limit: number }) => ({
        toArray: async () =>
          docs
            .filter((doc) => matches(doc, filter))
            .slice(0, opts.limit)
            .map((doc) => ({ _id: doc._id })),
      }),
    ),
    updateMany,
  };

  return {
    docs,
    updateMany,
    database: {
      collection: jest.fn(() => collection),
    } as unknown as BlankContactDatabase,
  };
}

describe('blank-unique-contacts cleanup (#2812)', () => {
  describe('parseBlankContactOptions', () => {
    it('given no flags > then dry run', () => {
      expect(parseBlankContactOptions([]).apply).toBe(false);
    });
    it('given --apply > then apply', () => {
      expect(parseBlankContactOptions(['--apply']).apply).toBe(true);
    });
    it('given both flags > then dry run wins', () => {
      expect(parseBlankContactOptions(['--apply', '--dry-run']).apply).toBe(
        false,
      );
    });
  });

  it('never matches a MISSING field (a bare `{ f: null }` would)', () => {
    expect(nullValueFilter('email')).toEqual({ email: { $type: 'null' } });
    expect(blankValueFilter('mobile')).toEqual({
      $and: [
        {
          $or: [
            { mobile: { $type: 'string', $regex: '^\\s*$' } },
            { mobile: { $type: 'null' } },
          ],
        },
        { mobile: { $not: { $type: 'array' } } },
      ],
    });
    expect(buildUnsetUpdate('phone')).toEqual({ $unset: { phone: '' } });
  });

  const fixture = (): Doc[] => [
    { _id: 'a', email: '', mobile: '0811111111' },
    { _id: 'b', mobile: '' },
    { _id: 'c', mobile: '   ', verified_phone_e164: null },
    { _id: 'd', email: 'real@example.com' },
    { _id: 'e' },
  ];

  it('dry run > counts blanks per field, reports live index shape, writes nothing', async () => {
    const { database, updateMany, docs } = createDatabase(fixture(), [
      { name: '_id_', key: { _id: 1 } },
      { name: 'mobile_1', key: { mobile: 1 }, unique: true, sparse: true },
    ]);

    const report = await runBlankUniqueContactCleanup(database, {
      apply: false,
    });

    expect(updateMany).not.toHaveBeenCalled();
    expect(docs).toEqual(fixture());
    expect(report.mode).toBe('dry-run');
    expect(report.totalBlank).toBe(4);
    const byField = Object.fromEntries(report.fields.map((f) => [f.field, f]));
    expect(Object.keys(byField)).toEqual([...BLANK_UNIQUE_CONTACT_FIELDS]);
    expect(byField.email).toMatchObject({
      blankString: 1,
      explicitNull: 0,
      sampleIds: ['a'],
      index: null,
    });
    expect(byField.mobile).toMatchObject({
      blankString: 2,
      sampleIds: ['b', 'c'],
      index: {
        name: 'mobile_1',
        unique: true,
        sparse: true,
        partialFilterExpression: null,
      },
    });
    expect(byField.verified_phone_e164).toMatchObject({ explicitNull: 1 });
    expect(byField.email.unset).toBeUndefined();
  });

  it('apply > unsets only blank values and leaves real contacts alone', async () => {
    const { database, docs } = createDatabase(fixture());

    const report = await runBlankUniqueContactCleanup(database, {
      apply: true,
    });

    expect(docs).toEqual([
      { _id: 'a', mobile: '0811111111' },
      { _id: 'b' },
      { _id: 'c' },
      { _id: 'd', email: 'real@example.com' },
      { _id: 'e' },
    ]);
    const mobile = report.fields.find((f) => f.field === 'mobile');
    expect(mobile?.unset).toEqual({ matched: 2, modified: 2, remaining: 0 });
  });

  it('an array-valued contact > is reported under arrayValued, never counted as blank, and never written', async () => {
    const { database, docs } = createDatabase([
      { _id: 'arr', email: ['', 'a@b.co'] },
      { _id: 'blank', email: '' },
    ]);

    const dry = await runBlankUniqueContactCleanup(database, { apply: false });
    expect(dry.fields.find((f) => f.field === 'email')).toMatchObject({
      arrayValued: 1,
      blankString: 1,
      explicitNull: 0,
      sampleIds: ['blank'],
    });

    const applied = await runBlankUniqueContactCleanup(database, {
      apply: true,
    });
    expect(docs).toEqual([
      { _id: 'arr', email: ['', 'a@b.co'] },
      { _id: 'blank' },
    ]);
    expect(applied.fields.find((f) => f.field === 'email')?.unset).toEqual({
      matched: 1,
      modified: 1,
      remaining: 0,
    });
    // Counted before the write: only the real blank, never the array row.
    expect(applied.totalBlank).toBe(1);
  });

  it('npm entries > the audit is forced read-only and the cleanup needs --apply typed out', () => {
    const packageJson = JSON.parse(
      readFileSync(resolve(__dirname, '../../package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };
    const audit = packageJson.scripts['audit:blank-unique-contacts'];
    const cleanup = packageJson.scripts['cleanup:blank-unique-contacts'];

    expect(audit).toContain('scripts/cleanup-blank-unique-contacts.ts');
    // --dry-run beats --apply, so the audit entry cannot write even if an
    // operator appends --apply to it.
    expect(audit).toContain('--dry-run');
    expect(cleanup).toContain('scripts/cleanup-blank-unique-contacts.ts');
    expect(cleanup).not.toContain('--apply');
    expect(
      existsSync(
        resolve(__dirname, '../../scripts/cleanup-blank-unique-contacts.ts'),
      ),
    ).toBe(true);
  });

  it('apply twice > the second run is a no-op (idempotent)', async () => {
    const { database, updateMany } = createDatabase(fixture());
    await runBlankUniqueContactCleanup(database, { apply: true });
    updateMany.mockClear();

    const second = await runBlankUniqueContactCleanup(database, {
      apply: true,
    });

    expect(updateMany).not.toHaveBeenCalled();
    expect(second.totalBlank).toBe(0);
  });
});
