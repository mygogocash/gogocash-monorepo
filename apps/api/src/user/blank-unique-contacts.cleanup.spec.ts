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
 * the cleanup issues: `{ f: { $type: 'null' } }`,
 * `{ f: { $type: 'string', $regex } }` and `$or` of those. Anything else
 * throws, so a filter change cannot silently match nothing here.
 */
function createDatabase(docs: Doc[], indexes: Record<string, unknown>[] = []) {
  const matchesClause = (doc: Doc, clause: Record<string, unknown>) => {
    const [field, cond] = Object.entries(clause)[0] as [
      string,
      { $type: string; $regex?: string },
    ];
    if (!Object.prototype.hasOwnProperty.call(doc, field)) return false;
    const value = doc[field];
    if (cond.$type === 'null') return value === null;
    if (cond.$type === 'string') {
      return (
        typeof value === 'string' && new RegExp(cond.$regex ?? '').test(value)
      );
    }
    throw new Error(`unexpected filter ${JSON.stringify(clause)}`);
  };
  const matches = (doc: Doc, filter: Record<string, unknown>) =>
    Array.isArray(filter.$or)
      ? (filter.$or as Record<string, unknown>[]).some((c) =>
          matchesClause(doc, c),
        )
      : matchesClause(doc, filter);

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
      $or: [
        { mobile: { $type: 'string', $regex: '^\\s*$' } },
        { mobile: { $type: 'null' } },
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
