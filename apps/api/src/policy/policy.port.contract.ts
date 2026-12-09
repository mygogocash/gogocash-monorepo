import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type { PolicyContentRecord, PolicyPort } from './policy.port';

type Row = Record<string, unknown>;

/**
 * The contract every `PolicyPort` adapter keeps (#6462 Part 11). The MongoDB
 * adapter runs it on a real replica set, and the in-memory
 * `FakePolicyStore` runs it in CI; a later Postgres adapter runs the same
 * suite. No test names a store's error class: a store failure carries a
 * numeric code, and "not implemented" does not.
 *
 * Every filter clause has a decoy stored before the wanted row: a row that
 * matches every other clause and differs in that one (another category's
 * id, the id stored as text, a retired, purging or `null` lifecycle), so a
 * dropped clause changes an answer. Each branch of the active-category
 * disjunction has a category that matches through it alone. The list's order
 * is pinned by rows whose `updatedAt` disagrees with the order they were
 * stored in.
 */
export interface PolicyPortContractHarness {
  port(): PolicyPort;
  transactions(): TransactionPort;
  /** Every read fails and every write is refused, as a store failure. */
  brokenPort(): PolicyPort;
  /** Categories answer; every policy read and write fails as a store failure. */
  brokenPoliciesPort(): PolicyPort;
  reset(): Promise<void>;
  /** A fresh id, of the type the store keeps. */
  newId(): unknown;
  /** The id's 24-hex text, as the port takes it. */
  idText(id: unknown): string;
  /** Stores rows as given, in this order, outside the port and any transaction. */
  storeCategories(rows: Row[]): Promise<void>;
  storePolicies(rows: Row[]): Promise<void>;
  /** Stores a category inside the transaction, as another write of the run would. */
  storeCategoryIn(tx: TransactionToken, row: Row): Promise<void>;
  /** Every stored policy as stored (ids of the store's own type), by `_id` text. */
  policyRows(): Promise<Row[]>;
  /**
   * Until `reset`, the store holds a unique key on the terms' `template_id`
   * and a policy of another category that holds `templateId`, so storing
   * terms with that template for any other category breaks the key.
   */
  holdTermsTemplate(templateId: string): Promise<void>;
  /** Whether the store distinguishes string-typed ObjectIds from ObjectId values. */
  supportsStringVsObjectId?: boolean;
  /** Whether the store preserves unknown extra fields on policy documents. */
  supportsLegacyExtraFields?: boolean;
  /** Whether the store emits Mongoose's `__v` version key. */
  supportsMongooseVersionKey?: boolean;
}

const T0 = new Date('2026-01-05T00:00:00.000Z');
const T1 = new Date('2026-02-05T00:00:00.000Z');
const T2 = new Date('2026-03-05T00:00:00.000Z');
const T3 = new Date('2026-04-05T00:00:00.000Z');
const LATEST = new Date('2026-06-05T00:00:00.000Z');

const TERMS: PolicyContentRecord = {
  primary_locale: 'en',
  translations: { en: 'Cashback lands within 48 hours.', th: 'Terms TH' },
  content_source: 'custom',
};

const BANNER: PolicyContentRecord = {
  primary_locale: 'th',
  translations: { th: 'Banner TH', en: 'Banner EN' },
};

const NEW_BANNER: PolicyContentRecord = {
  primary_locale: 'en',
  translations: { en: 'Up to 8% back on every order.' },
  content_source: 'template',
};

const ROW_KEYS = ['_id', 'category_id', 'terms', 'createdAt', 'updatedAt'];

const PG_SQLSTATE_RE = /^[0-9A-Z]{5}$/;

