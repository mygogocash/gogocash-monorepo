import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  CategoryIntegrityPort,
  CategoryMetadataChange,
  LifecycleCommandInsert,
  LifecycleCommandOwner,
} from './category-integrity.port';

/**
 * The contract every `CategoryIntegrityPort` adapter keeps (#6462 Part 8).
 * The MongoDB adapter runs it on a replica set and on the in-memory store.
 * No test names a store's error class: a database failure carries a numeric
 * code, and "not implemented" does not.
 *
 * Rule 7 rows: each filter predicate has a decoy that differs from the
 * wanted row in it alone (an id of the right kind but another value, the
 * same id as text, a status, a source, a key), each value of the normalized
 * `$in` has a row that matches only through it, and every write checks the
 * rows it must leave alone. Every write inside a run rolls back with it, a
 * unique key that refuses a write ends the run with `DuplicateKeyError`, and
 * every method inside a run, refused by a broken store, rejects the run in
 * one attempt, so a swallowed failure fails at once on MongoDB too.
 *
 * #6462 Part 10 adds the lifecycle command's reads, insert and commit, and
 * the content delete's, the retire's and the purge's writes. A lifecycle
 * command's `request_key` and a policy's `category_id` are unique keys, so a
 * decoy that shares one with the wanted row is stored alone.
 */
export interface CategoryIntegrityContractHarness {
  port(): CategoryIntegrityPort;
  transactions(): TransactionPort;
  /** Every read fails and every write is refused. */
  brokenPort(): CategoryIntegrityPort;
  reset(): Promise<void>;
  /** A new id of the kind the store keeps. */
  newId(): unknown;
  /** Whether two ids name the same row. */
  sameId(left: unknown, right: unknown): boolean;
  /** The id as text, as an offer's policy category id holds it. */
  idText(id: unknown): string;
  /** Each store keeps the rows exactly as given, outside the port. */
  storeLatches(rows: Row[]): Promise<void>;
  storeCategories(rows: Row[]): Promise<void>;
  storeAliases(rows: Row[]): Promise<void>;
  storeOffers(rows: Row[]): Promise<void>;
  storePolicies(rows: Row[]): Promise<void>;
  storeCommands(rows: Row[]): Promise<void>;
  /**
   * Every row as stored, read outside the port, in id order, without the
   * store's own bookkeeping (creation and update times, version).
   */
  categoryRows(): Promise<Row[]>;
  aliasRows(): Promise<Row[]>;
  policyRows(): Promise<Row[]>;
  commandRows(): Promise<Row[]>;
  /** A row a write answered, without the store's own bookkeeping. */
  withoutBookkeeping(row: Row): Row;
  /** Whether the store distinguishes string-typed ObjectIds from ObjectId values. */
  supportsStringVsObjectId?: boolean;
  /** Whether `offers.categories_normalized` can hold string arrays (Mongo legacy). */
  supportsArrayCategoriesNormalized?: boolean;
  /** Whether the store preserves unknown extra fields on policy rows. */
  supportsLegacyExtraFields?: boolean;
}

type Row = Record<string, unknown>;

const PG_SQLSTATE_RE = /^[0-9A-Z]{5}$/;

