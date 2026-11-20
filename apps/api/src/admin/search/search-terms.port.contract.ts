import { Types } from 'mongoose';

import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type { SearchTermsPort } from './search-terms.port';

/**
 * The contract every `SearchTermsPort` adapter keeps (#6402 Part 25a). In CI
 * the real MongoDB adapter runs it over in-memory models
 * (`search-terms.port.contract.fake.spec.ts`); a real replica set runs it
 * with `npm run test:mongo` (`search-terms.port.contract.mongo.spec.ts`),
 * which also pins the collection names and the blacklist's unique index.
 * Data is synthetic.
 *
 * - Every read by id and every write has a decoy row stored BEFORE the row it
 *   targets, so a call that loses its id reaches the decoy, and each test
 *   checks the decoy is untouched.
 * - The id no row has sorts below every stored term and entry, and each
 *   unknown-id test stores a row above it, so a read or a write whose id
 *   clause is widened upward (`_id: { $gte: id }`) reaches that row and
 *   fails. The decoy stored before each target catches an id clause that is
 *   dropped or widened downward (`$lte`).
 * - The import's one filter, the term, has decoys that differ from the
 *   imported word in case alone, each next to a row that matches it.
 * - Each list pins its sort with rows stored against it, values of every
 *   kind the sort meets (missing, null, negative, fraction), and the exact
 *   keys of its rows.
 * - Every method that sends a command rejects on a store that is down.
 */
export interface SearchTermsContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): SearchTermsPort;
  /** Empties both stores (the blacklist keeps its unique term index). */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port. */
  store(kind: TermsStore, ...rows: Row[]): Promise<void>;
  /** Every row of a store as stored, read outside the port, its id as text, by id. */
  stored(kind: TermsStore): Promise<Row[]>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): SearchTermsPort;
}

export type TermsStore = 'featured' | 'blacklist';

type Row = Record<string, unknown>;
type Window = { from: number; to: number };

const at = (iso: string) => new Date(`2026-11-${iso}Z`);
const hexOf = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
/** A featured term's id, as the port takes and answers it. */
const termId = (n: number) => hexOf('6425a1', n);
/** A blacklist entry's id, as the port takes and answers it. */
const entryId = (n: number) => hexOf('6425b2', n);
/**
 * An id no stored row has. It sorts below every stored term (`6425a1...`)
 * and entry (`6425b2...`), so an adapter that widens an id clause upward
 * (`_id: { $gte: id }`) finds a stored row for it (#6858 review L1).
 */
const NO_SUCH_ID = hexOf('6425a0', 1);

/** A stored featured term with every field the schema has. */
function term(n: number, overrides: Row = {}): Row {
  return {
    _id: new Types.ObjectId(termId(n)),
    term: `synthetic term ${n}`,
    sort_order: n,
    is_active: true,
    createdAt: at(`01T0${n % 10}:00:00.000`),
    updatedAt: at(`02T0${n % 10}:00:00.000`),
    __v: 0,
    ...overrides,
  };
}

/** A stored blacklist entry with every field the schema has. */
function entry(n: number, overrides: Row = {}): Row {
  return {
    _id: new Types.ObjectId(entryId(n)),
    term: `synthetic word ${n}`,
    reason: `synthetic reason ${n}`,
    createdAt: at(`03T0${n % 10}:00:00.000`),
    updatedAt: at(`04T0${n % 10}:00:00.000`),
    __v: 0,
    ...overrides,
  };
}

/** The row without these keys: a legacy row that never stored them. */
function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

/** What the port answers for a stored row: every field as stored, the id as text. */
const answered = (row: Row): Row => ({
  ...row,
  _id: (row._id as Types.ObjectId).toHexString(),
});

const byId = (rows: Row[]) =>
  [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));

/** Runs a write and answers the clock's bounds around it. */
async function timed<T>(
  run: () => Promise<T>,
): Promise<{ value: T; window: Window }> {
  const from = Date.now();
  const value = await run();
  return { value, window: { from, to: Date.now() } };
}

