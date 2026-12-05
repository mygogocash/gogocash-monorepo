import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  InvolveCatalogueSyncPort,
  ProjectedProgrammeRow,
} from './involve-catalogue-sync.port';

/**
 * The behaviour every `InvolveCatalogueSyncPort` adapter keeps (#6465
 * Part 9), written against the port only. `involve-catalogue-sync.port.contract.fake.spec.ts`
 * runs it in CI on the MongoDB adapter over in-memory models, and
 * `involve-catalogue-sync.port.contract.mongo.spec.ts` on a real replica set.
 *
 * Seeds and stored rows carry ids as 24 hex digits (`id`/`_id`). A row the
 * port answers keeps the store's id, so the contract compares it through
 * `hex`. Stored rows leave out the schema's `createdAt`, `updatedAt` and
 * `__v`: Mongoose writes them, not the adapter. A row the port inserts is
 * compared on the fields the call gave, since MongoDB also stores the
 * schema's defaults.
 */
export type SeedRow = { id: string } & Record<string, unknown>;
export type StoredRow = { _id: string } & Record<string, unknown>;

export type InvolveCatalogueSyncContractHarness = {
  port(): InvolveCatalogueSyncPort;
  /** A port whose store fails every read and refuses every write. */
  brokenPort(): InvolveCatalogueSyncPort;
  reset(): Promise<void>;
  seedOffers(rows: readonly SeedRow[]): Promise<void>;
  seedFeeRates(rows: readonly SeedRow[]): Promise<void>;
  /** Every programme as stored, in `_id` order. */
  storedOffers(): Promise<StoredRow[]>;
  /** The store's native ID for a seeded offer. */
  offerId(id: string): unknown;
  isStoreDuplicate(error: unknown): boolean;
  /** One transaction: a throw from `fn` rolls back its writes and reaches the caller. */
  run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T>;
};

const FEE_SWITCH = 'PROGRAM_MANUAL_FEE_ENABLED';

/** `n` as a 24-hex-digit id. */
export const idOf = (n: number): string => n.toString(16).padStart(24, '0');

/** An answered id as its hex text (an ObjectId on MongoDB). */
function hex(value: unknown): string {
  if (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  ) {
    return (value as { toHexString: () => string }).toHexString();
  }
  return String(value);
}

function pick(
  row: Record<string, unknown> | undefined,
  keys: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    if (row && Object.prototype.hasOwnProperty.call(row, key)) {
      out[key] = row[key];
    }
  }
  return out;
}

class RunAborted extends Error {}

/** A run that makes `writes` and then throws, so nothing it wrote may stay. */
async function abortedRun(
  harness: InvolveCatalogueSyncContractHarness,
  writes: (tx: TransactionToken) => Promise<unknown>,
): Promise<void> {
  await expect(
    harness.run(async (tx) => {
      await writes(tx);
      throw new RunAborted('the run fails after its writes');
    }),
  ).rejects.toBeInstanceOf(RunAborted);
}

/**
 * A run whose `refused` write meets a unique key: the write itself rejects
 * with `DuplicateKeyError`, and so does the run. The run alone is not proof:
 * `MongoTransactionAdapter.run` turns a raw duplicate that escapes `fn` into
 * `DuplicateKeyError` on its own, so the error the port threw is caught
 * inside the run and checked. `earlier` writes first, in the same run.
 */
async function duplicateEndsRun(
  harness: InvolveCatalogueSyncContractHarness,
  refused: (tx: TransactionToken) => Promise<unknown>,
  earlier: (tx: TransactionToken) => Promise<unknown> = async () => undefined,
): Promise<void> {
  let thrown: unknown = 'no refusal';
  await expect(
    harness.run(async (tx) => {
      await earlier(tx);
      thrown = await refused(tx).then(
        () => 'no refusal',
        (error: unknown) => error,
      );
      throw thrown;
    }),
  ).rejects.toBeInstanceOf(DuplicateKeyError);
  expect(thrown).toBeInstanceOf(DuplicateKeyError);
}

/** The answer of an insert a unique key refused outside a run. */
function isDuplicateAnswer(answer: unknown): boolean {
  return (
    typeof answer === 'object' &&
    answer !== null &&
    (answer as { outcome?: unknown }).outcome === 'duplicate'
  );
}

/** Outside a run, the write meets a unique key: the store's own error, not `DuplicateKeyError`. */
async function rawDuplicate(
  harness: InvolveCatalogueSyncContractHarness,
  write: Promise<unknown>,
): Promise<void> {
  const refused = await write.then(
    () => 'no refusal',
    (error: unknown) => error,
  );
  expect(refused).toBeInstanceOf(Error);
  expect(refused).not.toBeInstanceOf(DuplicateKeyError);
  expect(harness.isStoreDuplicate(refused)).toBe(true);
}

/** A stored programme holding the provider identity `ext-1`, which a second Involve programme may not take. */
const IDENTITY_HOLDER = {
  source: 'involve',
  offer_id: 900,
  merchant_id: 1,
  offer_name: 'Holder',
  provider_external_id: 'ext-1',
};

/** A row id the contract seeds, as text. */
const A = idOf(0xa1);
const B = idOf(0xa2);
const C = idOf(0xa3);
const D = idOf(0xa4);
const E = idOf(0xa5);
const F = idOf(0xa6);
const G = idOf(0xa7);
const H = idOf(0xa8);
const I = idOf(0xa9);
const J = idOf(0xaa);
const K = idOf(0xab);

const SELECT = '_id offer_name currency max_cap';