function storeCode(error: unknown): number | string | undefined {
  const seen = new Set<unknown>();
  let current = error;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    if ('code' in current) {
      const code = (current as { code?: unknown }).code;
      if (typeof code === 'number') return code;
      if (typeof code === 'string' && PG_SQLSTATE_RE.test(code)) return code;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

async function expectStoreFailure(run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (error) {
    expect(storeCode(error)).toBeDefined();
    return;
  }
  throw new Error('the store failure was swallowed');
}

const LATCH_KEY = 'category-integrity';

export function describeCategoryIntegrityPortContract(
  name: string,
  makeHarness: () => CategoryIntegrityContractHarness,
): void {
  describe(`CategoryIntegrityPort contract: ${name}`, () => {
    let harness: CategoryIntegrityContractHarness;
    let categoryId: unknown;
    let otherId: unknown;

    beforeEach(async () => {
      harness = makeHarness();
      await harness.reset();
      categoryId = harness.newId();
      otherId = harness.newId();
    });

    const port = () => harness.port();
    const run = <T>(fn: (tx: TransactionToken) => Promise<T>) =>
      harness.transactions().run(fn);

    function category(id: unknown, fields: Row = {}): Row {
      return {
        _id: id,
        name: 'Travel Deals',
        name_normalized: 'travel deals',
        lifecycle_status: 'active',
        revision: 3,
        ...fields,
      };
    }

    function alias(
      id: unknown,
      categoryOf: unknown,
      source: string,
      sourceKey: string,
      fields: Row = {},
    ): Row {
      return {
        _id: id,
        category_id: categoryOf,
        source,
        source_key: sourceKey,
        request_key: `contract-alias-${sourceKey}-${source}`,
        active: true,
        tombstoned: false,
        revision: 1,
        ...fields,
      };
    }

    function sameIds(answer: unknown[], expected: unknown[]): boolean {
      return (
        answer.length === expected.length &&
        expected.every((id) => answer.some((each) => harness.sameId(each, id)))
      );
    }

    /** A run that throws after `write`: nothing it wrote may stay. */
    async function rolledBack(
      write: (tx: TransactionToken) => Promise<unknown>,
    ): Promise<void> {
      await expect(
        run(async (tx) => {
          await write(tx);
          throw new Error('the run fails after the write');
        }),
      ).rejects.toThrow('the run fails after the write');
    }

    /**
     * The broken port inside a run: the run rejects with a store failure
     * after one attempt. A swallowed failure would let the run go on, and on
     * MongoDB the aborted transaction would make the store run it again.
     */
    async function expectRefusedInOneAttempt(
      read: (tx: TransactionToken) => Promise<unknown>,
    ): Promise<void> {
      let attempts = 0;
      const outcome = await run(async (tx) => {
        attempts += 1;
        if (attempts > 1) {
          throw new Error('the run ran again: the store failure was swallowed');
        }
        return read(tx);
      }).then(
        (value: unknown) => ({ answered: value }),
        (error: unknown) => ({ error }),
      );

      expect(attempts).toBe(1);
      expect(outcome).not.toHaveProperty('answered');
      expect(storeCode((outcome as { error?: unknown }).error)).toBeDefined();
    }

    /** The run ends with `DuplicateKeyError` after one attempt. */
    async function expectDuplicateEndsTheRun(
      write: (tx: TransactionToken) => Promise<unknown>,
    ): Promise<void> {
      let attempts = 0;
      const error = await run(async (tx) => {
        attempts += 1;
        return write(tx);
      }).then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(attempts).toBe(1);
      expect(error).toBeInstanceOf(DuplicateKeyError);
    }

    describe('activationLatch', () => {
      const latch = () => ({
        _id: categoryId,
        key: LATCH_KEY,
        status: 'ready',
        migration_version: 2,
        write_epoch: 7,
      });

      it('answers the latch row as stored, as a plain row', async () => {
        await harness.storeLatches([
          latch(),
          { _id: otherId, key: 'another-latch', status: 'applying' },
        ]);

        const answer = await port().activationLatch();

        expectPlainRow(answer);
        expect(answer).toEqual(latch());
      });

      it('a row under another key is no latch', async () => {
        await harness.storeLatches([
          { ...latch(), _id: otherId, key: 'another-latch' },
        ]);

        await expect(port().activationLatch()).resolves.toBeNull();
      });

      it('answers null when no row is stored', async () => {
        await expect(port().activationLatch()).resolves.toBeNull();
      });

      it('a broken store throws', async () => {
        await expectStoreFailure(() => harness.brokenPort().activationLatch());
      });
    });

    describe('categoryNames', () => {
      it("answers the category's id and both names, and nothing else", async () => {
        await harness.storeCategories([
          category(categoryId, { image: 'https://media.example/kept.png' }),
          category(otherId, { name: 'Other', name_normalized: 'other' }),
        ]);

        const answer = await port().categoryNames(categoryId);

        expectPlainRow(answer);
        expect(answer).toEqual({
          _id: categoryId,
          name: 'Travel Deals',
          name_normalized: 'travel deals',
        });
      });

      it('a legacy row with a name only answers its name', async () => {
        await harness.storeCategories([
          { _id: categoryId, name: '  Old   Name ' },
        ]);

        await expect(port().categoryNames(categoryId)).resolves.toEqual({
          _id: categoryId,
          name: '  Old   Name ',
        });
      });

      it('another category answers null', async () => {
        await harness.storeCategories([category(otherId)]);

        await expect(port().categoryNames(categoryId)).resolves.toBeNull();
      });

      it("inside a run, it reads the run's own insert", async () => {
        const answer = await run(async (tx) => {
          await port().insertCategory(
            {
              _id: categoryId,
              name: 'Fresh Finds',
              name_normalized: 'fresh finds',
              lifecycle_status: 'active',
              revision: 1,
            },
            tx,
          );
          return port().categoryNames(categoryId, tx);
        });

        expect(answer).toEqual({
          _id: categoryId,
          name: 'Fresh Finds',
          name_normalized: 'fresh finds',
        });
      });

      it('a broken store throws, and in a run rejects it in one attempt', async () => {
        await expectStoreFailure(() =>
          harness.brokenPort().categoryNames(categoryId),
        );
        await expectRefusedInOneAttempt((tx) =>
          harness.brokenPort().categoryNames(categoryId, tx),
        );
      });
    });

    describe('aliasKeys', () => {
      it("answers each source key of the category's aliases once", async () => {
        await harness.storeAliases([
          alias(harness.newId(), categoryId, 'legacy', 'travel deals'),
          alias(harness.newId(), categoryId, 'involve', 'travel deals'),
          alias(harness.newId(), categoryId, 'policy-admin', 'Trips  Abroad'),
          alias(harness.newId(), otherId, 'legacy', 'groceries'),
          ...(harness.supportsStringVsObjectId === false
            ? []
            : [
                alias(
                  harness.newId(),
                  harness.idText(categoryId),
                  'legacy',
                  'held by the id as text',
                ),
              ]),
        ]);

        const answer = await port().aliasKeys(categoryId);

        expect([...answer].sort()).toEqual(['Trips  Abroad', 'travel deals']);
      });

      it('a category with no alias answers an empty list', async () => {
        await harness.storeAliases([
          alias(harness.newId(), otherId, 'legacy', 'groceries'),
        ]);

        await expect(port().aliasKeys(categoryId)).resolves.toEqual([]);
      });

      it("inside a run, it reads the run's own alias", async () => {
        const answer = await run(async (tx) => {
          await port().reserveLegacyAlias(
            {
              category_id: categoryId,
              source_key: 'fresh finds',
              request_key: 'contract-request',
            },
            tx,
          );
          return port().aliasKeys(categoryId, tx);
        });

        expect(answer).toEqual(['fresh finds']);
      });

      it('a broken store throws, and in a run rejects it in one attempt', async () => {
        await expectStoreFailure(() =>
          harness.brokenPort().aliasKeys(categoryId),
        );
        await expectRefusedInOneAttempt((tx) =>
          harness.brokenPort().aliasKeys(categoryId, tx),
        );
      });
    });

    describe('offerIdsByPolicyCategory', () => {
      it('answers the offers whose policy category id is the text, each once', async () => {
        const [first, second] = [harness.newId(), harness.newId()];
        await harness.storeOffers([
          { _id: first, policy_category_id: harness.idText(categoryId) },
          { _id: second, policy_category_id: harness.idText(categoryId) },
          ...(harness.supportsStringVsObjectId === false
            ? []
            : [{ _id: harness.newId(), policy_category_id: categoryId }]),
          { _id: harness.newId(), policy_category_id: harness.idText(otherId) },
          { _id: harness.newId(), categories_normalized: ['travel deals'] },
        ]);

        const answer = await port().offerIdsByPolicyCategory(
          harness.idText(categoryId),
        );

        expect(sameIds(answer, [first, second])).toBe(true);
      });

      it('no such offer answers an empty list', async () => {
        await harness.storeOffers([
          { _id: harness.newId(), policy_category_id: harness.idText(otherId) },
        ]);

        await expect(
          port().offerIdsByPolicyCategory(harness.idText(categoryId)),
        ).resolves.toEqual([]);
      });

      it('a broken store throws, and in a run rejects it in one attempt', async () => {
        await expectStoreFailure(() =>
          harness
            .brokenPort()
            .offerIdsByPolicyCategory(harness.idText(categoryId)),
        );
        await expectRefusedInOneAttempt((tx) =>
          harness
            .brokenPort()
            .offerIdsByPolicyCategory(harness.idText(categoryId), tx),
        );
      });
    });

    describe('offerIdsByNormalizedCategory', () => {
      it('answers the offers holding any key, through each key alone, as a list or a value, each once', async () => {
        if (harness.supportsArrayCategoriesNormalized === false) return;
        const onlyFirst = harness.newId();
        const onlySecond = harness.newId();
        const both = harness.newId();
        const asValue = harness.newId();
        await harness.storeOffers([
          { _id: onlyFirst, categories_normalized: ['travel deals'] },
          { _id: onlySecond, categories_normalized: ['trips abroad'] },
          {
            _id: both,
            categories_normalized: ['travel deals', 'trips abroad'],
          },
          { _id: asValue, categories_normalized: 'travel deals' },
          { _id: harness.newId(), categories_normalized: ['groceries'] },
          { _id: harness.newId(), categories_normalized: ['Travel Deals'] },
          {
            _id: harness.newId(),
            policy_category_id: harness.idText(categoryId),
          },
        ]);

        const answer = await port().offerIdsByNormalizedCategory([
          'travel deals',
          'trips abroad',
        ]);

        expect(sameIds(answer, [onlyFirst, onlySecond, both, asValue])).toBe(
          true,
        );
      });

      it('no key matches no offer', async () => {
        await harness.storeOffers([
          { _id: harness.newId(), categories_normalized: ['travel deals'] },
        ]);

        await expect(port().offerIdsByNormalizedCategory([])).resolves.toEqual(
          [],
        );
      });

      it('a broken store throws, and in a run rejects it in one attempt', async () => {
        await expectStoreFailure(() =>
          harness.brokenPort().offerIdsByNormalizedCategory(['travel deals']),
        );
        await expectRefusedInOneAttempt((tx) =>
          harness
            .brokenPort()
            .offerIdsByNormalizedCategory(['travel deals'], tx),
        );
      });
    });

    describe('createLegacyCategory', () => {
      it('creates a category with the name only, active at revision 1, and answers it as a plain row', async () => {
        await harness.storeCategories([category(otherId, { name: 'Food' })]);

        const answer = await port().createLegacyCategory('Travel Deals');

        expect(answer.outcome).toBe('created');
        const created = (answer as { category: Row }).category;
        expectPlainRow(created);
        expect(created).toMatchObject({
          name: 'Travel Deals',
          lifecycle_status: 'active',
          revision: 1,
        });
        expect(created).not.toHaveProperty('name_normalized');
        const rows = await harness.categoryRows();
        expect(rows).toHaveLength(2);
        const stored = rows.find((row) => harness.sameId(row._id, created._id));
        expect(stored).toEqual({
          _id: stored?._id,
          name: 'Travel Deals',
          lifecycle_status: 'active',
          revision: 1,
        });
      });

      it('a name another category holds answers duplicate and stores nothing', async () => {
        await harness.storeCategories([category(otherId)]);
        const before = await harness.categoryRows();

        await expect(
          port().createLegacyCategory('Travel Deals'),
        ).resolves.toEqual({ outcome: 'duplicate' });

        expect(await harness.categoryRows()).toEqual(before);
      });

      it('a name that differs in case only, or a normalized name held, does not stop it', async () => {
        await harness.storeCategories([
          category(otherId, { name: 'travel deals' }),
          category(categoryId, { name: 'Food', name_normalized: 'food' }),
        ]);

        await expect(
          port().createLegacyCategory('Travel Deals'),
        ).resolves.toMatchObject({ outcome: 'created' });
        await expect(
          port().createLegacyCategory('FOOD'),
        ).resolves.toMatchObject({ outcome: 'created' });
        expect(await harness.categoryRows()).toHaveLength(4);
      });

      it('a broken store throws and never answers duplicate', async () => {
        await expectStoreFailure(() =>
          harness.brokenPort().createLegacyCategory('Travel Deals'),
        );
      });
    });

    describe('categoryByNormalizedName', () => {
      it('answers the category that holds the normalized name, as a plain row', async () => {
        await harness.storeCategories([
          category(categoryId),
          category(otherId, {
            name: 'Travel Deals ',
            name_normalized: 'travel deals ',
          }),
          { _id: harness.newId(), name: 'travel deals' },
        ]);

        const answer = await run((tx) =>
          port().categoryByNormalizedName('travel deals', tx),
        );

        expectPlainRow(answer);
        expect(answer).toEqual(category(categoryId));
      });

      it('no category with the normalized name answers null', async () => {
        await harness.storeCategories([
          category(otherId, { name_normalized: 'travel deals ' }),
          { _id: harness.newId(), name: 'travel deals' },
        ]);

        await expect(
          run((tx) => port().categoryByNormalizedName('travel deals', tx)),
        ).resolves.toBeNull();
      });

      it('a broken store rejects the run in one attempt', async () => {
        await expectRefusedInOneAttempt((tx) =>
          harness.brokenPort().categoryByNormalizedName('travel deals', tx),
        );
      });
    });

    describe('aliasByKey', () => {
      it('answers an alias of the key from any source, as a plain row', async () => {
        const held = alias(categoryId, otherId, 'involve', 'travel deals');
        await harness.storeAliases([
          held,
          alias(harness.newId(), otherId, 'legacy', 'travel deals '),
        ]);

        const answer = await run((tx) => port().aliasByKey('travel deals', tx));

        expectPlainRow(answer);
        expect(answer).toEqual(held);
      });

      it('no alias of the key answers null', async () => {
        await harness.storeAliases([
          alias(harness.newId(), otherId, 'legacy', 'another key'),
        ]);

        await expect(
          run((tx) => port().aliasByKey('travel deals', tx)),
        ).resolves.toBeNull();
      });

      it('a broken store rejects the run in one attempt', async () => {
        await expectRefusedInOneAttempt((tx) =>
          harness.brokenPort().aliasByKey('travel deals', tx),
        );
      });
    });

    describe('insertCategory', () => {
      const insert = (fields: Partial<Record<string, unknown>> = {}) => ({
        _id: categoryId,
        name: 'Fresh Finds',
        name_normalized: 'fresh finds',
        lifecycle_status: 'active' as const,
        revision: 1 as const,
        ...fields,
      });

      it('inserts the category as given and answers it as a plain row', async () => {
        await harness.storeCategories([category(otherId)]);

        const answer = await run((tx) => port().insertCategory(insert(), tx));

        expectPlainRow(answer);
        expect(answer).toMatchObject(insert());
        expect(harness.sameId(answer._id, categoryId)).toBe(true);
        expect(await harness.categoryRows()).toEqual(
          expect.arrayContaining([insert(), category(otherId)]),
        );
        expect(await harness.categoryRows()).toHaveLength(2);
      });

      it('a normalized name held ends the run with DuplicateKeyError and stores nothing', async () => {
        await harness.storeCategories([
          category(otherId, { name: 'Other', name_normalized: 'fresh finds' }),
        ]);
        const before = await harness.categoryRows();

        await expectDuplicateEndsTheRun((tx) =>
          port().insertCategory(insert(), tx),
        );

        expect(await harness.categoryRows()).toEqual(before);
      });

      it('a display name a legacy row holds ends the run with DuplicateKeyError', async () => {
        await harness.storeCategories([{ _id: otherId, name: 'Fresh Finds' }]);
        const before = await harness.categoryRows();

        await expectDuplicateEndsTheRun((tx) =>
          port().insertCategory(insert(), tx),
        );

        expect(await harness.categoryRows()).toEqual(before);
      });

      it('rolls back with its run', async () => {
        await rolledBack((tx) => port().insertCategory(insert(), tx));

        expect(await harness.categoryRows()).toEqual([]);
      });

      it('a broken store rejects the run in one attempt', async () => {
        await expectRefusedInOneAttempt((tx) =>
          harness.brokenPort().insertCategory(insert(), tx),
        );
      });
    });

    describe('reserveLegacyAlias', () => {
      const reservation = () => ({
        category_id: categoryId,
        source_key: 'fresh finds',
        request_key: 'contract-reservation',
      });
      const reserved = () => ({
        category_id: categoryId,
        source: 'legacy',
        source_key: 'fresh finds',
        request_key: 'contract-reservation',
        active: true,
        tombstoned: false,
        revision: 1,
      });
      const withoutId = (row: Row) =>
        Object.fromEntries(
          Object.entries(row).filter(([key]) => key !== '_id'),
        );

      it('stores the legacy alias when none holds its key', async () => {
        await run((tx) => port().reserveLegacyAlias(reservation(), tx));

        expect((await harness.aliasRows()).map(withoutId)).toEqual([
          reserved(),
        ]);
      });

      it('leaves the legacy alias that holds its key as it is', async () => {
        await harness.storeAliases([
          alias(otherId, otherId, 'legacy', 'fresh finds', {
            request_key: 'the first reservation',
            active: false,
            revision: 4,
          }),
        ]);
        const before = await harness.aliasRows();

        await run((tx) => port().reserveLegacyAlias(reservation(), tx));

        expect(await harness.aliasRows()).toEqual(before);
      });

      it('an alias of its key from another source does not stop it', async () => {
        const held = alias(otherId, otherId, 'policy-admin', 'fresh finds');
        await harness.storeAliases([held]);

        await run((tx) => port().reserveLegacyAlias(reservation(), tx));

        const rows = await harness.aliasRows();
        expect(rows).toHaveLength(2);
        expect(rows).toEqual(expect.arrayContaining([held]));
        expect(rows.map(withoutId)).toEqual(
          expect.arrayContaining([reserved()]),
        );
      });

      it('a legacy alias of another key does not stop it', async () => {
        const held = alias(otherId, otherId, 'legacy', 'another key');
        await harness.storeAliases([held]);

        await run((tx) => port().reserveLegacyAlias(reservation(), tx));

        const rows = await harness.aliasRows();
        expect(rows).toHaveLength(2);
        expect(rows.map(withoutId)).toEqual(
          expect.arrayContaining([reserved(), withoutId(held)]),
        );
      });

      it('rolls back with its run', async () => {
        await rolledBack((tx) => port().reserveLegacyAlias(reservation(), tx));

        expect(await harness.aliasRows()).toEqual([]);
      });

      it('a broken store rejects the run in one attempt', async () => {
        await expectRefusedInOneAttempt((tx) =>
          harness.brokenPort().reserveLegacyAlias(reservation(), tx),
        );
      });
    });

    describe('activeCategory', () => {
      it('answers the active category as stored, as a plain row', async () => {
        await harness.storeCategories([
          category(categoryId, { image: 'https://media.example/kept.png' }),
          category(otherId, { name: 'Other', name_normalized: 'other' }),
        ]);

        const answer = await run((tx) => port().activeCategory(categoryId, tx));

        expectPlainRow(answer);
        expect(answer).toEqual(
          category(categoryId, { image: 'https://media.example/kept.png' }),
        );
      });

      it.each([
        ['retired', { lifecycle_status: 'retired' }],
        ['with no lifecycle status', { lifecycle_status: undefined }],
      ])('a category %s answers null', async (_name, fields) => {
        const row = category(categoryId, fields);
        if (row.lifecycle_status === undefined) delete row.lifecycle_status;
        await harness.storeCategories([row]);

        await expect(
          run((tx) => port().activeCategory(categoryId, tx)),
        ).resolves.toBeNull();
      });

      it('another active category answers null', async () => {
        await harness.storeCategories([category(otherId)]);

        await expect(
          run((tx) => port().activeCategory(categoryId, tx)),
        ).resolves.toBeNull();
      });

      it('a broken store rejects the run in one attempt', async () => {
        await expectRefusedInOneAttempt((tx) =>
          harness.brokenPort().activeCategory(categoryId, tx),
        );
      });
    });

    describe('otherCategoryByNormalizedName', () => {
      it('answers another category that holds the normalized name', async () => {
        await harness.storeCategories([
          category(categoryId),
          category(otherId, { name: 'Trips', name_normalized: 'trips' }),
        ]);

        const answer = await run((tx) =>
          port().otherCategoryByNormalizedName(categoryId, 'trips', tx),
        );

        expectPlainRow(answer);
        expect(answer).toEqual(
          category(otherId, { name: 'Trips', name_normalized: 'trips' }),
        );
      });

      it('the category itself holding the name answers null', async () => {
        await harness.storeCategories([
          category(categoryId, { name: 'Trips', name_normalized: 'trips' }),
        ]);

        await expect(
          run((tx) =>
            port().otherCategoryByNormalizedName(categoryId, 'trips', tx),
          ),
        ).resolves.toBeNull();
      });

      it('another category with another name answers null', async () => {
        await harness.storeCategories([
          category(otherId, {
            name: 'Trips Abroad',
            name_normalized: 'trips abroad',
          }),
        ]);

        await expect(
          run((tx) =>
            port().otherCategoryByNormalizedName(categoryId, 'trips', tx),
          ),
        ).resolves.toBeNull();
      });

      it('a broken store rejects the run in one attempt', async () => {
        await expectRefusedInOneAttempt((tx) =>
          harness
            .brokenPort()
            .otherCategoryByNormalizedName(categoryId, 'trips', tx),
        );
      });
    });

    describe.each([
      [
        'tombstonedAlias',
        { tombstoned: true, active: false },
        { tombstoned: false, active: false },
      ],
      ['inactiveAlias', { active: false }, { active: true, tombstoned: true }],
    ] as const)('%s', (method, wanted, decoy) => {
      const read = (
        target: CategoryIntegrityPort,
        key: string,
        tx: TransactionToken,
      ) =>
        method === 'tombstonedAlias'
          ? target.tombstonedAlias(key, tx)
          : target.inactiveAlias(key, tx);

      it('answers such an alias of the key, from any category', async () => {
        const held = alias(categoryId, otherId, 'legacy', 'old deals', wanted);
        await harness.storeAliases([
          held,
          alias(harness.newId(), otherId, 'involve', 'old deals', decoy),
          alias(harness.newId(), otherId, 'policy-admin', 'other key', wanted),
        ]);

        const answer = await run((tx) => read(port(), 'old deals', tx));

        expectPlainRow(answer);
        expect(answer).toEqual(held);
      });

      it('an alias of the key that is not so, or one so of another key, answers null', async () => {
        await harness.storeAliases([
          alias(harness.newId(), otherId, 'involve', 'old deals', decoy),
          alias(harness.newId(), otherId, 'policy-admin', 'other key', wanted),
        ]);

        await expect(
          run((tx) => read(port(), 'old deals', tx)),
        ).resolves.toBeNull();
      });

      it('a broken store rejects the run in one attempt', async () => {
        await expectRefusedInOneAttempt((tx) =>
          read(harness.brokenPort(), 'old deals', tx),
        );
      });
    });

    describe('aliasOfAnotherCategory', () => {
      it('answers an alias of the key that another category holds', async () => {
        const held = alias(categoryId, otherId, 'involve', 'snacks');
        await harness.storeAliases([
          held,
          alias(harness.newId(), categoryId, 'legacy', 'snacks '),
        ]);

        const answer = await run((tx) =>
          port().aliasOfAnotherCategory('snacks', categoryId, tx),
        );

        expectPlainRow(answer);
        expect(answer).toEqual(held);
      });

      it("the category's own alias of the key, or another category's of another key, answers null", async () => {
        await harness.storeAliases([
          alias(harness.newId(), categoryId, 'involve', 'snacks'),
          alias(harness.newId(), otherId, 'legacy', 'other key'),
        ]);

        await expect(
          run((tx) => port().aliasOfAnotherCategory('snacks', categoryId, tx)),
        ).resolves.toBeNull();
      });

      it('a broken store rejects the run in one attempt', async () => {
        await expectRefusedInOneAttempt((tx) =>
          harness.brokenPort().aliasOfAnotherCategory('snacks', categoryId, tx),
        );
      });
    });

    describe('updateCategoryMetadata', () => {
      const media = (name: string) => ({
        provider: 'legacy-unverified',
        url: `https://media.example/${name}`,
      });
      const stored = () =>
        category(categoryId, {
          image: 'https://media.example/old-icon.png',
          image_asset: media('old-icon.png'),
          banner: 'https://media.example/old-banner.png',
          banner_asset: media('old-banner.png'),
        });
      const change = (): CategoryMetadataChange => ({
        set: {
          name: 'Trips',
          name_normalized: 'trips',
          image: 'https://media.example/new-icon.png',
        },
        unset: { image_asset: 1 },
      });
      const changed = () => {
        const row = {
          ...stored(),
          name: 'Trips',
          name_normalized: 'trips',
          image: 'https://media.example/new-icon.png',
          revision: 4,
        } as Row;
        delete row.image_asset;
        return row;
      };

      it('sets, clears and bumps the revision, answering the category after', async () => {
        const other = category(otherId, {
          name: 'Other',
          name_normalized: 'other',
        });
        await harness.storeCategories([stored(), other]);

        const answer = await run((tx) =>
          port().updateCategoryMetadata(categoryId, 3, change(), tx),
        );

        expectPlainRow(answer);
        expect(harness.withoutBookkeeping(answer as Row)).toEqual(changed());
        expect(await harness.categoryRows()).toEqual(
          expect.arrayContaining([changed(), other]),
        );
      });

      it('an empty change bumps the revision only', async () => {
        await harness.storeCategories([stored()]);

        const answer = await run((tx) =>
          port().updateCategoryMetadata(
            categoryId,
            3,
            { set: {}, unset: {} },
            tx,
          ),
        );

        expect(harness.withoutBookkeeping(answer as Row)).toEqual({
          ...stored(),
          revision: 4,
        });
      });

      it.each([
        ['another category', () => category(otherId, { revision: 3 })],
        [
          'the category retired',
          () => ({ ...stored(), lifecycle_status: 'retired' }),
        ],
        [
          'the category at another revision',
          () => ({ ...stored(), revision: 5 }),
        ],
      ])('%s matches nothing and changes nothing', async (caseName, row) => {
        if (
          caseName === 'the id as text' &&
          harness.supportsStringVsObjectId === false
        ) {
          return;
        }
        await harness.storeCategories([row()]);
        const before = await harness.categoryRows();

        await expect(
          run((tx) =>
            port().updateCategoryMetadata(categoryId, 3, change(), tx),
          ),
        ).resolves.toBeNull();

        expect(await harness.categoryRows()).toEqual(before);
      });

      it('a normalized name another category holds ends the run with DuplicateKeyError and changes nothing', async () => {
        await harness.storeCategories([
          stored(),
          category(otherId, { name: 'Other', name_normalized: 'trips' }),
        ]);
        const before = await harness.categoryRows();

        await expectDuplicateEndsTheRun((tx) =>
          port().updateCategoryMetadata(categoryId, 3, change(), tx),
        );

        expect(await harness.categoryRows()).toEqual(before);
      });

      it('a display name a legacy row holds ends the run with DuplicateKeyError', async () => {
        await harness.storeCategories([
          stored(),
          { _id: otherId, name: 'Trips' },
        ]);
        const before = await harness.categoryRows();

        await expectDuplicateEndsTheRun((tx) =>
          port().updateCategoryMetadata(categoryId, 3, change(), tx),
        );

        expect(await harness.categoryRows()).toEqual(before);
      });

      it('rolls back with its run', async () => {
        await harness.storeCategories([stored()]);
        const before = await harness.categoryRows();

        await rolledBack((tx) =>
          port().updateCategoryMetadata(categoryId, 3, change(), tx),
        );

        expect(await harness.categoryRows()).toEqual(before);
      });

      it('a broken store rejects the run in one attempt', async () => {
        await expectRefusedInOneAttempt((tx) =>
          harness
            .brokenPort()
            .updateCategoryMetadata(categoryId, 3, change(), tx),
        );
      });
    });

    // #6462 Part 9: the assignment, content and Involve methods.

    describe('activeCategory outside a run', () => {
      it('answers the active category as stored, as a plain row', async () => {
        await harness.storeCategories([
          category(categoryId),
          category(otherId, { name: 'Other', name_normalized: 'other' }),
        ]);

        const answer = await port().activeCategory(categoryId);

        expectPlainRow(answer);
        expect(answer).toEqual(category(categoryId));
      });

      it('a category retired, or another active category, answers null', async () => {
        await harness.storeCategories([
          category(categoryId, { lifecycle_status: 'retired' }),
        ]);
        await expect(port().activeCategory(categoryId)).resolves.toBeNull();
        await expect(port().activeCategory(otherId)).resolves.toBeNull();
      });

      it('a broken store throws', async () => {
        await expectStoreFailure(() =>
          harness.brokenPort().activeCategory(categoryId),
        );
      });
    });

    describe.each([
      [
        'touchActiveCategory',
        (target: CategoryIntegrityPort, tx: TransactionToken) =>
          target.touchActiveCategory(categoryId, tx),
      ],
      [
        'touchActiveCategoryByName',
        (target: CategoryIntegrityPort, tx: TransactionToken) =>
          target.touchActiveCategoryByName('travel deals', tx),
      ],
    ] as const)('%s', (method, touch) => {
      const byName = method === 'touchActiveCategoryByName';

      it('bumps the revision of the active category and answers it after, as a plain row', async () => {
        const other = category(otherId, {
          name: 'Other',
          name_normalized: 'other',
        });
        await harness.storeCategories([category(categoryId), other]);

        const answer = await run((tx) => touch(port(), tx));

        expectPlainRow(answer);
        expect(harness.withoutBookkeeping(answer as Row)).toEqual(
          category(categoryId, { revision: 4 }),
        );
        expect(await harness.categoryRows()).toEqual(
          expect.arrayContaining([
            category(categoryId, { revision: 4 }),
            other,
          ]),
        );
      });

      it.each([
        [
          'retired',
          () => category(categoryId, { lifecycle_status: 'retired' }),
        ],
        ['at revision 0', () => category(categoryId, { revision: 0 })],
        [
          'with no revision',
          () => {
            const row = category(categoryId);
            delete row.revision;
            return row;
          },
        ],
        [
          'with its revision stored as text',
          () => category(categoryId, { revision: '3' }),
        ],
      ])(
        'the category %s matches nothing and changes nothing',
        async (_name, row) => {
          await harness.storeCategories([row()]);
          const before = await harness.categoryRows();

          await expect(run((tx) => touch(port(), tx))).resolves.toBeNull();

          expect(await harness.categoryRows()).toEqual(before);
        },
      );

      it(
        byName
          ? 'another category with another name, or a legacy row with the display name only, matches nothing'
          : 'another active category matches nothing',
        async () => {
          await harness.storeCategories(
            byName
              ? [
                  category(categoryId, {
                    name: 'Travel Deals Abroad',
                    name_normalized: 'travel deals abroad',
                  }),
                  { _id: otherId, name: 'travel deals', revision: 3 },
                ]
              : [category(otherId)],
          );
          const before = await harness.categoryRows();

          await expect(run((tx) => touch(port(), tx))).resolves.toBeNull();

          expect(await harness.categoryRows()).toEqual(before);
        },
      );

      it('rolls back with its run', async () => {
        await harness.storeCategories([category(categoryId)]);
        const before = await harness.categoryRows();

        await rolledBack((tx) => touch(port(), tx));

        expect(await harness.categoryRows()).toEqual(before);
      });

      it('a broken store rejects the run in one attempt', async () => {
        await expectRefusedInOneAttempt((tx) =>
          touch(harness.brokenPort(), tx),
        );
      });
    });

    describe('retainedAlias', () => {
      it('answers an active alias of the key that is not tombstoned, from any source, as a plain row', async () => {
        const held = alias(categoryId, otherId, 'policy-admin', 'old travel');
        await harness.storeAliases([
          held,
          alias(harness.newId(), otherId, 'legacy', 'other key'),
        ]);

        const answer = await run((tx) =>
          port().retainedAlias('old travel', tx),
        );

        expectPlainRow(answer);
        expect(answer).toEqual(held);
      });

      it.each([
        ['inactive', { active: false }],
        ['tombstoned', { tombstoned: true }],
      ])(
        'an alias of the key that is %s answers null',
        async (_name, fields) => {
          await harness.storeAliases([
            alias(categoryId, otherId, 'policy-admin', 'old travel', fields),
          ]);

          await expect(
            run((tx) => port().retainedAlias('old travel', tx)),
          ).resolves.toBeNull();
        },
      );

      it('an active alias of another key answers null', async () => {
        await harness.storeAliases([
          alias(categoryId, otherId, 'policy-admin', 'old travels'),
        ]);

        await expect(
          run((tx) => port().retainedAlias('old travel', tx)),
        ).resolves.toBeNull();
      });

      it('a broken store rejects the run in one attempt', async () => {
        await expectRefusedInOneAttempt((tx) =>
          harness.brokenPort().retainedAlias('old travel', tx),
        );
      });
    });

    describe('bumpCategoryRevision', () => {
      it('bumps the revision of the active category at the expected revision and answers it after', async () => {
        const other = category(otherId, {
          name: 'Other',
          name_normalized: 'other',
        });
        await harness.storeCategories([category(categoryId), other]);

        const answer = await run((tx) =>
          port().bumpCategoryRevision(categoryId, 3, tx),
        );

        expectPlainRow(answer);
        expect(harness.withoutBookkeeping(answer as Row)).toEqual(
          category(categoryId, { revision: 4 }),
        );
        expect(await harness.categoryRows()).toEqual(
          expect.arrayContaining([
            category(categoryId, { revision: 4 }),
            other,
          ]),
        );
      });

      it.each([
        ['another category', () => category(otherId)],
        [
          'the category retired',
          () => category(categoryId, { lifecycle_status: 'retired' }),
        ],
        [
          'the category at another revision',
          () => category(categoryId, { revision: 4 }),
        ],
        [
          'the revision stored as text',
          () => category(categoryId, { revision: '3' }),
        ],
      ])('%s matches nothing and changes nothing', async (caseName, row) => {
        if (
          caseName === 'the id as text' &&
          harness.supportsStringVsObjectId === false
        ) {
          return;
        }
        await harness.storeCategories([row()]);
        const before = await harness.categoryRows();

        await expect(
          run((tx) => port().bumpCategoryRevision(categoryId, 3, tx)),
        ).resolves.toBeNull();

        expect(await harness.categoryRows()).toEqual(before);
      });

      it('rolls back with its run', async () => {
        await harness.storeCategories([category(categoryId)]);
        const before = await harness.categoryRows();

        await rolledBack((tx) =>
          port().bumpCategoryRevision(categoryId, 3, tx),
        );

        expect(await harness.categoryRows()).toEqual(before);
      });

      it('a broken store rejects the run in one attempt', async () => {
        await expectRefusedInOneAttempt((tx) =>
          harness.brokenPort().bumpCategoryRevision(categoryId, 3, tx),
        );
      });
    });

    describe('retireCategoryAliases', () => {
      const retiredAt = new Date('2026-11-20T05:00:00.000Z');

      it("marks every alias of the category inactive and tombstoned at the time, bumping each revision, and leaves others' alone", async () => {
        const own = [
          alias(harness.newId(), categoryId, 'legacy', 'travel deals'),
          alias(harness.newId(), categoryId, 'involve', 'trips', {
            active: false,
            revision: 4,
          }),
        ];
        const others = [
          alias(harness.newId(), otherId, 'legacy', 'other key'),
          ...(harness.supportsStringVsObjectId === false
            ? []
            : [
                alias(
                  harness.newId(),
                  harness.idText(categoryId),
                  'policy-admin',
                  'held by the id as text',
                ),
              ]),
        ];
        await harness.storeAliases([...own, ...others]);

        await run((tx) =>
          port().retireCategoryAliases(categoryId, retiredAt, tx),
        );

        const rows = await harness.aliasRows();
        expect(rows).toHaveLength(2 + others.length);
        expect(rows).toEqual(
          expect.arrayContaining([
            ...others,
            {
              ...own[0],
              active: false,
              tombstoned: true,
              retired_at: retiredAt,
              revision: 2,
            },
            {
              ...own[1],
              active: false,
              tombstoned: true,
              retired_at: retiredAt,
              revision: 5,
            },
          ]),
        );
      });

      it('a category with no alias changes nothing', async () => {
        await harness.storeAliases([
          alias(harness.newId(), otherId, 'legacy', 'other key'),
        ]);
        const before = await harness.aliasRows();

        await run((tx) =>
          port().retireCategoryAliases(categoryId, retiredAt, tx),
        );

        expect(await harness.aliasRows()).toEqual(before);
      });

      it('rolls back with its run', async () => {
        await harness.storeAliases([
          alias(harness.newId(), categoryId, 'legacy', 'travel deals'),
        ]);
        const before = await harness.aliasRows();

        await rolledBack((tx) =>
          port().retireCategoryAliases(categoryId, retiredAt, tx),
        );

        expect(await harness.aliasRows()).toEqual(before);
      });

      it('a broken store rejects the run in one attempt', async () => {
        await expectRefusedInOneAttempt((tx) =>
          harness.brokenPort().retireCategoryAliases(categoryId, retiredAt, tx),
        );
      });
    });

    describe.each([
      [
        'reserveInvolveAlias',
        (target: CategoryIntegrityPort, tx: TransactionToken) =>
          target.reserveInvolveAlias(
            {
              category_id: categoryId,
              source_key: 'new arrivals',
              request_key: 'involve:new arrivals',
            },
            tx,
          ),
        () => ({
          category_id: categoryId,
          source: 'involve',
          source_key: 'new arrivals',
          request_key: 'involve:new arrivals',
          active: true,
          tombstoned: false,
          revision: 1,
        }),
      ],
      [
        'reserveInvolveTombstone',
        (target: CategoryIntegrityPort, tx: TransactionToken) =>
          target.reserveInvolveTombstone(
            {
              category_id: categoryId,
              source_key: 'new arrivals',
              request_key: 'involve-tombstone:new arrivals',
              retired_at: new Date('2026-11-20T05:00:00.000Z'),
            },
            tx,
          ),
        () => ({
          category_id: categoryId,
          source: 'involve',
          source_key: 'new arrivals',
          request_key: 'involve-tombstone:new arrivals',
          active: false,
          tombstoned: true,
          revision: 1,
          retired_at: new Date('2026-11-20T05:00:00.000Z'),
        }),
      ],
    ] as const)('%s', (_method, reserve, reserved) => {
      const withoutId = (row: Row) =>
        Object.fromEntries(
          Object.entries(row).filter(([key]) => key !== '_id'),
        );

      it('stores the row when no involve alias holds its key', async () => {
        await run((tx) => reserve(port(), tx));

        expect((await harness.aliasRows()).map(withoutId)).toEqual([
          reserved(),
        ]);
      });

      it('leaves the involve alias that holds its key as it is', async () => {
        await harness.storeAliases([
          alias(otherId, otherId, 'involve', 'new arrivals', {
            request_key: 'the first reservation',
            revision: 4,
          }),
        ]);
        const before = await harness.aliasRows();

        await run((tx) => reserve(port(), tx));

        expect(await harness.aliasRows()).toEqual(before);
      });

      it('an alias of its key from another source does not stop it', async () => {
        const held = alias(otherId, otherId, 'legacy', 'new arrivals');
        await harness.storeAliases([held]);

        await run((tx) => reserve(port(), tx));

        const rows = await harness.aliasRows();
        expect(rows).toHaveLength(2);
        expect(rows).toEqual(expect.arrayContaining([held]));
        expect(rows.map(withoutId)).toEqual(
          expect.arrayContaining([reserved()]),
        );
      });

      it('an involve alias of another key does not stop it', async () => {
        const held = alias(otherId, otherId, 'involve', 'another key');
        await harness.storeAliases([held]);

        await run((tx) => reserve(port(), tx));

        const rows = await harness.aliasRows();
        expect(rows).toHaveLength(2);
        expect(rows.map(withoutId)).toEqual(
          expect.arrayContaining([reserved(), withoutId(held)]),
        );
      });

      it('rolls back with its run', async () => {
        await rolledBack((tx) => reserve(port(), tx));

        expect(await harness.aliasRows()).toEqual([]);
      });

      it('a broken store rejects the run in one attempt', async () => {
        await expectRefusedInOneAttempt((tx) =>
          reserve(harness.brokenPort(), tx),
        );
      });
    });
    // ---- #6462 Part 10: the lifecycle command and the lifecycle writes ----

    const HASH = 'b'.repeat(64);

    function command(id: unknown, requestKey: string, fields: Row = {}): Row {
      return {
        _id: id,
        request_key: requestKey,
        payload_hash: HASH,
        category_id: categoryId,
        operation: 'retire',
        status: 'processing',
        attempt_token: 'contract-attempt',
        attempts: 1,
        ...fields,
      };
    }

    function policyOf(id: unknown, categoryOf: unknown): Row {
      return harness.supportsLegacyExtraFields === false
        ? { _id: id, category_id: categoryOf, terms: { primary_locale: 'th' } }
        : { _id: id, category_id: categoryOf, locale: 'th' };
    }

    /** The row without one field, so the store keeps no key for it. */
    const withoutField = (row: Row, field: string) =>
      Object.fromEntries(Object.entries(row).filter(([key]) => key !== field));
    const withoutId = (row: Row) => withoutField(row, '_id');

    describe('lifecycleCommand', () => {
      const response = {
        request_key: 'contract-key',
        operation: 'retire',
        category: {
          _id: 'the category',
          retired_at: new Date('2026-11-21T05:00:00.000Z'),
        },
      };

      it('answers the command that holds the key as stored, as a plain row, outside a run and inside one', async () => {
        const stored = command(harness.newId(), 'contract-key', {
          status: 'committed',
          response,
        });
        await harness.storeCommands([
          stored,
          command(harness.newId(), 'another-key'),
        ]);

        const outside = await port().lifecycleCommand('contract-key');
        const inside = await run((tx) =>
          port().lifecycleCommand('contract-key', tx),
        );

        for (const answer of [outside, inside]) {
          expectPlainRow(answer);
          expect(harness.withoutBookkeeping(answer as Row)).toEqual(stored);
        }
      });

      it('a command under another key answers null', async () => {
        await harness.storeCommands([command(harness.newId(), 'another-key')]);

        await expect(
          port().lifecycleCommand('contract-key'),
        ).resolves.toBeNull();
        await expect(
          run((tx) => port().lifecycleCommand('contract-key', tx)),
        ).resolves.toBeNull();
      });

      it("inside a run, it reads the run's own insert", async () => {
        const insert: LifecycleCommandInsert = {
          request_key: 'contract-key',
          payload_hash: HASH,
          category_id: categoryId,
          operation: 'purge',
          status: 'processing',
          attempt_token: 'contract-attempt',
          attempts: 1,
        };

        const answer = await run(async (tx) => {
          await port().insertLifecycleCommand(insert, tx);
          return port().lifecycleCommand('contract-key', tx);
        });

        expect(withoutId(harness.withoutBookkeeping(answer as Row))).toEqual(
          insert,
        );
      });

      it('a broken store throws, and in a run rejects it in one attempt', async () => {
        await expectStoreFailure(() =>
          harness.brokenPort().lifecycleCommand('contract-key'),
        );
        await expectRefusedInOneAttempt((tx) =>
          harness.brokenPort().lifecycleCommand('contract-key', tx),
        );
      });
    });

    describe('categoryAtRevision', () => {
      it.each([
        ['active', 3],
        ['retired', 4],
      ] as const)(
        'answers the %s category at the expected revision, as a plain row',
        async (status, revision) => {
          const stored = category(categoryId, {
            lifecycle_status: status,
            revision,
          });
          await harness.storeCategories([stored]);

          const answer = await run((tx) =>
            port().categoryAtRevision(categoryId, status, revision, tx),
          );

          expectPlainRow(answer);
          expect(harness.withoutBookkeeping(answer as Row)).toEqual(stored);
        },
      );

      it.each([
        ['another category', () => category(otherId)],
        ['the id as text', () => category(harness.idText(categoryId))],
        [
          'the category retired',
          () => category(categoryId, { lifecycle_status: 'retired' }),
        ],
        [
          'the category at another revision',
          () => category(categoryId, { revision: 4 }),
        ],
        [
          'the revision stored as text',
          () => category(categoryId, { revision: '3' }),
        ],
      ])('%s answers null', async (caseName, row) => {
        if (
          caseName === 'the id as text' &&
          harness.supportsStringVsObjectId === false
        ) {
          return;
        }
        await harness.storeCategories([row()]);

        await expect(
          run((tx) => port().categoryAtRevision(categoryId, 'active', 3, tx)),
        ).resolves.toBeNull();
      });

      it("inside a run, it reads the run's own write", async () => {
        await harness.storeCategories([category(categoryId)]);

        const answer = await run(async (tx) => {
          await port().bumpCategoryRevision(categoryId, 3, tx);
          return port().categoryAtRevision(categoryId, 'active', 4, tx);
        });

        expect(harness.withoutBookkeeping(answer as Row)).toEqual(
          category(categoryId, { revision: 4 }),
        );
      });

      it('a broken store rejects the run in one attempt', async () => {
        await expectRefusedInOneAttempt((tx) =>
          harness.brokenPort().categoryAtRevision(categoryId, 'active', 3, tx),
        );
      });
    });

    describe('categoryById', () => {
      it.each(['active', 'retired'])(
        'answers the category in any state (%s), as a plain row',
        async (status) => {
          const stored = category(categoryId, { lifecycle_status: status });
          await harness.storeCategories([stored]);

          const answer = await run((tx) => port().categoryById(categoryId, tx));

          expectPlainRow(answer);
          expect(harness.withoutBookkeeping(answer as Row)).toEqual(stored);
        },
      );

      it.each([
        ['another category', () => category(otherId)],
        ['the id as text', () => category(harness.idText(categoryId))],
      ])('%s answers null', async (caseName, row) => {
        if (
          caseName === 'the id as text' &&
          harness.supportsStringVsObjectId === false
        ) {
          return;
        }
        await harness.storeCategories([row()]);

        await expect(
          run((tx) => port().categoryById(categoryId, tx)),
        ).resolves.toBeNull();
      });

      it("inside a run, it reads the run's own write", async () => {
        await harness.storeCategories([category(categoryId)]);

        const answer = await run(async (tx) => {
          await port().bumpCategoryRevision(categoryId, 3, tx);
          return port().categoryById(categoryId, tx);
        });

        expect(harness.withoutBookkeeping(answer as Row)).toEqual(
          category(categoryId, { revision: 4 }),
        );
      });

      it('a broken store rejects the run in one attempt', async () => {
        await expectRefusedInOneAttempt((tx) =>
          harness.brokenPort().categoryById(categoryId, tx),
        );
      });
    });

    describe('insertLifecycleCommand', () => {
      const insert = (): LifecycleCommandInsert => ({
        request_key: 'contract-key',
        payload_hash: HASH,
        category_id: categoryId,
        operation: 'delete-content',
        status: 'processing',
        attempt_token: 'contract-attempt',
        attempts: 1,
      });

      it('stores the command as given', async () => {
        await run((tx) => port().insertLifecycleCommand(insert(), tx));

        expect((await harness.commandRows()).map(withoutId)).toEqual([
          insert(),
        ]);
      });

      it('another key does not stop it', async () => {
        const held = command(otherId, 'another-key');
        await harness.storeCommands([held]);

        await run((tx) => port().insertLifecycleCommand(insert(), tx));

        const rows = await harness.commandRows();
        expect(rows).toHaveLength(2);
        expect(rows.map(withoutId)).toEqual(
          expect.arrayContaining([insert(), withoutId(held)]),
        );
      });

      it('a key another command holds ends the run with DuplicateKeyError and stores nothing', async () => {
        await harness.storeCommands([
          command(otherId, 'contract-key', { operation: 'purge' }),
        ]);
        const before = await harness.commandRows();

        await expectDuplicateEndsTheRun((tx) =>
          port().insertLifecycleCommand(insert(), tx),
        );

        expect(await harness.commandRows()).toEqual(before);
      });

      it('rolls back with its run', async () => {
        await rolledBack((tx) => port().insertLifecycleCommand(insert(), tx));

        expect(await harness.commandRows()).toEqual([]);
      });

      it('a broken store rejects the run in one attempt', async () => {
        await expectRefusedInOneAttempt((tx) =>
          harness.brokenPort().insertLifecycleCommand(insert(), tx),
        );
      });
    });

    describe('commitLifecycleCommand', () => {
      const owner = (): LifecycleCommandOwner => ({
        request_key: 'contract-key',
        payload_hash: HASH,
        operation: 'retire',
        attempt_token: 'contract-attempt',
      });
      const response = {
        request_key: 'contract-key',
        operation: 'retire',
        category: { retired_at: new Date('2026-11-21T05:00:00.000Z') },
      };

      it('commits the processing command the attempt owns with its response, and answers it after', async () => {
        const id = harness.newId();
        const other = command(otherId, 'another-key');
        await harness.storeCommands([command(id, 'contract-key'), other]);

        const answer = await run((tx) =>
          port().commitLifecycleCommand(owner(), response, tx),
        );

        const committed = command(id, 'contract-key', {
          status: 'committed',
          response,
        });
        expectPlainRow(answer);
        expect(harness.withoutBookkeeping(answer as Row)).toEqual(committed);
        expect(await harness.commandRows()).toEqual(
          expect.arrayContaining([committed, other]),
        );
        expect(await harness.commandRows()).toHaveLength(2);
      });

      it.each([
        ['another key', { request_key: 'another-key' }],
        ['another payload hash', { payload_hash: 'c'.repeat(64) }],
        ['another operation', { operation: 'purge' }],
        ['a command committed already', { status: 'committed' }],
        ['another attempt token', { attempt_token: 'another-attempt' }],
      ])(
        '%s matches nothing and changes nothing',
        async (_name, fields: Row) => {
          await harness.storeCommands([
            command(harness.newId(), 'contract-key', fields),
          ]);
          const before = await harness.commandRows();

          await expect(
            run((tx) => port().commitLifecycleCommand(owner(), response, tx)),
          ).resolves.toBeNull();

          expect(await harness.commandRows()).toEqual(before);
        },
      );

      it('rolls back with its run', async () => {
        await harness.storeCommands([command(harness.newId(), 'contract-key')]);
        const before = await harness.commandRows();

        await rolledBack((tx) =>
          port().commitLifecycleCommand(owner(), response, tx),
        );

        expect(await harness.commandRows()).toEqual(before);
      });

      it('a broken store rejects the run in one attempt', async () => {
        await expectRefusedInOneAttempt((tx) =>
          harness.brokenPort().commitLifecycleCommand(owner(), response, tx),
        );
      });
    });

    const banner = {
      provider: 'r2',
      ownership: 'command-owned',
      url: 'https://media.example/contract-banner.png',
      object_key: 'categories/contract/banner.png',
    };
    const image = {
      provider: 'r2',
      ownership: 'command-owned',
      url: 'https://media.example/contract-icon.png',
      object_key: 'categories/contract/icon.png',
    };
    const withContent = (id: unknown, fields: Row = {}) =>
      category(id, {
        icon_key: 'travel',
        image: image.url,
        image_asset: image,
        banner: banner.url,
        banner_asset: banner,
        ...fields,
      });

    describe('clearCategoryContent', () => {
      it('clears the banner and its asset, keeps the image and the icon, bumps the revision and answers the category after', async () => {
        await harness.storeCategories([withContent(categoryId)]);

        const answer = await run((tx) =>
          port().clearCategoryContent(categoryId, 3, tx),
        );

        const cleared = category(categoryId, {
          icon_key: 'travel',
          image: image.url,
          image_asset: image,
          revision: 4,
        });
        expectPlainRow(answer);
        expect(harness.withoutBookkeeping(answer as Row)).toEqual(cleared);
        expect(await harness.categoryRows()).toEqual([cleared]);
      });

      it('a category with no banner still has its revision bumped', async () => {
        await harness.storeCategories([category(categoryId)]);

        await run((tx) => port().clearCategoryContent(categoryId, 3, tx));

        expect(await harness.categoryRows()).toEqual([
          category(categoryId, { revision: 4 }),
        ]);
      });

      it.each([
        ['another category', () => withContent(otherId)],
        ['the id as text', () => withContent(harness.idText(categoryId))],
        [
          'the category retired',
          () => withContent(categoryId, { lifecycle_status: 'retired' }),
        ],
        [
          'the category at another revision',
          () => withContent(categoryId, { revision: 4 }),
        ],
        [
          'the revision stored as text',
          () => withContent(categoryId, { revision: '3' }),
        ],
      ])('%s matches nothing and changes nothing', async (caseName, row) => {
        if (
          caseName === 'the id as text' &&
          harness.supportsStringVsObjectId === false
        ) {
          return;
        }
        await harness.storeCategories([row()]);
        const before = await harness.categoryRows();

        await expect(
          run((tx) => port().clearCategoryContent(categoryId, 3, tx)),
        ).resolves.toBeNull();

        expect(await harness.categoryRows()).toEqual(before);
      });

      it('rolls back with its run', async () => {
        await harness.storeCategories([withContent(categoryId)]);
        const before = await harness.categoryRows();

        await rolledBack((tx) =>
          port().clearCategoryContent(categoryId, 3, tx),
        );

        expect(await harness.categoryRows()).toEqual(before);
      });

      it('a broken store rejects the run in one attempt', async () => {
        await expectRefusedInOneAttempt((tx) =>
          harness.brokenPort().clearCategoryContent(categoryId, 3, tx),
        );
      });
    });

    describe.each([
      [
        'deleteCategoryPolicy',
        (target: CategoryIntegrityPort, tx: TransactionToken) =>
          target.deleteCategoryPolicy(categoryId, tx),
        1 as number | undefined,
        0 as number | undefined,
      ],
      [
        'deleteCategoryPolicies',
        (target: CategoryIntegrityPort, tx: TransactionToken) =>
          target.deleteCategoryPolicies(categoryId, tx),
        undefined,
        undefined,
      ],
    ] as const)('%s', (_method, remove, deletedAnswer, noneAnswer) => {
      const others = () => [
        policyOf(harness.newId(), otherId),
        ...(harness.supportsStringVsObjectId === false
          ? []
          : [policyOf(harness.newId(), harness.idText(categoryId))]),
      ];

      it("deletes the category's policy, leaving another category's and one that holds the id as text", async () => {
        const kept = others();
        await harness.storePolicies([
          policyOf(harness.newId(), categoryId),
          ...kept,
        ]);

        await expect(run<unknown>((tx) => remove(port(), tx))).resolves.toBe(
          deletedAnswer,
        );

        const rows = await harness.policyRows();
        expect(rows).toHaveLength(kept.length);
        expect(rows).toEqual(expect.arrayContaining(kept));
      });

      it('a category with no policy deletes nothing', async () => {
        await harness.storePolicies(others());
        const before = await harness.policyRows();

        await expect(run<unknown>((tx) => remove(port(), tx))).resolves.toBe(
          noneAnswer,
        );

        expect(await harness.policyRows()).toEqual(before);
      });

      it('rolls back with its run', async () => {
        await harness.storePolicies([policyOf(harness.newId(), categoryId)]);
        const before = await harness.policyRows();

        await rolledBack((tx) => remove(port(), tx));

        expect(await harness.policyRows()).toEqual(before);
      });

      it('a broken store rejects the run in one attempt', async () => {
        await expectRefusedInOneAttempt((tx) =>
          remove(harness.brokenPort(), tx),
        );
      });
    });

    describe('retireCategory', () => {
      const retirement = {
        retired_at: new Date('2026-11-21T05:00:00.000Z'),
        purge_after: new Date('2026-12-21T05:00:00.000Z'),
      };

      it('retires the active category at the expected revision, stamping both times, and answers it after', async () => {
        const other = category(otherId, {
          name: 'Other',
          name_normalized: 'other',
        });
        await harness.storeCategories([withContent(categoryId), other]);

        const answer = await run((tx) =>
          port().retireCategory(categoryId, 3, retirement, tx),
        );

        const retired = withContent(categoryId, {
          lifecycle_status: 'retired',
          revision: 4,
          ...retirement,
        });
        expectPlainRow(answer);
        expect(harness.withoutBookkeeping(answer as Row)).toEqual(retired);
        expect(await harness.categoryRows()).toEqual(
          expect.arrayContaining([retired, other]),
        );
      });

      it.each([
        ['another category', () => category(otherId)],
        ['the id as text', () => category(harness.idText(categoryId))],
        [
          'the category retired',
          () => category(categoryId, { lifecycle_status: 'retired' }),
        ],
        [
          'the category at another revision',
          () => category(categoryId, { revision: 4 }),
        ],
        [
          'the revision stored as text',
          () => category(categoryId, { revision: '3' }),
        ],
      ])('%s matches nothing and changes nothing', async (caseName, row) => {
        if (
          caseName === 'the id as text' &&
          harness.supportsStringVsObjectId === false
        ) {
          return;
        }
        await harness.storeCategories([row()]);
        const before = await harness.categoryRows();

        await expect(
          run((tx) => port().retireCategory(categoryId, 3, retirement, tx)),
        ).resolves.toBeNull();

        expect(await harness.categoryRows()).toEqual(before);
      });

      it('rolls back with its run', async () => {
        await harness.storeCategories([category(categoryId)]);
        const before = await harness.categoryRows();

        await rolledBack((tx) =>
          port().retireCategory(categoryId, 3, retirement, tx),
        );

        expect(await harness.categoryRows()).toEqual(before);
      });

      it('a broken store rejects the run in one attempt', async () => {
        await expectRefusedInOneAttempt((tx) =>
          harness.brokenPort().retireCategory(categoryId, 3, retirement, tx),
        );
      });
    });

    describe('purgeRetiredCategory', () => {
      const purgeBy = new Date('2026-11-21T05:00:00.000Z');
      const retired = (id: unknown, fields: Row = {}) =>
        category(id, {
          lifecycle_status: 'retired',
          revision: 4,
          retired_at: new Date('2026-10-21T05:00:00.000Z'),
          purge_after: new Date('2026-11-20T05:00:00.000Z'),
          ...fields,
        });

      it.each([
        ['ended before', new Date('2026-11-20T05:00:00.000Z')],
        ['ending at that very instant', purgeBy],
      ])(
        'deletes the retired category at the expected revision whose retention %s, and answers 1',
        async (_name, purgeAfter) => {
          const other = retired(otherId, {
            name: 'Other',
            name_normalized: 'other',
          });
          await harness.storeCategories([
            retired(categoryId, { purge_after: purgeAfter }),
            other,
          ]);

          await expect(
            run((tx) =>
              port().purgeRetiredCategory(categoryId, 4, purgeBy, tx),
            ),
          ).resolves.toBe(1);

          expect(await harness.categoryRows()).toEqual([other]);
        },
      );

      it.each([
        ['another category', () => retired(otherId)],
        ['the id as text', () => retired(harness.idText(categoryId))],
        [
          'the category active',
          () => retired(categoryId, { lifecycle_status: 'active' }),
        ],
        [
          'the category at another revision',
          () => retired(categoryId, { revision: 5 }),
        ],
        [
          'the revision stored as text',
          () => retired(categoryId, { revision: '4' }),
        ],
        [
          'a retention that ends a moment later',
          () =>
            retired(categoryId, {
              purge_after: new Date(purgeBy.getTime() + 1),
            }),
        ],
        [
          'no retention end',
          () => withoutField(retired(categoryId), 'purge_after'),
        ],
        [
          'the retention end stored as text',
          () =>
            retired(categoryId, {
              purge_after: '2026-11-20T05:00:00.000Z',
            }),
        ],
      ])('%s deletes nothing and answers 0', async (caseName, row) => {
        if (
          caseName === 'the id as text' &&
          harness.supportsStringVsObjectId === false
        ) {
          return;
        }
        await harness.storeCategories([row()]);
        const before = await harness.categoryRows();

        await expect(
          run((tx) => port().purgeRetiredCategory(categoryId, 4, purgeBy, tx)),
        ).resolves.toBe(0);

        expect(await harness.categoryRows()).toEqual(before);
      });

      it('rolls back with its run', async () => {
        await harness.storeCategories([retired(categoryId)]);
        const before = await harness.categoryRows();

        await rolledBack((tx) =>
          port().purgeRetiredCategory(categoryId, 4, purgeBy, tx),
        );

        expect(await harness.categoryRows()).toEqual(before);
      });

      it('a broken store rejects the run in one attempt', async () => {
        await expectRefusedInOneAttempt((tx) =>
          harness.brokenPort().purgeRetiredCategory(categoryId, 4, purgeBy, tx),
        );
      });
    });

    describe('purgeCategoryAliases', () => {
      const purgedAt = new Date('2026-11-21T05:00:00.000Z');

      it("marks every alias of the category inactive and tombstoned, purged at the time, bumping each revision, and leaves others' alone", async () => {
        const own = [
          alias(harness.newId(), categoryId, 'legacy', 'travel deals'),
          alias(harness.newId(), categoryId, 'involve', 'trips', {
            active: false,
            tombstoned: true,
            retired_at: new Date('2026-10-21T05:00:00.000Z'),
            revision: 4,
          }),
        ];
        const others = [
          alias(harness.newId(), otherId, 'legacy', 'other key'),
          ...(harness.supportsStringVsObjectId === false
            ? []
            : [
                alias(
                  harness.newId(),
                  harness.idText(categoryId),
                  'policy-admin',
                  'held by the id as text',
                ),
              ]),
        ];
        await harness.storeAliases([...own, ...others]);

        await run((tx) =>
          port().purgeCategoryAliases(categoryId, purgedAt, tx),
        );

        const rows = await harness.aliasRows();
        expect(rows).toHaveLength(2 + others.length);
        expect(rows).toEqual(
          expect.arrayContaining([
            ...others,
            {
              ...own[0],
              active: false,
              tombstoned: true,
              purged_at: purgedAt,
              revision: 2,
            },
            {
              ...own[1],
              active: false,
              tombstoned: true,
              purged_at: purgedAt,
              revision: 5,
            },
          ]),
        );
      });

      it('a category with no alias changes nothing', async () => {
        await harness.storeAliases([
          alias(harness.newId(), otherId, 'legacy', 'other key'),
        ]);
        const before = await harness.aliasRows();

        await run((tx) =>
          port().purgeCategoryAliases(categoryId, purgedAt, tx),
        );

        expect(await harness.aliasRows()).toEqual(before);
      });

      it('rolls back with its run', async () => {
        await harness.storeAliases([
          alias(harness.newId(), categoryId, 'legacy', 'travel deals'),
        ]);
        const before = await harness.aliasRows();

        await rolledBack((tx) =>
          port().purgeCategoryAliases(categoryId, purgedAt, tx),
        );

        expect(await harness.aliasRows()).toEqual(before);
      });

      it('a broken store rejects the run in one attempt', async () => {
        await expectRefusedInOneAttempt((tx) =>
          harness.brokenPort().purgeCategoryAliases(categoryId, purgedAt, tx),
        );
      });
    });
  });
}