function expectWrittenWithin(value: unknown, window: Window): void {
  expect(value).toBeInstanceOf(Date);
  const ms = (value as Date).getTime();
  expect(ms).toBeGreaterThanOrEqual(window.from);
  expect(ms).toBeLessThanOrEqual(window.to);
}

export function describeSearchTermsPortContract(
  name: string,
  makeHarness: () => SearchTermsContractHarness,
): void {
  describe(`SearchTermsPort contract: ${name}`, () => {
    let harness: SearchTermsContractHarness;
    let port: SearchTermsPort;

    beforeAll(() => {
      harness = makeHarness();
    });

    beforeEach(async () => {
      await harness.reset();
      port = harness.port();
    });

    describe('listFeaturedTerms', () => {
      it('answers every term with every stored field, its id as text, sort_order going up with none first', async () => {
        const rows = [
          term(1, { sort_order: 2 }),
          term(2, { sort_order: 0, is_active: false }),
          // A legacy term that stored only its text.
          without(
            term(3),
            'sort_order',
            'is_active',
            'createdAt',
            'updatedAt',
            '__v',
          ),
          term(4, { sort_order: -1, note: 'a field the schema never had' }),
          term(5, { sort_order: 1.5 }),
          term(6, { sort_order: null }),
        ];
        await harness.store('featured', ...rows);

        const listed = await port.listFeaturedTerms();

        for (const row of listed) {
          expectExactPortRow(row, Object.keys(row));
        }
        // Terms 3 (missing) and 6 (null) tie for first: no promised order.
        expect(byId(listed.slice(0, 2))).toEqual(
          [rows[2], rows[5]].map(answered),
        );
        expect(listed.slice(2)).toEqual(
          [rows[3], rows[1], rows[4], rows[0]].map(answered),
        );
        expectExactPortRow(listed[2], Object.keys(rows[3]));
        expectExactPortRow(
          listed.find((row) => row._id === termId(3)),
          ['_id', 'term'],
        );
      });

      it('answers no terms when none is stored', async () => {
        await harness.store('blacklist', entry(1));
        await expect(port.listFeaturedTerms()).resolves.toEqual([]);
      });

      it('rejects when the store is down', async () => {
        await expect(
          harness.brokenPort().listFeaturedTerms(),
        ).rejects.toThrow();
      });
    });

    describe('addFeaturedTerm', () => {
      it('adds a term with sort_order 0, active, stamped now, and answers it as stored', async () => {
        await harness.store('featured', term(1));

        const { value: added, window } = await timed(() =>
          port.addFeaturedTerm({ term: 'synthetic new' }),
        );

        expectExactPortRow(added, [
          '_id',
          'term',
          'sort_order',
          'is_active',
          'createdAt',
          'updatedAt',
          '__v',
        ]);
        expect(added).toEqual({
          _id: expect.stringMatching(/^[0-9a-f]{24}$/),
          term: 'synthetic new',
          sort_order: 0,
          is_active: true,
          createdAt: added.updatedAt,
          updatedAt: expect.any(Date),
          __v: 0,
        });
        expectWrittenWithin(added.updatedAt, window);
        expect(await harness.stored('featured')).toEqual(
          byId([answered(term(1)), added]),
        );
      });

      it('stores every given field as given', async () => {
        const added = await port.addFeaturedTerm({
          term: '  Synthetic Spaced  ',
          sort_order: -2.5,
          is_active: false,
        });

        expect(added).toEqual(
          expect.objectContaining({
            term: '  Synthetic Spaced  ',
            sort_order: -2.5,
            is_active: false,
          }),
        );
        expect(await harness.stored('featured')).toEqual([added]);
      });

      it('adds a term whose text is already featured as a second term', async () => {
        await harness.store('featured', term(1));

        const added = await port.addFeaturedTerm({ term: 'synthetic term 1' });

        expect(added._id).not.toBe(termId(1));
        expect(await harness.stored('featured')).toEqual(
          byId([answered(term(1)), added]),
        );
      });

      it('refuses a missing term and an empty term, and stores nothing', async () => {
        await harness.store('featured', term(1));

        await expect(port.addFeaturedTerm({ sort_order: 3 })).rejects.toThrow();
        await expect(port.addFeaturedTerm({ term: '' })).rejects.toThrow();
        expect(await harness.stored('featured')).toEqual([answered(term(1))]);
      });

      it('rejects when the store is down', async () => {
        await expect(
          harness.brokenPort().addFeaturedTerm({ term: 'synthetic new' }),
        ).rejects.toThrow();
      });
    });

    describe('featuredTerm', () => {
      it('answers the term with this id with every stored field, an inactive one too, and not the term stored before it', async () => {
        // Inactive, so a read that adds `is_active: { $ne: false }` fails (#6852 L1).
        const legacy = without(
          term(2, { is_active: false }),
          'sort_order',
          'createdAt',
          'updatedAt',
          '__v',
        );
        await harness.store('featured', term(1), { ...legacy, note: null });

        const found = await port.featuredTerm(termId(2));

        expect(found).toEqual(answered({ ...legacy, note: null }));
        expectExactPortRow(found, ['_id', 'term', 'is_active', 'note']);
      });

      it('answers null for an id no term has', async () => {
        // Term 1 sorts above this id, so a read widened to `$gte` finds it.
        await harness.store('featured', term(1));
        await harness.store(
          'blacklist',
          entry(1, { _id: new Types.ObjectId(NO_SUCH_ID) }),
        );

        await expect(port.featuredTerm(NO_SUCH_ID)).resolves.toBeNull();
      });

      it('rejects when the store is down', async () => {
        await expect(
          harness.brokenPort().featuredTerm(termId(1)),
        ).rejects.toThrow();
      });
    });

    describe('updateFeaturedTerm', () => {
      it('sets exactly the given fields and the update time on the term with this id, an inactive one too, and answers it after the write', async () => {
        // Inactive, so a write that adds `is_active: { $ne: false }` fails (#6852 L1).
        const target = term(2, { is_active: false });
        await harness.store('featured', term(1), target);

        const { value: updated, window } = await timed(() =>
          port.updateFeaturedTerm(termId(2), {
            sort_order: 7,
            is_active: true,
          }),
        );

        expect(updated).toEqual({
          ...answered(target),
          sort_order: 7,
          is_active: true,
          updatedAt: expect.any(Date),
        });
        expectExactPortRow(updated, Object.keys(target));
        expectWrittenWithin(updated!.updatedAt, window);
        expect(await harness.stored('featured')).toEqual([
          answered(term(1)),
          updated,
        ]);
      });

      it('moves only the update time when no field is given, or a stored value is given again', async () => {
        await harness.store(
          'featured',
          term(1),
          term(2, { is_active: false }),
          term(3),
        );

        const { value: none, window } = await timed(() =>
          port.updateFeaturedTerm(termId(2), {}),
        );
        const same = await port.updateFeaturedTerm(termId(3), {
          term: 'synthetic term 3',
          sort_order: 3,
        });

        expect(none).toEqual({
          ...answered(term(2, { is_active: false })),
          updatedAt: expect.any(Date),
        });
        expectWrittenWithin(none!.updatedAt, window);
        expect(same).toEqual({
          ...answered(term(3)),
          updatedAt: expect.any(Date),
        });
        expect((same!.updatedAt as Date).getTime()).not.toBe(
          (term(3).updatedAt as Date).getTime(),
        );
        expect(await harness.stored('featured')).toEqual([
          answered(term(1)),
          none,
          same,
        ]);
      });

      it('stores a value as given, with no check of the term rules', async () => {
        await harness.store('featured', term(1), term(2));

        const updated = await port.updateFeaturedTerm(termId(2), { term: '' });

        expect(updated).toEqual(expect.objectContaining({ term: '' }));
        expect((await harness.stored('featured'))[1]).toEqual(updated);
      });

      it('answers null for an id no term has, and writes and creates nothing', async () => {
        // Term 1 sorts above this id, so a write widened to `$gte` changes it.
        await harness.store('featured', term(1));

        await expect(
          port.updateFeaturedTerm(NO_SUCH_ID, { sort_order: 9 }),
        ).resolves.toBeNull();
        expect(await harness.stored('featured')).toEqual([answered(term(1))]);
      });

      it('leaves the fields object it was given as it was', async () => {
        await harness.store('featured', term(1));
        const fields = { term: 'synthetic renamed' };

        await port.updateFeaturedTerm(termId(1), fields);

        expect(fields).toStrictEqual({ term: 'synthetic renamed' });
      });

      it('rejects when the store is down', async () => {
        await expect(
          harness.brokenPort().updateFeaturedTerm(termId(1), { sort_order: 1 }),
        ).rejects.toThrow();
      });
    });

    describe('deleteFeaturedTerm', () => {
      it('deletes the term with this id, an inactive one too, and not the term stored before it', async () => {
        // Inactive, so a delete that adds `is_active: { $ne: false }` fails (#6852 L1).
        await harness.store(
          'featured',
          term(1),
          term(2, { is_active: false }),
          term(3),
        );

        await port.deleteFeaturedTerm(termId(2));

        expect(await harness.stored('featured')).toEqual(
          [term(1), term(3)].map(answered),
        );
      });

      it('changes nothing for an id no term has, and does not fail', async () => {
        // Term 1 sorts above this id, so a delete widened to `$gte` removes it.
        await harness.store('featured', term(1));

        await expect(
          port.deleteFeaturedTerm(NO_SUCH_ID),
        ).resolves.toBeUndefined();
        expect(await harness.stored('featured')).toEqual([answered(term(1))]);
      });

      it('rejects when the store is down', async () => {
        await expect(
          harness.brokenPort().deleteFeaturedTerm(termId(1)),
        ).rejects.toThrow();
      });
    });

    describe('reorderFeaturedTerms', () => {
      it('gives each listed term its position and the update time, inactive ones too, and leaves the others', async () => {
        // Terms 1, 3 and 4 are inactive, so a reorder whose filter adds
        // `is_active: { $ne: false }` fails (#6852 L1).
        const rows = [1, 2, 3, 4, 5, 6].map((n) =>
          term(n, {
            sort_order: 10 + n,
            ...([1, 3, 4].includes(n) ? { is_active: false } : {}),
          }),
        );
        await harness.store('featured', ...rows);

        const { window } = await timed(() =>
          port.reorderFeaturedTerms([termId(4), termId(2), termId(1)]),
        );

        const stored = await harness.stored('featured');
        expect(stored).toEqual([
          { ...answered(rows[0]), sort_order: 2, updatedAt: expect.any(Date) },
          { ...answered(rows[1]), sort_order: 1, updatedAt: expect.any(Date) },
          answered(rows[2]),
          { ...answered(rows[3]), sort_order: 0, updatedAt: expect.any(Date) },
          answered(rows[4]),
          answered(rows[5]),
        ]);
        for (const index of [0, 1, 3]) {
          expectWrittenWithin(stored[index].updatedAt, window);
        }
      });

      it('leaves an id listed twice at its last position', async () => {
        await harness.store('featured', term(1), term(2));

        await port.reorderFeaturedTerms([termId(1), termId(2), termId(1)]);

        expect(
          (await harness.stored('featured')).map((row) => row.sort_order),
        ).toEqual([2, 1]);
      });

      it('changes and creates nothing for an id no term has, and still places the others', async () => {
        // Term 1 sorts above this id, so a filter widened to `$gte` moves it.
        await harness.store('featured', term(1), term(2));

        await port.reorderFeaturedTerms([NO_SUCH_ID, termId(2)]);

        expect(await harness.stored('featured')).toEqual([
          answered(term(1)),
          { ...answered(term(2)), sort_order: 1, updatedAt: expect.any(Date) },
        ]);
      });

      it('writes nothing for an empty list', async () => {
        await harness.store('featured', term(1));

        await expect(port.reorderFeaturedTerms([])).resolves.toBeUndefined();
        expect(await harness.stored('featured')).toEqual([answered(term(1))]);
      });

      it('rejects when the store is down', async () => {
        await expect(
          harness.brokenPort().reorderFeaturedTerms([termId(1)]),
        ).rejects.toThrow();
      });
    });

    describe('listBlacklist', () => {
      it('answers every entry with every stored field, its id as text, newest first with none last', async () => {
        const rows = [
          entry(1, { createdAt: at('05T00:00:00.000') }),
          // A legacy entry that stored only its word.
          without(entry(2), 'reason', 'createdAt', 'updatedAt', '__v'),
          entry(3, {
            term: 'Synthetic Casino',
            createdAt: at('07T00:00:00.000'),
          }),
          entry(4, {
            term: 'synthetic casino',
            createdAt: at('06T00:00:00.000'),
          }),
          entry(5, { createdAt: null, reason: null }),
          entry(6, { createdAt: at('05T00:00:00.001'), extra: 'kept' }),
        ];
        await harness.store('blacklist', ...rows);

        const listed = await port.listBlacklist();

        for (const row of listed) {
          expectExactPortRow(row, Object.keys(row));
        }
        expect(listed.slice(0, 4)).toEqual(
          [rows[2], rows[3], rows[5], rows[0]].map(answered),
        );
        // Entries 2 (missing) and 5 (null) tie for last: no promised order.
        expect(byId(listed.slice(4))).toEqual([rows[1], rows[4]].map(answered));
        expectExactPortRow(
          listed.find((row) => row._id === entryId(2)),
          ['_id', 'term'],
        );
      });

      it('answers no entries when none is stored', async () => {
        await harness.store('featured', term(1));
        await expect(port.listBlacklist()).resolves.toEqual([]);
      });

      it('rejects when the store is down', async () => {
        await expect(harness.brokenPort().listBlacklist()).rejects.toThrow();
      });
    });

    describe('addBlacklistEntry', () => {
      it('adds a word with no reason, stamped now, and answers it as stored', async () => {
        await harness.store('blacklist', entry(1));

        const { value: added, window } = await timed(() =>
          port.addBlacklistEntry({ term: 'synthetic new' }),
        );

        expectExactPortRow(added, [
          '_id',
          'term',
          'createdAt',
          'updatedAt',
          '__v',
        ]);
        expect(added).toEqual({
          _id: expect.stringMatching(/^[0-9a-f]{24}$/),
          term: 'synthetic new',
          createdAt: added.updatedAt,
          updatedAt: expect.any(Date),
          __v: 0,
        });
        expectWrittenWithin(added.updatedAt, window);
        expect(await harness.stored('blacklist')).toEqual(
          byId([answered(entry(1)), added]),
        );
      });

      it('stores the reason when one is given', async () => {
        const added = await port.addBlacklistEntry({
          term: 'synthetic new',
          reason: 'synthetic abuse',
        });

        expect(added).toEqual(
          expect.objectContaining({
            term: 'synthetic new',
            reason: 'synthetic abuse',
          }),
        );
        expect(await harness.stored('blacklist')).toEqual([added]);
      });

      it('refuses a word already listed with exactly that text, and stores nothing', async () => {
        await harness.store(
          'blacklist',
          entry(1),
          entry(2, { term: 'synthetic spam' }),
        );

        await expect(
          port.addBlacklistEntry({ term: 'synthetic spam', reason: 'again' }),
        ).rejects.toThrow();
        expect(await harness.stored('blacklist')).toEqual(
          [entry(1), entry(2, { term: 'synthetic spam' })].map(answered),
        );
      });

      it('adds a word that differs from a listed one in case or spaces alone', async () => {
        await harness.store('blacklist', entry(1, { term: 'synthetic spam' }));

        const upper = await port.addBlacklistEntry({ term: 'Synthetic Spam' });
        const spaced = await port.addBlacklistEntry({
          term: 'synthetic spam ',
        });

        expect(await harness.stored('blacklist')).toEqual(
          byId([answered(entry(1, { term: 'synthetic spam' })), upper, spaced]),
        );
      });

      it('refuses a missing word and an empty word, and stores nothing', async () => {
        await harness.store('blacklist', entry(1));

        await expect(
          port.addBlacklistEntry({ reason: 'no word' } as never),
        ).rejects.toThrow();
        await expect(port.addBlacklistEntry({ term: '' })).rejects.toThrow();
        expect(await harness.stored('blacklist')).toEqual([answered(entry(1))]);
      });

      it('rejects when the store is down', async () => {
        await expect(
          harness.brokenPort().addBlacklistEntry({ term: 'synthetic new' }),
        ).rejects.toThrow();
      });
    });

    describe('blacklistEntry', () => {
      it('answers the entry with this id with every stored field, and not the entry stored before it', async () => {
        const legacy = without(
          entry(2),
          'reason',
          'createdAt',
          'updatedAt',
          '__v',
        );
        await harness.store('blacklist', entry(1), legacy);

        const found = await port.blacklistEntry(entryId(2));

        expect(found).toEqual(answered(legacy));
        expectExactPortRow(found, ['_id', 'term']);
      });

      it('answers null for an id no entry has', async () => {
        // Entry 1 sorts above this id, so a read widened to `$gte` finds it.
        await harness.store('blacklist', entry(1));
        await harness.store(
          'featured',
          term(1, { _id: new Types.ObjectId(NO_SUCH_ID) }),
        );

        await expect(port.blacklistEntry(NO_SUCH_ID)).resolves.toBeNull();
      });

      it('rejects when the store is down', async () => {
        await expect(
          harness.brokenPort().blacklistEntry(entryId(1)),
        ).rejects.toThrow();
      });
    });

    describe('deleteBlacklistEntry', () => {
      it('deletes the entry with this id and not the entry stored before it', async () => {
        await harness.store('blacklist', entry(1), entry(2), entry(3));

        await port.deleteBlacklistEntry(entryId(2));

        expect(await harness.stored('blacklist')).toEqual(
          [entry(1), entry(3)].map(answered),
        );
      });

      it('changes nothing for an id no entry has, and does not fail', async () => {
        // Entry 1 sorts above this id, so a delete widened to `$gte` removes it.
        await harness.store('blacklist', entry(1));

        await expect(
          port.deleteBlacklistEntry(NO_SUCH_ID),
        ).resolves.toBeUndefined();
        expect(await harness.stored('blacklist')).toEqual([answered(entry(1))]);
      });

      it('rejects when the store is down', async () => {
        await expect(
          harness.brokenPort().deleteBlacklistEntry(entryId(1)),
        ).rejects.toThrow();
      });
    });

    describe('importBlacklist', () => {
      /** The entries an import added: stored rows whose id the seeds did not have. */
      const addedBy = async (seeded: Row[]) => {
        const seen = new Set(seeded.map((row) => String(answered(row)._id)));
        return (await harness.stored('blacklist')).filter(
          (row) => !seen.has(String(row._id)),
        );
      };

      it('adds each word no entry has, with the reason, stamped now, and counts it', async () => {
        // Each imported word has a stored twin that differs in case alone, one
        // each way, so a filter that folds case or reads a pattern matches it.
        const seeded = [
          entry(1, { term: 'synthetic spam' }),
          entry(2, { term: 'Synthetic Fresh' }),
        ];
        await harness.store('blacklist', ...seeded);

        const { value: result, window } = await timed(() =>
          port.importBlacklist(
            ['synthetic fresh', 'Synthetic Spam', 'synthetic other'],
            'bulk import',
          ),
        );

        expect(result).toStrictEqual({ inserted: 3, touched: 0 });
        const added = await addedBy(seeded);
        expect(added.map((row) => row.term).sort()).toEqual([
          'Synthetic Spam',
          'synthetic fresh',
          'synthetic other',
        ]);
        for (const row of added) {
          expectExactPortRow(row, [
            '_id',
            'term',
            'reason',
            'createdAt',
            'updatedAt',
            '__v',
          ]);
          expect(row).toEqual({
            _id: expect.stringMatching(/^[0-9a-f]{24}$/),
            term: row.term,
            reason: 'bulk import',
            createdAt: row.updatedAt,
            updatedAt: expect.any(Date),
            __v: 0,
          });
          expectWrittenWithin(row.updatedAt, window);
        }
        const kept = (await harness.stored('blacklist')).filter((row) =>
          [entryId(1), entryId(2)].includes(String(row._id)),
        );
        expect(kept).toEqual(seeded.map(answered));
      });

      it('moves only the update time of a listed word, with a reason or none, keeps it, and counts it as touched', async () => {
        const seeded = [
          entry(1, { term: 'Synthetic Spam' }),
          entry(2, { term: 'synthetic spam', reason: 'synthetic abuse' }),
          entry(3, { term: 'synthetic spam ' }),
          // Stored with no reason, so a filter that adds
          // `reason: { $exists: true }` adds a twin instead (#6852 L1).
          without(entry(4, { term: 'synthetic bare' }), 'reason'),
        ];
        await harness.store('blacklist', ...seeded);

        const { value: result, window } = await timed(() =>
          port.importBlacklist(
            ['synthetic spam', 'synthetic bare'],
            'bulk import',
          ),
        );

        expect(result).toStrictEqual({ inserted: 0, touched: 2 });
        const stored = await harness.stored('blacklist');
        expect(stored).toEqual([
          answered(seeded[0]),
          { ...answered(seeded[1]), updatedAt: expect.any(Date) },
          answered(seeded[2]),
          { ...answered(seeded[3]), updatedAt: expect.any(Date) },
        ]);
        expectWrittenWithin(stored[1].updatedAt, window);
        expectWrittenWithin(stored[3].updatedAt, window);
      });

      it('adds the new words and touches the listed ones in one import, and counts each', async () => {
        const seeded = [entry(1, { term: 'synthetic spam' }), entry(2)];
        await harness.store('blacklist', ...seeded);

        const result = await port.importBlacklist(
          ['synthetic new', 'synthetic spam'],
          'bulk import',
        );

        expect(result).toStrictEqual({ inserted: 1, touched: 1 });
        expect((await addedBy(seeded)).map((row) => row.term)).toEqual([
          'synthetic new',
        ]);
        const stored = await harness.stored('blacklist');
        expect(stored.find((row) => row._id === entryId(2))).toEqual(
          answered(entry(2)),
        );
      });

      it('adds a word listed twice in one import once', async () => {
        const result = await port.importBlacklist(
          ['synthetic twice', 'synthetic twice'],
          'bulk import',
        );

        expect(result.inserted).toBe(1);
        expect(
          (await harness.stored('blacklist')).map((row) => row.term),
        ).toEqual(['synthetic twice']);
      });

      it('writes each word as given, an empty word too, and not as its trimmed twin', async () => {
        await harness.store(
          'blacklist',
          entry(1, { term: 'Synthetic Spaced' }),
        );

        const result = await port.importBlacklist(
          ['', ' Synthetic Spaced '],
          'bulk import',
        );

        expect(result).toStrictEqual({ inserted: 2, touched: 0 });
        expect(
          (await harness.stored('blacklist')).map((row) => row.term).sort(),
        ).toEqual(['', ' Synthetic Spaced ', 'Synthetic Spaced']);
        expect((await harness.stored('blacklist'))[0]).toEqual(
          answered(entry(1, { term: 'Synthetic Spaced' })),
        );
      });

      it('stores the reason it is given', async () => {
        await port.importBlacklist(['synthetic new'], 'synthetic other reason');

        expect(await harness.stored('blacklist')).toEqual([
          expect.objectContaining({
            term: 'synthetic new',
            reason: 'synthetic other reason',
          }),
        ]);
      });

      it('writes nothing for an empty list and answers zeros', async () => {
        await harness.store('blacklist', entry(1));

        await expect(
          port.importBlacklist([], 'bulk import'),
        ).resolves.toStrictEqual({
          inserted: 0,
          touched: 0,
        });
        expect(await harness.stored('blacklist')).toEqual([answered(entry(1))]);
      });

      it('rejects when the store is down', async () => {
        await expect(
          harness
            .brokenPort()
            .importBlacklist(['synthetic new'], 'bulk import'),
        ).rejects.toThrow();
      });
    });
  });
}