function storeCode(error: unknown): number | string | undefined {
  const seen = new Set<unknown>();
  let current = error;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'number') return code;
    if (typeof code === 'string' && PG_SQLSTATE_RE.test(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/** The call rejects with a store failure: never an empty answer, `false` or `null`. */
async function expectStoreFailure(run: () => Promise<unknown>): Promise<void> {
  const outcome = await run().then(
    (value: unknown) => ({ answered: value }),
    (error: unknown) => ({ error }),
  );
  expect(outcome).not.toHaveProperty('answered');
  expect(storeCode((outcome as { error?: unknown }).error)).toBeDefined();
}

export function describePolicyPortContract(
  name: string,
  harness: () => PolicyPortContractHarness,
): void {
  describe(`PolicyPort contract (${name})`, () => {
    let h: PolicyPortContractHarness;
    let port: PolicyPort;

    beforeEach(async () => {
      h = harness();
      await h.reset();
      port = h.port();
    });

    const text = (id: unknown) => h.idText(id);

    const category = (id: unknown, label: string, fields: Row = {}): Row => ({
      _id: id,
      name: `contract ${label}`,
      ...fields,
    });

    const policy = (
      id: unknown,
      categoryId: unknown,
      fields: Row = {},
    ): Row => ({
      _id: id,
      category_id: categoryId,
      terms: TERMS,
      createdAt: T0,
      updatedAt: T0,
      ...fields,
    });

    /** The stored policy rows whose `_id` text is `idText`. */
    const storedPolicy = async (id: unknown) =>
      (await h.policyRows()).filter((row) => text(row._id) === text(id));

    describe('activeCategoryExists', () => {
      it("answers true for an 'active' category and for one with no lifecycle_status, each through its own branch", async () => {
        const decoy = h.newId();
        const active = h.newId();
        const legacy = h.newId();
        await h.storeCategories([
          category(decoy, 'decoy', { lifecycle_status: 'retired' }),
          category(active, 'active', { lifecycle_status: 'active' }),
          category(legacy, 'legacy'),
        ]);

        expect(await port.activeCategoryExists(text(active), null)).toBe(true);
        expect(await port.activeCategoryExists(text(legacy), null)).toBe(true);
      });

      it('answers false for a retired, a purging and a null lifecycle_status, and for a missing category, while another active category is stored first', async () => {
        const other = h.newId();
        const retired = h.newId();
        const purging = h.newId();
        const nulled = h.newId();
        await h.storeCategories([
          category(other, 'other', { lifecycle_status: 'active' }),
          category(retired, 'retired', { lifecycle_status: 'retired' }),
          category(purging, 'purging', { lifecycle_status: 'purging' }),
          category(nulled, 'nulled', { lifecycle_status: null }),
        ]);

        for (const id of [retired, purging, nulled, h.newId()]) {
          expect(await port.activeCategoryExists(text(id), null)).toBe(false);
        }
      });

      it('does not match a category stored with the id as text', async () => {
        if (h.supportsStringVsObjectId === false) return;
        const id = h.newId();
        await h.storeCategories([
          category(text(id), 'text id', { lifecycle_status: 'active' }),
        ]);

        expect(await port.activeCategoryExists(text(id), null)).toBe(false);
      });

      it('reads inside the transaction with a token, and outside it with null', async () => {
        const id = h.newId();
        const seen: boolean[] = [];

        await h.transactions().run(async (tx) => {
          await h.storeCategoryIn(
            tx,
            category(id, 'in run', { lifecycle_status: 'active' }),
          );
          seen.push(await port.activeCategoryExists(text(id), tx));
          seen.push(await port.activeCategoryExists(text(id), null));
        });

        expect(seen).toEqual([true, false]);
        expect(await port.activeCategoryExists(text(id), null)).toBe(true);
      });
    });

    describe('categoryPolicy', () => {
      it("answers the category's policy as a plain row: ids as text, dates as dates, a legacy field as stored", async () => {
        if (h.supportsLegacyExtraFields === false) return;
        const categoryId = h.newId();
        const policyId = h.newId();
        const legacyRef = h.newId();
        await h.storePolicies([
          policy(h.newId(), h.newId(), { banner: BANNER }),
          policy(policyId, categoryId, {
            banner: BANNER,
            locale: 'th',
            legacy: { ref: legacyRef, at: T1 },
          }),
        ]);

        const row = await port.categoryPolicy(text(categoryId));

        expectExactPortRow(row, [...ROW_KEYS, 'banner', 'locale', 'legacy']);
        expect(row).toEqual({
          _id: text(policyId),
          category_id: text(categoryId),
          banner: BANNER,
          terms: TERMS,
          locale: 'th',
          legacy: { ref: text(legacyRef), at: T1 },
          createdAt: T0,
          updatedAt: T0,
        });
      });

      it('answers null for a category with no policy, while another category has one stored first and its id is stored as text', async () => {
        if (h.supportsStringVsObjectId === false) return;
        const categoryId = h.newId();
        await h.storePolicies([
          policy(h.newId(), h.newId()),
          policy(h.newId(), text(categoryId)),
        ]);

        expect(await port.categoryPolicy(text(categoryId))).toBeNull();
      });
    });

    describe('activeCategoryPolicies', () => {
      it('answers the policies of active categories only, the latest updatedAt first and a row with none last', async () => {
        const [active, legacy, latest, undated] = [
          h.newId(),
          h.newId(),
          h.newId(),
          h.newId(),
        ];
        const [retired, purging, nulled, noPolicy] = [
          h.newId(),
          h.newId(),
          h.newId(),
          h.newId(),
        ];
        await h.storeCategories([
          category(retired, 'retired', { lifecycle_status: 'retired' }),
          category(purging, 'purging', { lifecycle_status: 'purging' }),
          category(nulled, 'nulled', { lifecycle_status: null }),
          category(active, 'active', { lifecycle_status: 'active' }),
          category(legacy, 'legacy'),
          category(latest, 'latest', { lifecycle_status: 'active' }),
          category(undated, 'undated', { lifecycle_status: 'active' }),
          category(noPolicy, 'no policy', { lifecycle_status: 'active' }),
        ]);
        const ids = {
          retired: h.newId(),
          purging: h.newId(),
          nulled: h.newId(),
          orphan: h.newId(),
          asText: h.newId(),
          undated: h.newId(),
          active: h.newId(),
          latest: h.newId(),
          legacy: h.newId(),
        };
        // Decoys first, each newer than every wanted row; then the wanted
        // rows in an order their updatedAt does not follow.
        await h.storePolicies([
          policy(ids.retired, retired, { updatedAt: LATEST }),
          policy(ids.purging, purging, { updatedAt: LATEST }),
          policy(ids.nulled, nulled, { updatedAt: LATEST }),
          policy(ids.orphan, h.newId(), { updatedAt: LATEST }),
          ...(h.supportsStringVsObjectId === false
            ? []
            : [policy(ids.asText, text(active), { updatedAt: LATEST })]),
          // A legacy row with no updatedAt at all (not a stored null).
          {
            _id: ids.undated,
            category_id: undated,
            terms: TERMS,
            createdAt: T0,
          },
          policy(ids.active, active, { updatedAt: T2 }),
          policy(ids.latest, latest, { updatedAt: T3 }),
          policy(ids.legacy, legacy, { updatedAt: T1 }),
        ]);

        const rows = await port.activeCategoryPolicies();

        expect(rows.map((row) => row._id)).toEqual([
          text(ids.latest),
          text(ids.active),
          text(ids.legacy),
          text(ids.undated),
        ]);
        expect(rows.map((row) => row.category_id)).toEqual([
          text(latest),
          text(active),
          text(legacy),
          text(undated),
        ]);
        expectExactPortRow(rows[0], ROW_KEYS);
        expectExactPortRow(rows[3], [
          '_id',
          'category_id',
          'terms',
          'createdAt',
        ]);
      });

      it("answers a policy of an 'active' category and one of a category with no lifecycle_status, each through its own branch", async () => {
        const active = h.newId();
        const legacy = h.newId();
        await h.storeCategories([
          category(active, 'active', { lifecycle_status: 'active' }),
        ]);
        await h.storePolicies([
          policy(h.newId(), active),
          policy(h.newId(), legacy),
        ]);
        expect(
          (await port.activeCategoryPolicies()).map((row) => row.category_id),
        ).toEqual([text(active)]);

        await h.reset();
        await h.storeCategories([category(legacy, 'legacy')]);
        await h.storePolicies([
          policy(h.newId(), active),
          policy(h.newId(), legacy),
        ]);
        expect(
          (await port.activeCategoryPolicies()).map((row) => row.category_id),
        ).toEqual([text(legacy)]);
      });

      it('answers [] when no category is active, though policies are stored', async () => {
        const retired = h.newId();
        await h.storeCategories([
          category(retired, 'retired', { lifecycle_status: 'retired' }),
        ]);
        await h.storePolicies([
          policy(h.newId(), retired),
          policy(h.newId(), h.newId()),
        ]);

        expect(await port.activeCategoryPolicies()).toEqual([]);
      });

      it('reads no policy when no category is active, and does read them when one is', async () => {
        const retired = h.newId();
        await h.storeCategories([
          category(retired, 'retired', { lifecycle_status: 'retired' }),
        ]);

        await expect(
          h.brokenPoliciesPort().activeCategoryPolicies(),
        ).resolves.toEqual([]);

        await h.storeCategories([
          category(h.newId(), 'active', { lifecycle_status: 'active' }),
        ]);
        await expectStoreFailure(() =>
          h.brokenPoliciesPort().activeCategoryPolicies(),
        );
      });
    });

    describe('policyExists', () => {
      it("answers true for a category with a policy, and false for one without, while another category's policy is stored first and its id is stored as text", async () => {
        if (h.supportsStringVsObjectId === false) return;
        const other = h.newId();
        const categoryId = h.newId();
        await h.storePolicies([
          policy(h.newId(), other),
          policy(h.newId(), text(categoryId)),
        ]);

        expect(await port.policyExists(text(other), null)).toBe(true);
        expect(await port.policyExists(text(categoryId), null)).toBe(false);
      });

      it('reads inside the transaction with a token, and outside it with null', async () => {
        const categoryId = h.newId();
        const seen: boolean[] = [];

        await h.transactions().run(async (tx) => {
          await port.writePolicy(
            text(categoryId),
            { terms: TERMS, insert: true },
            tx,
          );
          seen.push(await port.policyExists(text(categoryId), tx));
          seen.push(await port.policyExists(text(categoryId), null));
        });

        expect(seen).toEqual([true, false]);
        expect(await port.policyExists(text(categoryId), null)).toBe(true);
      });
    });

    describe('writePolicy', () => {
      it('inserts a policy when the category has none and insert is true, and answers it as stored', async () => {
        const other = h.newId();
        const categoryId = h.newId();
        await h.storePolicies([policy(other, h.newId(), { banner: BANNER })]);
        const before = await h.policyRows();

        const row = await port.writePolicy(
          text(categoryId),
          { banner: BANNER, terms: TERMS, insert: true },
          null,
        );

        const expectedKeys =
          h.supportsMongooseVersionKey === false
            ? [...ROW_KEYS, 'banner']
            : [...ROW_KEYS, 'banner', '__v'];
        const expectedRow = {
          _id: expect.any(String),
          category_id: text(categoryId),
          banner: BANNER,
          terms: TERMS,
          createdAt: expect.any(Date),
          updatedAt: expect.any(Date),
          ...(h.supportsMongooseVersionKey === false ? {} : { __v: 0 }),
        };
        expectExactPortRow(row, expectedKeys);
        expect(row).toEqual(expectedRow);
        expect(row.updatedAt).toEqual(row.createdAt);
        const rows = await h.policyRows();
        expect(rows).toHaveLength(2);
        expect(await storedPolicy(other)).toEqual(
          before.filter((stored) => text(stored._id) === text(other)),
        );
        expect(await port.categoryPolicy(text(categoryId))).toEqual(row);
      });

      it('updates the stored policy in place, with insert true or false: the _id and createdAt stay, a block is replaced whole, the other block stays', async () => {
        const decoyId = h.newId();
        const policyId = h.newId();
        const categoryId = h.newId();
        const oldBanner = {
          primary_locale: 'th',
          translations: { th: 'old banner' },
          template_id: 'old-template',
        };
        await h.storePolicies([
          policy(decoyId, h.newId(), { banner: oldBanner }),
          policy(policyId, categoryId, { banner: oldBanner }),
        ]);
        const decoyBefore = await storedPolicy(decoyId);

        for (const insert of [false, true]) {
          const row = await port.writePolicy(
            text(categoryId),
            { banner: NEW_BANNER, insert },
            null,
          );

          expect(row).toEqual({
            _id: text(policyId),
            category_id: text(categoryId),
            banner: NEW_BANNER,
            terms: TERMS,
            createdAt: T0,
            updatedAt: expect.any(Date),
          });
          expect((row.updatedAt as Date).getTime()).toBeGreaterThan(
            T0.getTime(),
          );
        }
        expect(await h.policyRows()).toHaveLength(2);
        expect(await storedPolicy(decoyId)).toEqual(decoyBefore);
      });

      it('clears the blocks it names, and sets one block while it clears the other', async () => {
        const decoyId = h.newId();
        const categoryId = h.newId();
        await h.storePolicies([
          policy(decoyId, h.newId(), { banner: BANNER }),
          policy(h.newId(), categoryId, { banner: BANNER }),
        ]);
        const decoyBefore = await storedPolicy(decoyId);

        const noBanner = await port.writePolicy(
          text(categoryId),
          { clearBanner: true, insert: false },
          null,
        );
        expect(noBanner).not.toHaveProperty('banner');
        expect(noBanner.terms).toEqual(TERMS);

        const swapped = await port.writePolicy(
          text(categoryId),
          { banner: NEW_BANNER, clearTerms: true, insert: false },
          null,
        );
        expect(swapped.banner).toEqual(NEW_BANNER);
        expect(swapped).not.toHaveProperty('terms');

        const empty = await port.writePolicy(
          text(categoryId),
          { clearBanner: true, clearTerms: true, insert: false },
          null,
        );
        expect(empty).not.toHaveProperty('banner');
        expect(empty).not.toHaveProperty('terms');
        expect(await storedPolicy(decoyId)).toEqual(decoyBefore);
      });

      it('answers null and stores nothing when insert is false and the category has no policy, while another category has one stored first', async () => {
        const categoryId = h.newId();
        await h.storePolicies([policy(h.newId(), h.newId())]);
        const before = await h.policyRows();

        await expect(
          port.writePolicy(
            text(categoryId),
            { terms: TERMS, insert: false },
            null,
          ),
        ).resolves.toBeNull();
        expect(await h.policyRows()).toEqual(before);
      });

      it("inserts the category's own row beside a policy stored with its id as text, and leaves that row", async () => {
        if (h.supportsStringVsObjectId === false) return;
        const textRowId = h.newId();
        const categoryId = h.newId();
        await h.storePolicies([
          policy(textRowId, text(categoryId), { banner: BANNER }),
        ]);
        const textRowBefore = await storedPolicy(textRowId);

        const row = await port.writePolicy(
          text(categoryId),
          { banner: NEW_BANNER, terms: TERMS, insert: true },
          null,
        );

        expect(row._id).not.toBe(text(textRowId));
        expect(row.category_id).toBe(text(categoryId));
        expect(await storedPolicy(textRowId)).toEqual(textRowBefore);
        expect(await h.policyRows()).toHaveLength(2);
      });

      it('stores a block without the fields it leaves undefined', async () => {
        const categoryId = h.newId();

        const row = await port.writePolicy(
          text(categoryId),
          {
            terms: {
              primary_locale: 'en',
              translations: { en: 'Terms' },
              content_source: undefined,
              template_id: undefined,
              additional_terms: undefined,
            },
            insert: true,
          },
          null,
        );

        expect(Object.keys(row.terms as Row).sort()).toEqual([
          'primary_locale',
          'translations',
        ]);
      });

      it('with a token, the write commits with the run; a run that throws after it stores nothing and leaves a stored row as it was', async () => {
        const fresh = h.newId();
        const stored = h.newId();
        await h.storePolicies([policy(h.newId(), stored, { banner: BANNER })]);
        const before = await h.policyRows();

        await expect(
          h.transactions().run(async (tx) => {
            await port.writePolicy(
              text(fresh),
              { terms: TERMS, insert: true },
              tx,
            );
            await port.writePolicy(
              text(stored),
              { banner: NEW_BANNER, clearTerms: true, insert: false },
              tx,
            );
            throw new Error('the run fails after the writes');
          }),
        ).rejects.toThrow('the run fails after the writes');
        expect(await h.policyRows()).toEqual(before);

        await h.transactions().run(async (tx) => {
          await port.writePolicy(
            text(fresh),
            { terms: TERMS, insert: true },
            tx,
          );
        });
        expect(await port.policyExists(text(fresh), null)).toBe(true);
      });

      it('with null, the write lands at once and stays when the run around it throws', async () => {
        const categoryId = h.newId();

        await expect(
          h.transactions().run(async () => {
            await port.writePolicy(
              text(categoryId),
              { terms: TERMS, insert: true },
              null,
            );
            throw new Error('the run fails after the write');
          }),
        ).rejects.toThrow('the run fails after the write');

        expect(await port.policyExists(text(categoryId), null)).toBe(true);
      });

      it('in a run, a unique key that refuses the write ends the run with DuplicateKeyError after one attempt, and nothing commits', async () => {
        await h.holdTermsTemplate('held-template');
        const kept = h.newId();
        const refused = h.newId();
        const before = await h.policyRows();
        let attempts = 0;

        const error = await h
          .transactions()
          .run(async (tx) => {
            attempts += 1;
            await port.writePolicy(
              text(kept),
              { terms: TERMS, insert: true },
              tx,
            );
            await port.writePolicy(
              text(refused),
              {
                terms: { ...TERMS, template_id: 'held-template' },
                insert: true,
              },
              tx,
            );
          })
          .then(
            () => undefined,
            (reason: unknown) => reason,
          );

        expect(error).toBeInstanceOf(DuplicateKeyError);
        expect(attempts).toBe(1);
        expect(await h.policyRows()).toEqual(before);
      });

      it('in a run, a swallowed duplicate still ends it: the token answers the same error, and nothing commits', async () => {
        await h.holdTermsTemplate('held-template');
        const categoryId = h.newId();
        const before = await h.policyRows();
        let attempts = 0;
        let afterUse: unknown;

        const error = await h
          .transactions()
          .run(async (tx) => {
            attempts += 1;
            if (attempts > 1) throw new Error('the run ran again');
            await port
              .writePolicy(
                text(categoryId),
                {
                  terms: { ...TERMS, template_id: 'held-template' },
                  insert: true,
                },
                tx,
              )
              .catch(() => undefined);
            afterUse = await port.policyExists(text(categoryId), tx).then(
              (value: unknown) => value,
              (reason: unknown) => reason,
            );
            return 'swallowed';
          })
          .then(
            () => undefined,
            (reason: unknown) => reason,
          );

        expect(error).toBeInstanceOf(DuplicateKeyError);
        expect(afterUse).toBe(error);
        expect(attempts).toBe(1);
        expect(await h.policyRows()).toEqual(before);
      });

      it("outside a run, a unique key's refusal leaves as the store threw it, not as DuplicateKeyError", async () => {
        await h.holdTermsTemplate('held-template');
        const categoryId = h.newId();
        const before = await h.policyRows();

        const error = await port
          .writePolicy(
            text(categoryId),
            {
              terms: { ...TERMS, template_id: 'held-template' },
              insert: true,
            },
            null,
          )
          .then(
            () => undefined,
            (reason: unknown) => reason,
          );

        expect(error).not.toBeInstanceOf(DuplicateKeyError);
        expect(storeCode(error)).toBeDefined();
        expect(await h.policyRows()).toEqual(before);
      });

      it('in a run, a store failure that is no duplicate leaves as the store threw it', async () => {
        let attempts = 0;
        const error = await h
          .transactions()
          .run(async (tx) => {
            attempts += 1;
            return h
              .brokenPort()
              .writePolicy(text(h.newId()), { terms: TERMS, insert: true }, tx);
          })
          .then(
            () => undefined,
            (reason: unknown) => reason,
          );

        expect(error).not.toBeInstanceOf(DuplicateKeyError);
        expect(storeCode(error)).toBeDefined();
        expect(attempts).toBe(1);
      });
    });

    describe('deletePolicy', () => {
      it("deletes the category's policy and answers true; another category's policy stored first and one stored with the id as text stay", async () => {
        if (h.supportsStringVsObjectId === false) return;
        const other = h.newId();
        const textRow = h.newId();
        const categoryId = h.newId();
        await h.storePolicies([
          policy(other, h.newId()),
          policy(textRow, text(categoryId)),
          policy(h.newId(), categoryId),
        ]);
        const kept = (await h.policyRows()).filter((row) =>
          [text(other), text(textRow)].includes(text(row._id)),
        );

        await expect(port.deletePolicy(text(categoryId))).resolves.toBe(true);
        expect(await h.policyRows()).toEqual(kept);
      });

      it('answers false when the category has no policy, and deletes nothing', async () => {
        await h.storePolicies([policy(h.newId(), h.newId())]);
        const before = await h.policyRows();

        await expect(port.deletePolicy(text(h.newId()))).resolves.toBe(false);
        expect(await h.policyRows()).toEqual(before);
      });
    });

    describe('a broken store', () => {
      it('every method throws the store failure, never an empty answer, false or null', async () => {
        const broken = h.brokenPort();
        const id = text(h.newId());

        await expectStoreFailure(() => broken.activeCategoryExists(id, null));
        await expectStoreFailure(() => broken.categoryPolicy(id));
        await expectStoreFailure(() => broken.activeCategoryPolicies());
        await expectStoreFailure(() => broken.policyExists(id, null));
        await expectStoreFailure(() =>
          broken.writePolicy(id, { terms: TERMS, insert: true }, null),
        );
        await expectStoreFailure(() => broken.deletePolicy(id));
      });

      it('in a run, each read with a token throws the store failure and the run ends after one attempt', async () => {
        const broken = h.brokenPort();
        const id = text(h.newId());
        for (const read of [
          (tx: TransactionToken) => broken.activeCategoryExists(id, tx),
          (tx: TransactionToken) => broken.policyExists(id, tx),
        ]) {
          let attempts = 0;
          await expectStoreFailure(() =>
            h.transactions().run(async (tx) => {
              attempts += 1;
              return read(tx);
            }),
          );
          expect(attempts).toBe(1);
        }
      });
    });
  });
}