// The fields the sync selects for commercial history, fee flags and cap checks.
const COMMERCIAL_FIELDS = {
  brand_id: 'shop-brand',
  offer_name: 'Shop',
  offer_name_display: 'Shop TH',
  currency: 'THB',
  source: 'involve',
  offer_id: 1,
  commissions: [{ sale: '12%' }],
  special_commissions: [{ sale: '18%' }],
  commission_tracking: 'Partner tracking',
  tracking_type: 'sale',
  validation_terms: 'Valid orders',
  payment_terms: 'Monthly',
  tracking_days: 5,
  confirm_days: 30,
  commission_store: '8%',
  max_cap: 50,
  fee_mode: 'manual',
  product_type: 'Goods',
  upsize_special_commission: '10%',
  upsize_product_types: ['Shoes'],
  countries_iso: ['TH'],
  countries: ['Thailand'],
  upsize_max_cap: 75,
  cap_currency: 'THB',
  partner_currency_held: 'USD',
};
const COMMERCIAL_SELECT = ['_id', ...Object.keys(COMMERCIAL_FIELDS)].join(' ');

export function describeInvolveCatalogueSyncPortContract(
  name: string,
  makeHarness: () => InvolveCatalogueSyncContractHarness,
): void {
  describe(`InvolveCatalogueSyncPort (${name})`, () => {
    let harness: InvolveCatalogueSyncContractHarness;
    let port: InvolveCatalogueSyncPort;
    const feeSwitch = process.env[FEE_SWITCH];

    function plain(row: ProjectedProgrammeRow | null): StoredRow | null {
      if (row === null) return null;
      expectPlainRow(row);
      const id = hex(row._id);
      expect(row._id).toStrictEqual(harness.offerId(id));
      return { ...row, _id: id };
    }

    function plainList(rows: readonly ProjectedProgrammeRow[]): StoredRow[] {
      return rows
        .map((row) => plain(row)!)
        .sort((a, b) => a._id.localeCompare(b._id));
    }

    beforeEach(async () => {
      harness = makeHarness();
      await harness.reset();
      port = harness.port();
      delete process.env[FEE_SWITCH];
    });

    afterAll(() => {
      if (feeSwitch === undefined) delete process.env[FEE_SWITCH];
      else process.env[FEE_SWITCH] = feeSwitch;
    });

    describe('findImportedOffer', () => {
      it('answers the Involve programme of that offer id, with only the import fields', async () => {
        await harness.seedOffers([
          {
            id: A,
            source: 'involve',
            offer_id: 5116,
            merchant_id: 77,
            status: 'pending_review',
            offer_name: 'Shop',
            offer_name_display: 'Shop TH',
            partner_display_name: 'Shop Partner',
            tracking_link: 'https://t.example/a',
          },
        ]);
        expect(plain(await port.findImportedOffer(5116))).toStrictEqual({
          _id: A,
          offer_id: 5116,
          status: 'pending_review',
          offer_name: 'Shop',
          offer_name_display: 'Shop TH',
          partner_display_name: 'Shop Partner',
        });
      });

      it('finds a programme by its relinked provider offer id, and leaves out a field the row lacks', async () => {
        await harness.seedOffers([
          {
            id: A,
            source: 'involve',
            offer_id: 10,
            provider_offer_id: 5116,
            offer_name: 'Relinked',
          },
        ]);
        expect(plain(await port.findImportedOffer(5116))).toStrictEqual({
          _id: A,
          offer_id: 10,
          offer_name: 'Relinked',
        });
      });

      it('finds a programme with no source and one with a null source', async () => {
        await harness.seedOffers([
          { id: A, offer_id: 1, offer_name: 'none' },
          { id: B, source: null, offer_id: 2, offer_name: 'null' },
        ]);
        expect(plain(await port.findImportedOffer(1))?._id).toBe(A);
        expect(plain(await port.findImportedOffer(2))?._id).toBe(B);
      });

      it("answers null for another network's programme with that id, and for no programme", async () => {
        await harness.seedOffers([
          { id: A, source: 'optimise', offer_id: 5116, offer_name: 'O' },
          {
            id: B,
            source: 'accesstrade',
            offer_id: 1,
            provider_offer_id: 5116,
            offer_name: 'AT',
          },
        ]);
        await expect(port.findImportedOffer(5116)).resolves.toBeNull();
        await expect(port.findImportedOffer(4040)).resolves.toBeNull();
      });
    });

    describe('insertImportedOffer', () => {
      const fields = {
        source: 'involve',
        merchant_id: 300,
        offer_name: 'Imported',
        status: 'pending_review',
        disabled: true,
        cashback_allowed: null,
      };

      it('inserts the programme with its offer id and the fields given', async () => {
        await expect(
          port.insertImportedOffer(5116, fields, null),
        ).resolves.toBe('inserted');
        const rows = await harness.storedOffers();
        expect(rows).toHaveLength(1);
        expect(
          pick(rows[0], ['offer_id', ...Object.keys(fields)]),
        ).toStrictEqual({ offer_id: 5116, ...fields });
      });

      it('answers exists for a stored Involve programme of that offer id and changes nothing on it', async () => {
        await harness.seedOffers([
          {
            id: A,
            source: 'involve',
            offer_id: 5116,
            merchant_id: 1,
            offer_name: 'Kept',
            status: 'approved',
          },
          { id: B, offer_id: 6000, merchant_id: 2, offer_name: 'No source' },
        ]);
        const before = await harness.storedOffers();
        await expect(
          port.insertImportedOffer(5116, fields, null),
        ).resolves.toBe('exists');
        await expect(
          port.insertImportedOffer(6000, fields, null),
        ).resolves.toBe('exists');
        expect(await harness.storedOffers()).toStrictEqual(before);
      });

      it('answers exists for an explicit-null source and keeps the legacy row', async () => {
        await harness.seedOffers([
          { id: A, source: null, offer_id: 5116, offer_name: 'Legacy' },
        ]);
        const before = await harness.storedOffers();
        await expect(
          port.insertImportedOffer(5116, fields, null),
        ).resolves.toBe('exists');
        expect(await harness.storedOffers()).toStrictEqual(before);
      });

      it("inserts beside another network's programme of that offer id and leaves it unchanged", async () => {
        await harness.seedOffers([
          {
            id: A,
            source: 'optimise',
            offer_id: 5116,
            merchant_id: 9,
            offer_name: 'Optimise',
          },
        ]);
        await expect(
          port.insertImportedOffer(5116, fields, null),
        ).resolves.toBe('inserted');
        const rows = await harness.storedOffers();
        expect(rows).toHaveLength(2);
        expect(rows.find((row) => row._id === A)).toStrictEqual({
          _id: A,
          source: 'optimise',
          offer_id: 5116,
          merchant_id: 9,
          offer_name: 'Optimise',
        });
        expect(rows.find((row) => row._id !== A)?.offer_name).toBe('Imported');
      });

      it('does not insert a provider offer id match again: it inserts the offer id it was given', async () => {
        await harness.seedOffers([
          {
            id: A,
            source: 'involve',
            offer_id: 10,
            provider_offer_id: 5116,
            offer_name: 'Relinked',
          },
        ]);
        await expect(
          port.insertImportedOffer(5116, fields, null),
        ).resolves.toBe('inserted');
        expect(await harness.storedOffers()).toHaveLength(2);
      });

      it('two imports of one offer sent at once store one programme, and one answers inserted', async () => {
        for (let round = 0; round < 4; round += 1) {
          await harness.reset();
          const answers = await Promise.all([
            port.insertImportedOffer(5116, fields, null),
            port.insertImportedOffer(5116, fields, null),
          ]);
          expect(answers.filter((a) => a === 'inserted')).toHaveLength(1);
          expect(
            answers.filter((a) => a === 'exists' || isDuplicateAnswer(a)),
          ).toHaveLength(1);
          expect(await harness.storedOffers()).toHaveLength(1);
        }
      });

      it('answers duplicate outside a run when a unique key refuses the insert, with the store error as its cause, and stores nothing', async () => {
        await harness.seedOffers([
          {
            id: A,
            source: 'involve',
            offer_id: 900,
            merchant_id: 1,
            offer_name: 'Holder',
            provider_external_id: 'ext-1',
          },
        ]);
        const before = await harness.storedOffers();
        const answer = await port.insertImportedOffer(
          901,
          { ...fields, provider_external_id: 'ext-1' },
          null,
        );
        expect(answer).toStrictEqual({
          outcome: 'duplicate',
          cause: expect.any(Error),
        });
        const cause = (answer as { cause: unknown }).cause;
        expect(cause).not.toBeInstanceOf(DuplicateKeyError);
        expect(harness.isStoreDuplicate(cause)).toBe(true);
        expect(await harness.storedOffers()).toStrictEqual(before);
      });

      it('inside a run the insert rolls back with the run', async () => {
        await abortedRun(harness, (tx) =>
          port.insertImportedOffer(5116, fields, tx),
        );
        expect(await harness.storedOffers()).toStrictEqual([]);
      });

      it('inside a run that commits, the insert answers inserted and stays', async () => {
        await expect(
          harness.run((tx) => port.insertImportedOffer(5116, fields, tx)),
        ).resolves.toBe('inserted');
        expect(await harness.storedOffers()).toHaveLength(1);
      });

      it('a run that commits keeps an import another caller made outside it meanwhile', async () => {
        await expect(
          harness.run(async (tx) => {
            await expect(port.insertImportedOffer(7, fields, tx)).resolves.toBe(
              'inserted',
            );
            await expect(
              port.insertImportedOffer(8, fields, null),
            ).resolves.toBe('inserted');
            return 'committed';
          }),
        ).resolves.toBe('committed');
        const rows = await harness.storedOffers();
        expect(rows.map((row) => row.offer_id).sort()).toStrictEqual([7, 8]);
      });

      it('inside a run a unique key refusal rejects with DuplicateKeyError and nothing commits', async () => {
        await harness.seedOffers([{ id: A, ...IDENTITY_HOLDER }]);
        const before = await harness.storedOffers();
        await duplicateEndsRun(
          harness,
          (tx) =>
            port.insertImportedOffer(
              901,
              { ...fields, provider_external_id: 'ext-1' },
              tx,
            ),
          (tx) => port.insertImportedOffer(902, fields, tx),
        );
        expect(await harness.storedOffers()).toStrictEqual(before);
      });
    });

    describe('listSyncCatalogue', () => {
      it('answers every Involve programme that is not disabled, pending review or rejected, with only the sync fields', async () => {
        const full = {
          offer_id: 1,
          merchant_id: 11,
          offer_name: 'Live',
          preview_url: 'https://p.example/1',
          tracking_link: 'https://t.example/1',
          provider_offer_id: 101,
          provider_merchant_id: 111,
          partner_availability: 'unavailable',
          status: 'approved',
          disabled: false,
          currency: 'THB',
        };
        await harness.seedOffers([
          { id: A, source: 'involve', ...full },
          {
            id: B,
            offer_id: 2,
            merchant_id: 12,
            offer_name: 'No source, no status',
          },
          {
            id: C,
            source: null,
            offer_id: 3,
            merchant_id: 13,
            offer_name: 'Null source',
          },
          {
            id: D,
            source: 'involve',
            offer_id: 4,
            merchant_id: 14,
            offer_name: 'Disabled',
            disabled: true,
          },
          {
            id: E,
            source: 'involve',
            offer_id: 5,
            merchant_id: 15,
            offer_name: 'Pending',
            status: 'pending_review',
          },
          {
            id: F,
            source: 'involve',
            offer_id: 6,
            merchant_id: 16,
            offer_name: 'Rejected',
            status: 'rejected',
          },
          {
            id: G,
            source: 'optimise',
            offer_id: 7,
            merchant_id: 17,
            offer_name: 'Optimise',
          },
        ]);
        expect(plainList(await port.listSyncCatalogue())).toStrictEqual([
          {
            _id: A,
            offer_id: 1,
            merchant_id: 11,
            offer_name: 'Live',
            preview_url: 'https://p.example/1',
            tracking_link: 'https://t.example/1',
            provider_offer_id: 101,
            provider_merchant_id: 111,
            partner_availability: 'unavailable',
          },
          {
            _id: B,
            offer_id: 2,
            merchant_id: 12,
            offer_name: 'No source, no status',
          },
          { _id: C, offer_id: 3, merchant_id: 13, offer_name: 'Null source' },
        ]);
      });

      it('answers an empty list for an empty catalogue', async () => {
        await expect(port.listSyncCatalogue()).resolves.toStrictEqual([]);
      });
    });

    describe('manualFeePercent', () => {
      it('is undefined while the switch is off, even with a fee row', async () => {
        await harness.seedFeeRates([{ id: A, system: 20 }]);
        await expect(port.manualFeePercent()).resolves.toBeUndefined();
      });

      it("is Fee Structure's system percent while the switch is on", async () => {
        process.env[FEE_SWITCH] = '1';
        await harness.seedFeeRates([{ id: A, system: 20 }]);
        await expect(port.manualFeePercent()).resolves.toBe(20);
      });

      it("falls back to the member-rate rule's 30 when no fee row is stored", async () => {
        process.env[FEE_SWITCH] = '1';
        await expect(port.manualFeePercent()).resolves.toBe(30);
      });

      it('fails closed: a store that cannot be read answers undefined and never throws', async () => {
        process.env[FEE_SWITCH] = '1';
        await expect(
          harness.brokenPort().manualFeePercent(),
        ).resolves.toBeUndefined();
      });
    });

    describe('relinkTrackingIdentity', () => {
      it('sets the fields on the programme with that id only, of any network', async () => {
        await harness.seedOffers([
          {
            id: A,
            source: 'optimise',
            offer_id: 1,
            merchant_id: 1,
            offer_name: 'Target',
            tracking_link: 'old',
          },
          {
            id: B,
            source: 'involve',
            offer_id: 1,
            merchant_id: 1,
            offer_name: 'Other',
            tracking_link: 'old',
          },
        ]);
        await expect(
          port.relinkTrackingIdentity(
            A,
            { tracking_link: 'new-a', provider_offer_id: 77 },
            null,
          ),
        ).resolves.toBeUndefined();
        expect(await harness.storedOffers()).toStrictEqual([
          {
            _id: A,
            source: 'optimise',
            offer_id: 1,
            merchant_id: 1,
            offer_name: 'Target',
            tracking_link: 'new-a',
            provider_offer_id: 77,
          },
          {
            _id: B,
            source: 'involve',
            offer_id: 1,
            merchant_id: 1,
            offer_name: 'Other',
            tracking_link: 'old',
          },
        ]);
      });

      it('takes the id as a read answered it', async () => {
        await harness.seedOffers([
          {
            id: A,
            source: 'involve',
            offer_id: 1,
            merchant_id: 1,
            offer_name: 'Target',
            tracking_link: 'old',
          },
          {
            id: B,
            source: 'involve',
            offer_id: 2,
            merchant_id: 1,
            offer_name: 'Other',
            tracking_link: 'old',
          },
        ]);
        const read = await port.readRefreshProgramme(2, '_id');
        await port.relinkTrackingIdentity(
          read!._id,
          { tracking_link: 'new-b' },
          null,
        );
        expect(
          (await harness.storedOffers()).map((row) => row.tracking_link),
        ).toStrictEqual(['old', 'new-b']);
      });

      it('leaves the store unchanged when the relink row id is absent', async () => {
        await harness.seedOffers([{ id: A, offer_id: 1, offer_name: 'Kept' }]);
        const before = await harness.storedOffers();
        await port.relinkTrackingIdentity(B, { tracking_link: 'new-b' }, null);
        expect(await harness.storedOffers()).toStrictEqual(before);
      });

      it('rolls back with an aborted run, and stays with a committed one', async () => {
        await harness.seedOffers([
          {
            id: A,
            source: 'involve',
            offer_id: 1,
            merchant_id: 1,
            offer_name: 'R',
            tracking_link: 'old',
          },
        ]);
        const rowId = (await port.findImportedOffer(1))!._id;
        await abortedRun(harness, (tx) =>
          port.relinkTrackingIdentity(rowId, { tracking_link: 'aborted' }, tx),
        );
        expect((await harness.storedOffers())[0].tracking_link).toBe('old');
        await harness.run((tx) =>
          port.relinkTrackingIdentity(rowId, { tracking_link: 'kept' }, tx),
        );
        expect((await harness.storedOffers())[0].tracking_link).toBe('kept');
      });

      it("outside a run a unique key refusal rejects with the store's own error and changes nothing", async () => {
        await harness.seedOffers([
          { id: A, ...IDENTITY_HOLDER },
          {
            id: B,
            source: 'involve',
            offer_id: 5,
            merchant_id: 2,
            offer_name: 'B',
          },
        ]);
        const rows = await harness.storedOffers();
        await rawDuplicate(
          harness,
          port.relinkTrackingIdentity(
            B,
            { provider_external_id: 'ext-1' },
            null,
          ),
        );
        expect(await harness.storedOffers()).toStrictEqual(rows);
      });

      it('inside a run a unique key refusal rejects with DuplicateKeyError and nothing commits', async () => {
        await harness.seedOffers([
          { id: A, ...IDENTITY_HOLDER },
          {
            id: B,
            source: 'involve',
            offer_id: 5,
            merchant_id: 2,
            offer_name: 'B',
          },
        ]);
        const rows = await harness.storedOffers();
        await duplicateEndsRun(
          harness,
          (tx) =>
            port.relinkTrackingIdentity(
              B,
              { provider_external_id: 'ext-1' },
              tx,
            ),
          (tx) =>
            port.relinkTrackingIdentity(B, { tracking_link: 'moved' }, tx),
        );
        expect(await harness.storedOffers()).toStrictEqual(rows);
      });
    });

    describe('readClaimedProgramme', () => {
      it('reads the programme whose source is explicitly null', async () => {
        await harness.seedOffers([
          { id: A, source: null, offer_id: 1, offer_name: 'Legacy' },
        ]);
        expect(plain(await port.readClaimedProgramme(1, SELECT))).toStrictEqual(
          {
            _id: A,
            offer_name: 'Legacy',
          },
        );
      });

      it('reads the Involve programme by offer id or provider offer id, with only the fields named', async () => {
        await harness.seedOffers([
          {
            id: A,
            source: 'involve',
            offer_id: 1,
            merchant_id: 1,
            offer_name: 'By id',
            currency: 'THB',
            max_cap: 50,
          },
          {
            id: B,
            offer_id: 2,
            provider_offer_id: 20,
            merchant_id: 2,
            offer_name: 'By provider',
            currency: 'USD',
          },
        ]);
        expect(plain(await port.readClaimedProgramme(1, SELECT))).toStrictEqual(
          {
            _id: A,
            offer_name: 'By id',
            currency: 'THB',
            max_cap: 50,
          },
        );
        expect(
          plain(await port.readClaimedProgramme(20, SELECT)),
        ).toStrictEqual({
          _id: B,
          offer_name: 'By provider',
          currency: 'USD',
        });
      });

      it("answers null for another network's programme and for no programme", async () => {
        await harness.seedOffers([
          {
            id: A,
            source: 'impact',
            offer_id: 1,
            provider_offer_id: 2,
            merchant_id: 1,
            offer_name: 'Impact',
          },
        ]);
        await expect(port.readClaimedProgramme(1, SELECT)).resolves.toBeNull();
        await expect(port.readClaimedProgramme(2, SELECT)).resolves.toBeNull();
        await expect(port.readClaimedProgramme(3, SELECT)).resolves.toBeNull();
      });

      it("with a token it reads inside the run, and sees the run's own write", async () => {
        await harness.seedOffers([
          {
            id: A,
            source: 'involve',
            offer_id: 1,
            merchant_id: 1,
            offer_name: 'Before',
          },
        ]);
        const seen = await harness.run(async (tx) => {
          await port.writeClaimedProgramme(
            1,
            null,
            { offer_name: 'Inside' },
            tx,
          );
          return plain(await port.readClaimedProgramme(1, SELECT, tx));
        });
        expect(seen).toStrictEqual({ _id: A, offer_name: 'Inside' });
      });
    });

    describe('writeClaimedProgramme', () => {
      it('leaves both rows unchanged when the supplied id belongs to another offer', async () => {
        await harness.seedOffers([
          { id: A, source: 'involve', offer_id: 5, currency: 'THB' },
          {
            id: B,
            source: 'involve',
            offer_id: 6,
            provider_offer_id: 7,
            currency: 'THB',
          },
        ]);
        const before = await harness.storedOffers();
        await port.writeClaimedProgramme(5, B, { currency: 'USD' }, null);
        expect(await harness.storedOffers()).toStrictEqual(before);
      });

      it('updates a claimed programme whose source is explicitly null', async () => {
        await harness.seedOffers([
          {
            id: A,
            source: null,
            offer_id: 9,
            provider_offer_id: 5,
            currency: 'THB',
          },
        ]);
        const before = await harness.storedOffers();
        await port.writeClaimedProgramme(5, A, { currency: 'USD' }, null);
        expect(await harness.storedOffers()).toStrictEqual([
          { ...before[0], currency: 'USD' },
        ]);
      });

      it('with a row id, writes only that row when two programmes match by either id', async () => {
        await harness.seedOffers([
          {
            id: A,
            source: 'involve',
            offer_id: 5,
            merchant_id: 1,
            offer_name: 'By offer id',
          },
          {
            id: B,
            source: 'involve',
            offer_id: 9,
            provider_offer_id: 5,
            merchant_id: 1,
            offer_name: 'By provider id',
          },
        ]);
        const rows = await harness.storedOffers();
        const second = (await port.readRefreshProgramme(9, '_id'))!._id;
        await port.writeClaimedProgramme(5, second, { currency: 'USD' }, null);
        expect(await harness.storedOffers()).toStrictEqual([
          rows[0],
          { ...rows[1], currency: 'USD' },
        ]);
      });

      it('without a row id, writes the one programme that matches', async () => {
        await harness.seedOffers([
          {
            id: A,
            offer_id: 9,
            provider_offer_id: 5,
            merchant_id: 1,
            offer_name: 'Claimed',
          },
          {
            id: B,
            source: 'involve',
            offer_id: 6,
            merchant_id: 1,
            offer_name: 'Other',
          },
        ]);
        const rows = await harness.storedOffers();
        await port.writeClaimedProgramme(5, null, { currency: 'USD' }, null);
        await port.writeClaimedProgramme(5, undefined, { max_cap: 10 }, null);
        expect(await harness.storedOffers()).toStrictEqual([
          { ...rows[0], currency: 'USD', max_cap: 10 },
          rows[1],
        ]);
      });

      it("writes nothing on another network's programme, even given its id, and never inserts", async () => {
        await harness.seedOffers([
          {
            id: A,
            source: 'optimise',
            offer_id: 5,
            merchant_id: 1,
            offer_name: 'Optimise',
          },
        ]);
        const rows = await harness.storedOffers();
        await port.writeClaimedProgramme(5, A, { currency: 'USD' }, null);
        await port.writeClaimedProgramme(5, null, { currency: 'USD' }, null);
        await port.writeClaimedProgramme(77, null, { currency: 'USD' }, null);
        expect(await harness.storedOffers()).toStrictEqual(rows);
      });

      it('rolls back with an aborted run', async () => {
        await harness.seedOffers([
          {
            id: A,
            source: 'involve',
            offer_id: 5,
            merchant_id: 1,
            offer_name: 'Claimed',
            currency: 'THB',
          },
        ]);
        const rows = await harness.storedOffers();
        await abortedRun(harness, (tx) =>
          port.writeClaimedProgramme(5, null, { currency: 'USD' }, tx),
        );
        expect(await harness.storedOffers()).toStrictEqual(rows);
      });

      it("outside a run a unique key refusal rejects with the store's own error and changes nothing", async () => {
        await harness.seedOffers([
          { id: A, ...IDENTITY_HOLDER },
          {
            id: B,
            source: 'involve',
            offer_id: 5,
            merchant_id: 2,
            offer_name: 'B',
          },
        ]);
        const rows = await harness.storedOffers();
        await rawDuplicate(
          harness,
          port.writeClaimedProgramme(
            5,
            null,
            { provider_external_id: 'ext-1' },
            null,
          ),
        );
        expect(await harness.storedOffers()).toStrictEqual(rows);
      });

      it('inside a run a unique key refusal rejects with DuplicateKeyError and nothing commits', async () => {
        await harness.seedOffers([
          { id: A, ...IDENTITY_HOLDER },
          {
            id: B,
            source: 'involve',
            offer_id: 5,
            merchant_id: 2,
            offer_name: 'B',
          },
        ]);
        const rows = await harness.storedOffers();
        await duplicateEndsRun(
          harness,
          (tx) =>
            port.writeClaimedProgramme(
              5,
              null,
              { provider_external_id: 'ext-1' },
              tx,
            ),
          (tx) => port.writeClaimedProgramme(5, null, { currency: 'USD' }, tx),
        );
        expect(await harness.storedOffers()).toStrictEqual(rows);
      });
    });

    describe('readRefreshProgramme', () => {
      it('reads both missing and explicit-null legacy sources', async () => {
        await harness.seedOffers([
          { id: A, offer_id: 1, offer_name: 'Missing source' },
          { id: B, source: null, offer_id: 2, offer_name: 'Null source' },
        ]);
        expect(plain(await port.readRefreshProgramme(1, SELECT))).toStrictEqual(
          {
            _id: A,
            offer_name: 'Missing source',
          },
        );
        expect(plain(await port.readRefreshProgramme(2, SELECT))).toStrictEqual(
          {
            _id: B,
            offer_name: 'Null source',
          },
        );
      });

      it("sees the run's own refresh through its token and the old row after abort", async () => {
        await harness.seedOffers([
          { id: A, source: 'involve', offer_id: 1, offer_name: 'Before' },
        ]);
        let seen: StoredRow | null = null;
        let seenOutside: StoredRow | null = null;
        await abortedRun(harness, async (tx) => {
          await port.refreshProgramme(
            1,
            { $set: { offer_name: 'Inside' } },
            false,
            tx,
          );
          seen = plain(await port.readRefreshProgramme(1, SELECT, tx));
          // Before the run commits, a read without its token still sees the old row.
          seenOutside = plain(await port.readRefreshProgramme(1, SELECT));
        });
        expect(seen).toStrictEqual({ _id: A, offer_name: 'Inside' });
        expect(seenOutside).toStrictEqual({ _id: A, offer_name: 'Before' });
        expect(plain(await port.readRefreshProgramme(1, SELECT))).toStrictEqual(
          {
            _id: A,
            offer_name: 'Before',
          },
        );
      });

      it('reads the Involve programme by offer id only, with only the fields named', async () => {
        await harness.seedOffers([
          {
            id: A,
            source: 'involve',
            offer_id: 1,
            merchant_id: 1,
            offer_name: 'One',
            currency: 'THB',
          },
          {
            id: B,
            source: 'involve',
            offer_id: 9,
            provider_offer_id: 2,
            merchant_id: 1,
            offer_name: 'Provider',
          },
          {
            id: C,
            source: 'optimise',
            offer_id: 3,
            merchant_id: 1,
            offer_name: 'Optimise',
          },
        ]);
        expect(plain(await port.readRefreshProgramme(1, SELECT))).toStrictEqual(
          {
            _id: A,
            offer_name: 'One',
            currency: 'THB',
          },
        );
        await expect(port.readRefreshProgramme(2, SELECT)).resolves.toBeNull();
        await expect(port.readRefreshProgramme(3, SELECT)).resolves.toBeNull();
      });
    });

    it.each(['readClaimedProgramme', 'readRefreshProgramme'] as const)(
      '%s returns the requested commercial fields and omits them from an ID-only read',
      async (method) => {
        await harness.seedOffers([
          { id: A, ...COMMERCIAL_FIELDS, merchant_id: 2 },
        ]);
        expect(plain(await port[method](1, COMMERCIAL_SELECT))).toStrictEqual({
          _id: A,
          ...COMMERCIAL_FIELDS,
        });
        expect(plain(await port[method](1, '_id'))).toStrictEqual({ _id: A });
      },
    );

    describe('refreshProgramme', () => {
      const update = {
        $set: { offer_name: 'Fresh', currency: 'USD' },
        $setOnInsert: {
          status: 'pending_review',
          disabled: true,
          merchant_id: 42,
        },
      };

      it('commits refreshes of missing and null sources without inserting or touching another network', async () => {
        await harness.seedOffers([
          {
            id: A,
            source: 'optimise',
            offer_id: 1,
            offer_name: 'Other network',
          },
          { id: B, offer_id: 1, offer_name: 'Missing source' },
          { id: C, source: null, offer_id: 2, offer_name: 'Null source' },
        ]);
        const before = await harness.storedOffers();
        await harness.run(async (tx) => {
          for (const offerId of [1, 2]) {
            await expect(
              port.refreshProgramme(offerId, update, true, tx),
            ).resolves.toStrictEqual({
              insertedId: null,
            });
          }
        });
        expect(await harness.storedOffers()).toStrictEqual([
          before[0],
          { ...before[1], ...update.$set },
          { ...before[2], ...update.$set },
        ]);
      });

      it('sets the $set fields on a stored programme, leaves the insert-only ones and inserts nothing', async () => {
        await harness.seedOffers([
          {
            id: A,
            source: 'involve',
            offer_id: 1,
            merchant_id: 1,
            offer_name: 'Old',
            status: 'approved',
            disabled: false,
          },
        ]);
        await expect(
          port.refreshProgramme(1, update, true, null),
        ).resolves.toStrictEqual({ insertedId: null });
        expect(await harness.storedOffers()).toStrictEqual([
          {
            _id: A,
            source: 'involve',
            offer_id: 1,
            merchant_id: 1,
            offer_name: 'Fresh',
            status: 'approved',
            disabled: false,
            currency: 'USD',
          },
        ]);
      });

      it('inserts an absent programme when told to, and answers its id', async () => {
        const answer = await port.refreshProgramme(1, update, true, null);
        const rows = await harness.storedOffers();
        expect(rows).toHaveLength(1);
        expect(answer).toStrictEqual({ insertedId: rows[0]._id });
        expect(
          pick(rows[0], [
            'offer_id',
            'offer_name',
            'currency',
            'status',
            'disabled',
            'merchant_id',
          ]),
        ).toStrictEqual({
          offer_id: 1,
          offer_name: 'Fresh',
          currency: 'USD',
          status: 'pending_review',
          disabled: true,
          merchant_id: 42,
        });
      });

      it('inserts nothing for an absent programme when not told to', async () => {
        await expect(
          port.refreshProgramme(1, update, false, null),
        ).resolves.toStrictEqual({ insertedId: null });
        expect(await harness.storedOffers()).toStrictEqual([]);
      });

      it("leaves another network's programme of that offer id alone", async () => {
        await harness.seedOffers([
          {
            id: A,
            source: 'optimise',
            offer_id: 1,
            merchant_id: 1,
            offer_name: 'Optimise',
          },
        ]);
        await port.refreshProgramme(1, update, false, null);
        expect(await harness.storedOffers()).toStrictEqual([
          {
            _id: A,
            source: 'optimise',
            offer_id: 1,
            merchant_id: 1,
            offer_name: 'Optimise',
          },
        ]);
        const answer = await port.refreshProgramme(1, update, true, null);
        expect(answer.insertedId).not.toBeNull();
        expect(await harness.storedOffers()).toHaveLength(2);
      });

      it('rolls back with an aborted run', async () => {
        await harness.seedOffers([
          {
            id: A,
            source: 'involve',
            offer_id: 1,
            merchant_id: 1,
            offer_name: 'Old',
          },
        ]);
        const rows = await harness.storedOffers();
        await abortedRun(harness, async (tx) => {
          await port.refreshProgramme(1, update, true, tx);
          await port.refreshProgramme(2, update, true, tx);
        });
        expect(await harness.storedOffers()).toStrictEqual(rows);
      });

      it("outside a run a unique key refusal rejects with the store's own error and stores nothing", async () => {
        await harness.seedOffers([
          {
            id: A,
            source: 'involve',
            offer_id: 900,
            merchant_id: 1,
            offer_name: 'Holder',
            provider_external_id: 'ext-1',
          },
        ]);
        const rows = await harness.storedOffers();
        await rawDuplicate(
          harness,
          port.refreshProgramme(
            901,
            {
              $set: {
                source: 'involve',
                offer_name: 'New',
                provider_external_id: 'ext-1',
              },
            },
            true,
            null,
          ),
        );
        expect(await harness.storedOffers()).toStrictEqual(rows);
      });

      it('inside a run a unique key refusal rejects with DuplicateKeyError and nothing commits', async () => {
        await harness.seedOffers([{ id: A, ...IDENTITY_HOLDER }]);
        const rows = await harness.storedOffers();
        await duplicateEndsRun(
          harness,
          (tx) =>
            port.refreshProgramme(
              901,
              {
                $set: {
                  source: 'involve',
                  offer_name: 'New',
                  provider_external_id: 'ext-1',
                },
              },
              true,
              tx,
            ),
          (tx) => port.refreshProgramme(1, update, true, tx),
        );
        expect(await harness.storedOffers()).toStrictEqual(rows);
      });
    });

    describe('listTrackedLiveProgrammes', () => {
      it('answers every live Involve programme whose tracking link is text, with only the hop fields', async () => {
        const link = 'https://t.example/hop';
        await harness.seedOffers([
          {
            id: A,
            source: 'involve',
            offer_id: 1,
            merchant_id: 1,
            offer_name: 'Live',
            offer_name_display: 'Live TH',
            tracking_link: link,
            status: 'approved',
            partner_availability: 'available',
            cashback_allowed: true,
            currency: 'THB',
          },
          {
            id: B,
            offer_id: 2,
            merchant_id: 1,
            offer_name: 'No source',
            tracking_link: link,
          },
          {
            id: C,
            source: 'involve',
            offer_id: 3,
            merchant_id: 1,
            offer_name: 'No link',
          },
          {
            id: D,
            source: 'involve',
            offer_id: 4,
            merchant_id: 1,
            offer_name: 'Number link',
            tracking_link: 4,
          },
          {
            id: E,
            source: 'involve',
            offer_id: 5,
            merchant_id: 1,
            offer_name: 'Unavailable',
            tracking_link: link,
            partner_availability: 'unavailable',
          },
          {
            id: F,
            source: 'involve',
            offer_id: 6,
            merchant_id: 1,
            offer_name: 'No cashback',
            tracking_link: link,
            cashback_allowed: false,
          },
          {
            id: G,
            source: 'involve',
            offer_id: 7,
            merchant_id: 1,
            offer_name: 'Disabled',
            tracking_link: link,
            disabled: true,
          },
          {
            id: H,
            source: 'involve',
            offer_id: 8,
            merchant_id: 1,
            offer_name: 'Pending',
            tracking_link: link,
            status: 'pending_review',
          },
          {
            id: I,
            source: 'impact',
            offer_id: 9,
            merchant_id: 1,
            offer_name: 'Impact',
            tracking_link: link,
          },
          {
            id: J,
            source: 'involve',
            offer_id: 10,
            tracking_link: link,
            status: 'rejected',
          },
        ]);
        expect(plainList(await port.listTrackedLiveProgrammes())).toStrictEqual(
          [
            {
              _id: A,
              offer_id: 1,
              offer_name: 'Live',
              offer_name_display: 'Live TH',
              tracking_link: link,
            },
            {
              _id: B,
              offer_id: 2,
              offer_name: 'No source',
              tracking_link: link,
            },
          ],
        );
      });

      it('includes a live tracked programme whose source is explicitly null', async () => {
        const link = 'https://t.example/legacy';
        await harness.seedOffers([
          { id: K, source: null, offer_id: 11, tracking_link: link },
        ]);
        expect(plainList(await port.listTrackedLiveProgrammes())).toStrictEqual(
          [{ _id: K, offer_id: 11, tracking_link: link }],
        );
      });
    });

    describe('a caught duplicate in a run', () => {
      const duplicateIdentity = { provider_external_id: 'ext-1' };
      const calls: Array<
        [
          string,
          (
            p: InvolveCatalogueSyncPort,
            tx: TransactionToken,
          ) => Promise<unknown>,
        ]
      > = [
        [
          'insertImportedOffer',
          (p, tx) =>
            p.insertImportedOffer(
              901,
              {
                source: 'involve',
                offer_name: 'Duplicate',
                merchant_id: 1,
                ...duplicateIdentity,
              },
              tx,
            ),
        ],
        [
          'relinkTrackingIdentity',
          (p, tx) => p.relinkTrackingIdentity(B, duplicateIdentity, tx),
        ],
        [
          'writeClaimedProgramme',
          (p, tx) => p.writeClaimedProgramme(5, B, duplicateIdentity, tx),
        ],
        [
          'refreshProgramme',
          (p, tx) =>
            p.refreshProgramme(5, { $set: duplicateIdentity }, false, tx),
        ],
      ];

      it.each(calls)(
        '%s poisons the token and rolls back earlier writes after the callback returns',
        async (_method, refuse) => {
          await harness.seedOffers([
            { id: A, ...IDENTITY_HOLDER },
            { id: B, source: 'involve', offer_id: 5, offer_name: 'Before' },
          ]);
          const before = await harness.storedOffers();
          let attempts = 0;
          let duplicate: unknown;
          let reuseError: unknown;

          const result = harness.run(async (tx) => {
            attempts += 1;
            if (attempts > 1)
              throw new Error('The transaction retried a caught duplicate');
            await port.refreshProgramme(
              5,
              { $set: { offer_name: 'Earlier write' } },
              false,
              tx,
            );
            duplicate = await refuse(port, tx).catch((error: unknown) => error);
            reuseError = await port
              .readClaimedProgramme(5, SELECT, tx)
              .catch((error: unknown) => error);
            return 'callback returned';
          });

          await expect(result).rejects.toBeInstanceOf(DuplicateKeyError);
          expect(duplicate).toBeInstanceOf(DuplicateKeyError);
          expect(reuseError).toBe(duplicate);
          await expect(result).rejects.toBe(duplicate);
          expect(attempts).toBe(1);
          expect(await harness.storedOffers()).toStrictEqual(before);
        },
      );
    });

    describe('a store that refuses every command', () => {
      const calls: Array<
        [string, (p: InvolveCatalogueSyncPort) => Promise<unknown>]
      > = [
        ['findImportedOffer', (p) => p.findImportedOffer(1)],
        [
          'insertImportedOffer',
          (p) =>
            p.insertImportedOffer(1, { offer_name: 'x', merchant_id: 1 }, null),
        ],
        ['listSyncCatalogue', (p) => p.listSyncCatalogue()],
        [
          'relinkTrackingIdentity',
          (p) => p.relinkTrackingIdentity(A, { tracking_link: 'x' }, null),
        ],
        ['readClaimedProgramme', (p) => p.readClaimedProgramme(1, SELECT)],
        [
          'writeClaimedProgramme',
          (p) => p.writeClaimedProgramme(1, null, { currency: 'USD' }, null),
        ],
        ['readRefreshProgramme', (p) => p.readRefreshProgramme(1, SELECT)],
        [
          'refreshProgramme',
          (p) =>
            p.refreshProgramme(1, { $set: { offer_name: 'x' } }, true, null),
        ],
        ['listTrackedLiveProgrammes', (p) => p.listTrackedLiveProgrammes()],
      ];
      it.each(calls)(
        '%s rejects, and answers no null, empty list, exists or duplicate',
        async (_method, call) => {
          await expect(call(harness.brokenPort())).rejects.toThrow();
        },
      );
    });
  });
}
