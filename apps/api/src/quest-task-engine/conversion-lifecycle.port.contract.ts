import { Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import type {
  ConversionLifecyclePort,
  MerchantOrderClaimRow,
} from './conversion-lifecycle.port';
import type { MerchantOrderIdentity } from './merchant-order-claim';

/**
 * The contract every `ConversionLifecyclePort` adapter keeps (#6403 Part 9b,
 * PR B). It pins what the legacy lifecycle path relies on and a recording
 * cannot isolate: the stored types of the guarded read, the refusals of each
 * conditional write (each changes nothing), the insert-only first write and
 * the unique-key refusal of the unguarded one.
 *
 * Part 9b's remainder adds the journal path and the records both paths
 * share: the reads and the compare-and-set in a run, the transition and
 * outbox inserts and their unique-key refusals, the insert-once quarantine
 * record and merchant-order claim, and that every write in a run commits or
 * rolls back with it.
 */
/** The lifecycle's collections other than the conversions. */
export type JournalCollection =
  'transitions' | 'outbox' | 'quarantines' | 'claims';

export interface ConversionLifecycleContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): ConversionLifecyclePort;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): ConversionLifecyclePort;
  /** Empties the store. */
  reset(): Promise<void>;
  /** Stores these rows exactly as given (no casts), outside the port. */
  store(...rows: Array<Record<string, unknown>>): Promise<void>;
  /** Every stored row exactly as stored, read outside the port, by `_id`. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /**
   * Runs `fn` in one transaction and gives it the token: commits when `fn`
   * resolves; rolls back and rejects with `fn`'s error when it rejects.
   */
  run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T>;
  /** Stores these rows exactly as given in that collection, outside the port. */
  storeIn(
    collection: JournalCollection,
    ...rows: Array<Record<string, unknown>>
  ): Promise<void>;
  /** Every committed row of that collection exactly as stored, by `_id`. */
  storedIn(
    collection: JournalCollection,
  ): Promise<Array<Record<string, unknown>>>;
}

const LEGACY_ID = new Types.ObjectId('6550cd000000000000000001');
const PROVIDER_ID = new Types.ObjectId('6550cd000000000000000002');
const DECOY_ID = new Types.ObjectId('6550cd000000000000000003');
const DECOY_SOURCE_ID = new Types.ObjectId('6550cd000000000000000004');
const DECOY_PCID_ID = new Types.ObjectId('6550cd000000000000000005');
const PURCHASED = new Date('2026-07-17T01:00:00.000Z');
const STAMPED = new Date('2026-07-18T02:00:00.000Z');
const LEGACY_KEY = { conversion_id: 9001 };
const PROVIDER_KEY = {
  source: 'tiktok',
  provider_account: 'acct-a',
  provider_conversion_id: 'P-1',
};

/** A pre-provider Involve row: payout stored as text, one undeclared field. */
function legacyRow(overrides: Record<string, unknown> = {}) {
  return {
    _id: LEGACY_ID,
    conversion_id: 9001,
    source: 'involve',
    offer_id: 10,
    merchant_id: 20,
    offer_name: 'Shop',
    aff_sub1: 'user_id:68bf99fed9667685c1637607',
    conversion_status: 'pending',
    payout: '40',
    datetime_conversion: PURCHASED,
    createdAt: STAMPED,
    updatedAt: STAMPED,
    legacy_note: 'not in the schema',
    ...overrides,
  };
}

function providerRow(overrides: Record<string, unknown> = {}) {
  return {
    _id: PROVIDER_ID,
    ...PROVIDER_KEY,
    conversion_id: 7001,
    offer_id: 11,
    merchant_id: 21,
    user_id: new Types.ObjectId('68bf99fed9667685c1637607'),
    conversion_status: 'approved',
    payout: 12,
    datetime_conversion: PURCHASED,
    createdAt: STAMPED,
    updatedAt: STAMPED,
    ...overrides,
  };
}

/** Same provider conversion id, another provider account. */
function decoyRow() {
  return providerRow({
    _id: DECOY_ID,
    provider_account: 'acct-b',
    conversion_id: 7002,
  });
}

/**
 * One decoy for each field of the provider key: it differs from
 * `providerRow()` in that field only (and in its `conversion_id`), so every
 * other condition a write names accepts it. A write that ignores one key field
 * lands on, or reads, a decoy. Store these before the target.
 */
function providerKeyDecoys() {
  return [
    decoyRow(),
    providerRow({
      _id: DECOY_SOURCE_ID,
      source: 'impact',
      conversion_id: 7003,
    }),
    providerRow({
      _id: DECOY_PCID_ID,
      provider_conversion_id: 'P-2',
      conversion_id: 7004,
    }),
  ];
}

/** `legacyRow()` under another legacy key: same status, payout and clock. */
function legacyDecoyRow() {
  return legacyRow({ _id: DECOY_ID, conversion_id: 9002 });
}

/** A row stored without a field the schema defaults (as `h.store` stores it). */
function bareRow() {
  return {
    _id: LEGACY_ID,
    conversion_id: 9001,
    offer_id: 10,
    merchant_id: 20,
    offer_name: 'Shop',
    conversion_status: 'pending',
    payout: 40,
    datetime_conversion: PURCHASED,
    createdAt: STAMPED,
    updatedAt: STAMPED,
  };
}

/** What a cast read of `bareRow()` adds: the schema's defaults. */
const SCHEMA_DEFAULTS = {
  source: 'involve',
  provider_account: 'default',
  currency: 'THB',
  base_payout: 0,
  bonus_payout: 0,
  flagged: false,
  lifecycle_transition_version: 0,
  quest_synthetic_reward: false,
};

/** The Involve row's provider tuple, written beside its legacy key. */
const INVOLVE_IDENTITY = {
  provider_account: 'involve-th',
  provider_conversion_id: '9001',
};
/** An Involve first write's immutable fields (the service's bundle). */
const INVOLVE_IMMUTABLE = {
  source: 'involve',
  ...INVOLVE_IDENTITY,
  offer_id: 10,
  merchant_id: 20,
};

/** Every field the guard reads, as the guarded write would name them. */
const WRITTEN = ['conversion_status', 'payout', 'offer_name'] as const;

/** `row` without these fields, as `h.store` stores it (never as null). */
function without(
  row: Record<string, unknown>,
  ...fields: string[]
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(row).filter(([field]) => !fields.includes(field)),
  );
}

async function storedById(
  h: ConversionLifecycleContractHarness,
  id: Types.ObjectId,
) {
  return (await h.stored()).find((row) =>
    (row._id as Types.ObjectId).equals(id),
  );
}

const MERCHANT_ROW_ID = new Types.ObjectId('6550cd000000000000000011');
const MERCHANT_DECOY_ID = new Types.ObjectId('6550cd000000000000000012');
const OCCURRED = new Date('2026-07-19T03:00:00.000Z');

/** A provider row whose lifecycle stands at version 2. */
function journalRow(overrides: Record<string, unknown> = {}) {
  return providerRow({
    lifecycle_transition_version: 2,
    lifecycle_payload_hash: 'hash-2',
    ...overrides,
  });
}

/** One transition row, valid for the schema, at this version. */
function transitionRow(
  version: number,
  overrides: Record<string, unknown> = {},
) {
  return {
    transition_id: `conversion:tiktok:acct-a:P-1:transition:v${version}`,
    ...PROVIDER_KEY,
    transition_version: version,
    to_status: 'approved',
    event_type: 'approved',
    occurred_at: OCCURRED,
    ordering_key: `${OCCURRED.toISOString()}:hash-${version}`,
    payload_hash: `hash-${version}`,
    current: { conversion_status: 'approved', payout: 12 },
    quarantined: false,
    ...overrides,
  };
}

/** The outbox event of `transitionRow(version)`. */
function outboxRow(version: number, overrides: Record<string, unknown> = {}) {
  return {
    source_type: 'affiliate_conversion',
    source_event_id: `conversion:tiktok:acct-a:P-1:transition:v${version}`,
    aggregate_id: 'tiktok:acct-a:P-1',
    event_type: 'approved',
    transition_version: version,
    occurred_at: OCCURRED,
    payload: { transition_version: version },
    status: 'pending',
    attempts: 0,
    available_at: OCCURRED,
    ...overrides,
  };
}

/** One quarantine record under this key, valid for the schema. */
function quarantineRow(key: string, overrides: Record<string, unknown> = {}) {
  return {
    ambiguity_key: key,
    ...PROVIDER_KEY,
    reason: 'provider_order_ambiguous',
    observed_high_water_version: 2,
    payload: { conversion_status: 'approved' },
    status: 'pending',
    ...overrides,
  };
}

/** One merchant-order claim for this claim id and owner. */
function claimRow(
  claimId: string,
  canonicalIdentity: string,
  overrides: Partial<MerchantOrderClaimRow> = {},
): MerchantOrderClaimRow {
  return {
    _id: claimId,
    canonical_identity: canonicalIdentity,
    merchant_id: 20,
    ...PROVIDER_KEY,
    created_at: STAMPED,
    ...overrides,
  };
}

/** A whole-order identity: the order number in `adv_sub2`. */
const ORDER_IDENTITY: MerchantOrderIdentity = {
  merchantId: 20,
  normalizedOrderId: 'ORDER-1',
  lineItemKey: null,
  strategy: 'adv_sub2',
};

/** A row that holds `ORDER_IDENTITY`'s order. */
function orderRow(overrides: Record<string, unknown> = {}) {
  return providerRow({
    _id: MERCHANT_ROW_ID,
    provider_conversion_id: 'P-9',
    conversion_id: 7009,
    merchant_id: 20,
    adv_sub2: 'ORDER-1',
    ...overrides,
  });
}

/** Resolves to the rejection's error, or fails when `promise` resolves. */
async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: unknown) => error,
  );
}

/** A store's unique-key refusal: MongoDB's code 11000. */
function expectUniqueKeyRefusal(error: unknown) {
  expect((error as { code?: unknown } | null)?.code).toBe(11000);
}

class RunFailed extends Error {}

export function describeConversionLifecyclePortContract(
  name: string,
  harness: () => ConversionLifecycleContractHarness,
): void {
  describe(`${name}: ConversionLifecyclePort contract`, () => {
    let h: ConversionLifecycleContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('findLegacyConversion reads the row by its legacy key as the schema casts it, as a plain row of declared fields', async () => {
      await h.store(legacyRow(), providerRow());

      const row = await h.port().findLegacyConversion(LEGACY_KEY);

      expectPlainRow(row);
      expect(row).toMatchObject({
        _id: LEGACY_ID,
        conversion_id: 9001,
        conversion_status: 'pending',
        payout: 40,
        datetime_conversion: PURCHASED,
        updatedAt: STAMPED,
      });
      expect(row).not.toHaveProperty('legacy_note');
    });

    it('findLegacyConversion matches the legacy key, so another legacy key never answers for it', async () => {
      await h.store(legacyDecoyRow());

      const onlyDecoy = await h.port().findLegacyConversion(LEGACY_KEY);

      expect(onlyDecoy).toBeNull();

      await h.store(legacyRow());

      const row = await h.port().findLegacyConversion(LEGACY_KEY);

      expect(row?._id).toEqual(LEGACY_ID);
      expect(row).toMatchObject({ conversion_id: 9001 });
    });

    it('findLegacyConversion matches the provider key on every field and answers null when none matches', async () => {
      await h.store(decoyRow(), providerRow());

      const row = await h.port().findLegacyConversion(PROVIDER_KEY);
      const none = await h.port().findLegacyConversion({
        ...PROVIDER_KEY,
        provider_account: 'acct-c',
      });

      const otherSource = await h
        .port()
        .findLegacyConversion({ ...PROVIDER_KEY, source: 'impact' });
      const otherId = await h.port().findLegacyConversion({
        ...PROVIDER_KEY,
        provider_conversion_id: 'P-2',
      });

      expect(row?._id).toEqual(PROVIDER_ID);
      expect(none).toBeNull();
      expect(otherSource).toBeNull();
      expect(otherId).toBeNull();
    });

    it('findLegacyConversion and findLegacyConversionAsStored carry the schema defaults for fields the row does not store, and stored keeps them missing', async () => {
      await h.store(bareRow());

      const cast = await h.port().findLegacyConversion(LEGACY_KEY);
      const read = await h.port().findLegacyConversionAsStored(LEGACY_KEY);

      expect(cast).toEqual(expect.objectContaining(SCHEMA_DEFAULTS));
      expect(read?.row).toEqual(expect.objectContaining(SCHEMA_DEFAULTS));
      expect(read?.stored).toEqual(bareRow());
      for (const field of Object.keys(SCHEMA_DEFAULTS)) {
        expect(read?.stored).not.toHaveProperty(field);
      }
    });

    it('findLegacyConversionAsStored answers the row uncast beside the same row cast', async () => {
      await h.store(legacyRow());

      const read = await h.port().findLegacyConversionAsStored(LEGACY_KEY);
      const none = await h
        .port()
        .findLegacyConversionAsStored({ conversion_id: 1 });

      expectPlainRow(read?.stored);
      expectPlainRow(read?.row);
      expect(read?.stored).toEqual(legacyRow());
      expect(read?.row).toMatchObject({ _id: LEGACY_ID, payout: 40 });
      expect(read?.row).not.toHaveProperty('legacy_note');
      expect(none).toBeNull();
    });

    it('findLegacyConversionAsStored matches the provider key on every field: rows that differ in one field of it are never answered', async () => {
      await h.store(...providerKeyDecoys());

      const onlyDecoys = await h
        .port()
        .findLegacyConversionAsStored(PROVIDER_KEY);

      expect(onlyDecoys).toBeNull();

      await h.store(providerRow());

      const read = await h.port().findLegacyConversionAsStored(PROVIDER_KEY);

      expectPlainRow(read?.stored);
      expectPlainRow(read?.row);
      expect(read?.stored).toEqual(providerRow());
      expect(read?.row).toMatchObject({
        _id: PROVIDER_ID,
        ...PROVIDER_KEY,
        conversion_id: 7001,
      });
    });

    it('legacyConversionMatchesGuard is true only for the keyed row still matching the guard', async () => {
      await h.store(decoyRow(), providerRow());
      const port = h.port();

      expect(
        await port.legacyConversionMatchesGuard(PROVIDER_KEY, {
          conversion_status: 'approved',
        }),
      ).toBe(true);
      expect(
        await port.legacyConversionMatchesGuard(PROVIDER_KEY, {
          conversion_status: 'pending',
        }),
      ).toBe(false);
      expect(
        await port.legacyConversionMatchesGuard(
          { ...PROVIDER_KEY, provider_account: 'acct-c' },
          { conversion_status: 'approved' },
        ),
      ).toBe(false);
    });

    it('legacyConversionMatchesGuard judges the keyed legacy row: another legacy key that meets the guard never answers for a row that does not', async () => {
      await h.store(
        legacyDecoyRow(),
        legacyRow({ conversion_status: 'approved' }),
      );
      const port = h.port();

      expect(
        await port.legacyConversionMatchesGuard(LEGACY_KEY, {
          conversion_status: 'pending',
        }),
      ).toBe(false);
      expect(
        await port.legacyConversionMatchesGuard(LEGACY_KEY, {
          conversion_status: 'approved',
        }),
      ).toBe(true);
    });

    it('legacyConversionMatchesGuard judges the whole provider key:rows that differ in one field of it and meet the guard never answer for a row that does not', async () => {
      await h.store(
        ...providerKeyDecoys(),
        providerRow({ conversion_status: 'pending' }),
      );
      const port = h.port();
      const guard = { conversion_status: 'approved' };

      expect(await port.legacyConversionMatchesGuard(PROVIDER_KEY, guard)).toBe(
        false,
      );
      expect(
        await port.legacyConversionMatchesGuard(PROVIDER_KEY, {
          conversion_status: 'pending',
        }),
      ).toBe(true);
    });

    it('legacyConversionStillAsRead matches an unchanged row by its stored types, missing as null and $-text literally', async () => {
      const stored = legacyRow({
        offer_name: '$payout',
        conversion_status: null,
      });
      delete (stored as Record<string, unknown>).conversion_status;
      await h.store(stored);

      const asRead = await h.port().legacyConversionStillAsRead(LEGACY_KEY, {
        stored: { ...stored, conversion_status: null },
        writtenFields: WRITTEN,
      });

      expect(asRead).toBe(true);
    });

    it('legacyConversionStillAsRead refuses a row whose status or a written field moved on', async () => {
      await h.store(legacyRow());
      const port = h.port();
      const readState = { stored: legacyRow(), writtenFields: WRITTEN };

      expect(
        await port.legacyConversionStillAsRead(LEGACY_KEY, readState),
      ).toBe(true);
      expect(
        await port.legacyConversionStillAsRead(LEGACY_KEY, {
          ...readState,
          stored: legacyRow({ offer_name: 'Other shop' }),
        }),
      ).toBe(false);
      expect(
        await port.legacyConversionStillAsRead(LEGACY_KEY, {
          ...readState,
          stored: legacyRow({ conversion_status: 'approved' }),
        }),
      ).toBe(false);
      expect(
        await port.legacyConversionStillAsRead(LEGACY_KEY, {
          stored: legacyRow({ updatedAt: PURCHASED }),
          writtenFields: [],
        }),
      ).toBe(false);
    });

    it('legacyConversionStillAsRead judges the keyed row, not another row that is still as read', async () => {
      await h.store(legacyDecoyRow(), legacyRow({ offer_name: 'Other shop' }));

      const asRead = await h.port().legacyConversionStillAsRead(LEGACY_KEY, {
        stored: legacyRow(),
        writtenFields: WRITTEN,
      });

      expect(asRead).toBe(false);
    });

    it('legacyConversionStillAsRead judges the whole provider key, not a row that differs in one field of it', async () => {
      await h.store(...providerKeyDecoys(), providerRow({ payout: 13 }));

      const asRead = await h.port().legacyConversionStillAsRead(PROVIDER_KEY, {
        stored: providerRow(),
        writtenFields: ['payout'],
      });

      expect(asRead).toBe(false);
    });

    it('legacyConversionStillAsRead refuses a row whose status or payout alone moved on, whatever the write names, and still matches the unchanged row', async () => {
      const port = h.port();
      const readState = { stored: legacyRow(), writtenFields: [] };

      await h.store(legacyRow());
      expect(
        await port.legacyConversionStillAsRead(LEGACY_KEY, readState),
      ).toBe(true);

      for (const moved of [
        { conversion_status: 'approved' },
        { payout: '45' },
      ]) {
        await h.reset();
        await h.store(legacyRow(moved));
        expect(
          await port.legacyConversionStillAsRead(LEGACY_KEY, readState),
        ).toBe(false);
      }
    });

    it('legacyConversionStillAsRead compares an embedded document field by field in stored order, as MongoDB does', async () => {
      const port = h.port();
      const readState = {
        stored: legacyRow({ raw: { source: 'pull', marker: 1 } }),
        writtenFields: ['raw'],
      };

      await h.store(legacyRow({ raw: { source: 'pull', marker: 1 } }));
      expect(
        await port.legacyConversionStillAsRead(LEGACY_KEY, readState),
      ).toBe(true);

      await h.reset();
      await h.store(legacyRow({ raw: { marker: 1, source: 'pull' } }));
      expect(
        await port.legacyConversionStillAsRead(LEGACY_KEY, readState),
      ).toBe(false);
    });

    it('legacyConversionStillAsRead compares the embedded documents of an array in stored order too', async () => {
      const port = h.port();
      const readState = {
        stored: legacyRow({ raw: [{ source: 'pull', marker: 1 }] }),
        writtenFields: ['raw'],
      };

      await h.store(legacyRow({ raw: [{ source: 'pull', marker: 1 }] }));
      expect(
        await port.legacyConversionStillAsRead(LEGACY_KEY, readState),
      ).toBe(true);

      await h.reset();
      await h.store(legacyRow({ raw: [{ marker: 1, source: 'pull' }] }));
      expect(
        await port.legacyConversionStillAsRead(LEGACY_KEY, readState),
      ).toBe(false);
    });

    it('insertLegacyConversionIfAbsent inserts the fields with one clock reading for createdAt and updatedAt', async () => {
      const before = Date.now();

      const inserted = await h
        .port()
        .insertLegacyConversionIfAbsent(PROVIDER_KEY, {
          ...PROVIDER_KEY,
          conversion_status: 'pending',
          payout: 12,
        });

      expect(inserted).toBe(true);
      const [row] = await h.stored();
      expect(row).toMatchObject({
        ...PROVIDER_KEY,
        conversion_status: 'pending',
        payout: 12,
      });
      expect(row.createdAt).toBeInstanceOf(Date);
      expect(row.updatedAt).toEqual(row.createdAt);
      expect((row.createdAt as Date).getTime()).toBeGreaterThanOrEqual(
        before - 1000,
      );
    });

    it('insertLegacyConversionIfAbsent refuses an existing row and changes nothing', async () => {
      await h.store(providerRow());

      const inserted = await h
        .port()
        .insertLegacyConversionIfAbsent(PROVIDER_KEY, {
          ...PROVIDER_KEY,
          conversion_status: 'pending',
          payout: 99,
        });

      expect(inserted).toBe(false);
      expect(await h.stored()).toEqual([providerRow()]);
    });

    it('insertLegacyConversionIfAbsent inserts under its own key though other rows differ from it in one field only', async () => {
      const decoys = providerKeyDecoys();
      await h.store(...decoys, legacyRow());

      const inserted = await h
        .port()
        .insertLegacyConversionIfAbsent(PROVIDER_KEY, {
          ...PROVIDER_KEY,
          conversion_status: 'pending',
          payout: 12,
        });

      expect(inserted).toBe(true);
      const rows = await h.stored();
      expect(rows).toHaveLength(5);
      expect(
        rows.filter(
          (row) =>
            row.source === 'tiktok' &&
            row.provider_account === 'acct-a' &&
            row.provider_conversion_id === 'P-1',
        ),
      ).toHaveLength(1);
      for (const decoy of [...decoys, legacyRow()]) {
        expect(await storedById(h, decoy._id)).toEqual(decoy);
      }
    });

    it('insertLegacyConversionIfAbsent inserts under its legacy key though another legacy key is stored', async () => {
      await h.store(legacyDecoyRow());

      const inserted = await h
        .port()
        .insertLegacyConversionIfAbsent(LEGACY_KEY, {
          ...LEGACY_KEY,
          conversion_status: 'pending',
          payout: 12,
        });

      expect(inserted).toBe(true);
      const rows = await h.stored();
      expect(rows).toHaveLength(2);
      expect(rows.filter((row) => row.conversion_id === 9001)).toMatchObject([
        { conversion_status: 'pending', payout: 12 },
      ]);
      expect(await storedById(h, DECOY_ID)).toEqual(legacyDecoyRow());

      const again = await h.port().insertLegacyConversionIfAbsent(LEGACY_KEY, {
        ...LEGACY_KEY,
        conversion_status: 'approved',
        payout: 99,
      });

      expect(again).toBe(false);
      expect(await h.stored()).toHaveLength(2);
    });

    it('upsertFirstLegacyConversion inserts the key, the immutable fields and the mutable fields', async () => {
      await h.store(decoyRow());

      await h
        .port()
        .upsertFirstLegacyConversion(LEGACY_KEY, INVOLVE_IMMUTABLE, {
          conversion_status: 'pending',
          payout: 40,
        });

      const rows = await h.stored();
      expect(rows).toHaveLength(2);
      expect(rows.find((row) => row.conversion_id === 9001)).toMatchObject({
        ...LEGACY_KEY,
        ...INVOLVE_IMMUTABLE,
        conversion_status: 'pending',
        payout: 40,
      });
    });

    it('upsertFirstLegacyConversion sets the mutable fields on the row whose immutable fields match and keeps them', async () => {
      await h.store(legacyRow(INVOLVE_IDENTITY));

      await h
        .port()
        .upsertFirstLegacyConversion(LEGACY_KEY, INVOLVE_IMMUTABLE, {
          conversion_status: 'rejected',
          payout: 0,
        });

      const rows = await h.stored();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        _id: LEGACY_ID,
        ...INVOLVE_IMMUTABLE,
        conversion_status: 'rejected',
        payout: 0,
        legacy_note: 'not in the schema',
      });
    });

    it('upsertFirstLegacyConversion lets the unique-key refusal escape when the immutable fields differ', async () => {
      await h.store(legacyRow(INVOLVE_IDENTITY));

      await expect(
        h
          .port()
          .upsertFirstLegacyConversion(
            LEGACY_KEY,
            { ...INVOLVE_IMMUTABLE, offer_id: 99 },
            { conversion_status: 'rejected', payout: 0 },
          ),
      ).rejects.toMatchObject({ code: 11000 });
      expect(await h.stored()).toEqual([legacyRow(INVOLVE_IDENTITY)]);
    });

    it('upsertFirstLegacyConversion lets the unique-key refusal escape when only the merchant differs', async () => {
      await h.store(legacyRow(INVOLVE_IDENTITY));

      await expect(
        h
          .port()
          .upsertFirstLegacyConversion(
            LEGACY_KEY,
            { ...INVOLVE_IMMUTABLE, merchant_id: 99 },
            { conversion_status: 'rejected', payout: 0 },
          ),
      ).rejects.toMatchObject({ code: 11000 });
      expect(await h.stored()).toEqual([legacyRow(INVOLVE_IDENTITY)]);
    });

    it('upsertFirstLegacyConversion lets the unique-key refusal escape when only the source, account or provider id differs, and leaves the stored row untouched', async () => {
      // `conversion_id` is unique (production's `conversion_id_1`, the next
      // store's `conversion_id_1`): a second row under 9001 is never inserted.
      for (const differing of [
        { source: 'impact' },
        { provider_account: 'involve-sg' },
        { provider_conversion_id: '9002' },
      ]) {
        await h.reset();
        await h.store(legacyRow(INVOLVE_IDENTITY));

        await expect(
          h
            .port()
            .upsertFirstLegacyConversion(
              LEGACY_KEY,
              { ...INVOLVE_IMMUTABLE, ...differing },
              { conversion_status: 'rejected', payout: 0 },
            ),
        ).rejects.toMatchObject({ code: 11000 });
        expect(await h.stored()).toEqual([legacyRow(INVOLVE_IDENTITY)]);
      }
    });

    it('upsertFirstLegacyConversion inserts a provider-identity row when key fields also appear in immutable (#6501)', async () => {
      await h.port().upsertFirstLegacyConversion(PROVIDER_KEY, PROVIDER_KEY, {
        conversion_status: 'pending',
      });
      expect(await h.stored()).toEqual([
        expect.objectContaining({
          ...PROVIDER_KEY,
          conversion_status: 'pending',
        }),
      ]);
    });

    it('retryFirstLegacyConversion sets the mutable fields only where the key and immutable fields match, and never inserts', async () => {
      await h.store(legacyRow(INVOLVE_IDENTITY));
      const port = h.port();

      const absent = await port.retryFirstLegacyConversion(
        { conversion_id: 9002 },
        { source: 'involve', offer_id: 10 },
        { payout: 1 },
      );
      expect(absent).toBe(false);
      expect(await h.stored()).toEqual([legacyRow(INVOLVE_IDENTITY)]);

      const refused = await port.retryFirstLegacyConversion(
        LEGACY_KEY,
        { ...INVOLVE_IMMUTABLE, offer_id: 99 },
        { payout: 1 },
      );
      expect(refused).toBe(false);
      expect(await h.stored()).toEqual([legacyRow(INVOLVE_IDENTITY)]);

      const retried = await port.retryFirstLegacyConversion(
        LEGACY_KEY,
        INVOLVE_IMMUTABLE,
        { payout: 13 },
      );
      expect(retried).toBe(true);
      expect(await storedById(h, LEGACY_ID)).toMatchObject({
        ...INVOLVE_IMMUTABLE,
        payout: 13,
      });
    });

    it('retryFirstLegacyConversion refuses a row where any one immutable field alone differs, and changes nothing', async () => {
      const port = h.port();

      for (const differing of [
        { offer_id: 99 },
        { merchant_id: 99 },
        { source: 'impact' },
        { provider_account: 'involve-sg' },
        { provider_conversion_id: '9002' },
      ]) {
        await h.reset();
        await h.store(legacyRow(INVOLVE_IDENTITY));

        const refused = await port.retryFirstLegacyConversion(
          LEGACY_KEY,
          { ...INVOLVE_IMMUTABLE, ...differing },
          { payout: 1 },
        );

        expect(refused).toBe(false);
        expect(await h.stored()).toEqual([legacyRow(INVOLVE_IDENTITY)]);
      }
    });

    it('updateLegacyConversion sets the fields on the keyed row while every condition holds', async () => {
      await h.store(decoyRow(), legacyRow());

      const updated = await h.port().updateLegacyConversion(
        LEGACY_KEY,
        { conversion_status: 'approved', provider_account: 'acct-a' },
        {
          absentFields: ['provider_account'],
          onlyIfStoredMatches: { conversion_status: 'pending' },
          readState: { stored: legacyRow(), writtenFields: WRITTEN },
        },
      );

      expect(updated).toBe(true);
      expect(await storedById(h, LEGACY_ID)).toMatchObject({
        conversion_status: 'approved',
        provider_account: 'acct-a',
        payout: '40',
      });
      expect(await storedById(h, DECOY_ID)).toEqual(decoyRow());
    });

    it('updateLegacyConversion writes the keyed row only, though another legacy key meets every other condition', async () => {
      await h.store(legacyDecoyRow(), legacyRow());

      const updated = await h.port().updateLegacyConversion(
        LEGACY_KEY,
        { conversion_status: 'approved', provider_account: 'acct-a' },
        {
          absentFields: ['provider_account'],
          onlyIfStoredMatches: { conversion_status: 'pending' },
          readState: { stored: legacyRow(), writtenFields: WRITTEN },
        },
      );

      expect(updated).toBe(true);
      expect(await storedById(h, LEGACY_ID)).toMatchObject({
        conversion_status: 'approved',
        provider_account: 'acct-a',
      });
      expect(await storedById(h, DECOY_ID)).toEqual(legacyDecoyRow());
    });

    it('updateLegacyConversion writes the whole provider key only, though rows that differ in one field of it meet every other condition', async () => {
      const decoys = providerKeyDecoys();
      await h.store(...decoys, providerRow());

      const updated = await h.port().updateLegacyConversion(
        PROVIDER_KEY,
        { conversion_status: 'rejected', catalog_offer_id: 5 },
        {
          absentFields: ['catalog_offer_id'],
          onlyIfStoredMatches: { conversion_status: 'approved' },
          readState: {
            stored: providerRow(),
            writtenFields: ['conversion_status', 'catalog_offer_id'],
          },
        },
      );

      expect(updated).toBe(true);
      expect(await storedById(h, PROVIDER_ID)).toMatchObject({
        conversion_status: 'rejected',
        catalog_offer_id: 5,
      });
      for (const decoy of decoys) {
        expect(await storedById(h, decoy._id)).toEqual(decoy);
      }
    });

    it('updateLegacyConversion treats a stored null as a set field, as main does: only a missing field is absent', async () => {
      await h.store(providerRow({ user_id: null }));

      const updated = await h
        .port()
        .updateLegacyConversion(
          PROVIDER_KEY,
          { conversion_status: 'pending', user_id: new Types.ObjectId() },
          { absentFields: ['user_id'] },
        );

      expect(updated).toBe(false);
      expect(await h.stored()).toEqual([providerRow({ user_id: null })]);
    });

    it('updateLegacyConversion backfills several first-written fields only while every one of them is still absent', async () => {
      const port = h.port();
      const set = {
        conversion_status: 'pending',
        user_id: new Types.ObjectId('68bf99fed9667685c1637608'),
        adv_sub2: 'sub-2',
      };
      const absentFields = ['user_id', 'adv_sub2'];
      const neitherSet = without(providerRow(), 'user_id');
      const overtaken = [
        // another writer set adv_sub2 only
        { ...neitherSet, adv_sub2: 'rival-sub-2' },
        // another writer set user_id only
        providerRow(),
      ];

      for (const row of overtaken) {
        await h.reset();
        await h.store(row);

        const updated = await port.updateLegacyConversion(PROVIDER_KEY, set, {
          absentFields,
        });

        expect(updated).toBe(false);
        expect(await h.stored()).toEqual([row]);
      }

      await h.reset();
      await h.store(neitherSet);
      expect(
        await port.updateLegacyConversion(PROVIDER_KEY, set, { absentFields }),
      ).toBe(true);
      expect(await storedById(h, PROVIDER_ID)).toMatchObject(set);
    });

    it('updateLegacyConversion refuses a row whose first-written field is already set', async () => {
      await h.store(providerRow());

      const updated = await h
        .port()
        .updateLegacyConversion(
          PROVIDER_KEY,
          { conversion_status: 'pending', user_id: new Types.ObjectId() },
          { absentFields: ['user_id'] },
        );

      expect(updated).toBe(false);
      expect(await h.stored()).toEqual([providerRow()]);
    });

    it('updateLegacyConversion refuses a row that no longer matches the caller guard', async () => {
      await h.store(providerRow());

      const updated = await h.port().updateLegacyConversion(
        PROVIDER_KEY,
        { conversion_status: 'rejected' },
        {
          absentFields: [],
          onlyIfStoredMatches: { conversion_status: 'pending' },
        },
      );

      expect(updated).toBe(false);
      expect(await h.stored()).toEqual([providerRow()]);
    });

    it('updateLegacyConversion refuses a row moved on since its read', async () => {
      await h.store(legacyRow({ conversion_status: 'approved' }));

      const updated = await h.port().updateLegacyConversion(
        LEGACY_KEY,
        { conversion_status: 'rejected' },
        {
          absentFields: [],
          readState: { stored: legacyRow(), writtenFields: WRITTEN },
        },
      );

      expect(updated).toBe(false);
      expect(await h.stored()).toEqual([
        legacyRow({ conversion_status: 'approved' }),
      ]);
    });

    it('updateLegacyConversion refuses a row whose status or payout alone moved on, whatever the write names', async () => {
      const port = h.port();
      const conditions = {
        absentFields: [],
        readState: { stored: legacyRow(), writtenFields: [] },
      };

      for (const moved of [
        { conversion_status: 'approved' },
        { payout: '45' },
      ]) {
        await h.reset();
        await h.store(legacyRow(moved));

        const updated = await port.updateLegacyConversion(
          LEGACY_KEY,
          { offer_name: 'Renamed' },
          conditions,
        );

        expect(updated).toBe(false);
        expect(await h.stored()).toEqual([legacyRow(moved)]);
      }

      await h.reset();
      await h.store(legacyRow());
      expect(
        await port.updateLegacyConversion(
          LEGACY_KEY,
          { offer_name: 'Renamed' },
          conditions,
        ),
      ).toBe(true);
    });

    it('updateLegacyConversion compares an embedded document field by field in stored order, as MongoDB does', async () => {
      await h.store(legacyRow({ raw: { marker: 1, source: 'pull' } }));

      const updated = await h.port().updateLegacyConversion(
        LEGACY_KEY,
        { conversion_status: 'approved' },
        {
          absentFields: [],
          readState: {
            stored: legacyRow({ raw: { source: 'pull', marker: 1 } }),
            writtenFields: ['raw'],
          },
        },
      );

      expect(updated).toBe(false);
      expect(await h.stored()).toEqual([
        legacyRow({ raw: { marker: 1, source: 'pull' } }),
      ]);
    });

    it('updateLegacyConversion never inserts a missing row', async () => {
      const updated = await h
        .port()
        .updateLegacyConversion(
          PROVIDER_KEY,
          { conversion_status: 'pending' },
          { absentFields: [] },
        );

      expect(updated).toBe(false);
      expect(await h.stored()).toEqual([]);
    });

    it('findJournalConversion reads the row at the whole canonical address in the run, cast as a plain row of declared fields', async () => {
      await h.store(...providerKeyDecoys(), journalRow({ legacy_note: 'x' }));

      const row = await h.run((tx) =>
        h.port().findJournalConversion(PROVIDER_KEY, tx),
      );
      const none = await h.run((tx) =>
        h
          .port()
          .findJournalConversion(
            { ...PROVIDER_KEY, provider_account: 'acct-c' },
            tx,
          ),
      );

      expectPlainRow(row);
      expect(row).toMatchObject({
        _id: PROVIDER_ID,
        conversion_id: 7001,
        lifecycle_transition_version: 2,
        payout: 12,
      });
      expect(row).not.toHaveProperty('legacy_note');
      expect(none).toBeNull();
    });

    it('findUnmigratedInvolveConversion reads an Involve row stored before the provider tuple, with source involve or none', async () => {
      await h.store(legacyRow());

      const involve = await h.run((tx) =>
        h.port().findUnmigratedInvolveConversion(9001, tx),
      );
      await h.reset();
      await h.store(without(legacyRow(), 'source'));
      const noSource = await h.run((tx) =>
        h.port().findUnmigratedInvolveConversion(9001, tx),
      );

      expectPlainRow(involve);
      expect(involve).toMatchObject({ _id: LEGACY_ID, payout: 40 });
      expect(involve).not.toHaveProperty('legacy_note');
      expect(noSource).toMatchObject({ _id: LEGACY_ID, source: 'involve' });
    });

    it('findUnmigratedInvolveConversion never answers a row that stores a provider id, another source, or another conversion id', async () => {
      const answers: unknown[] = [];
      for (const row of [
        legacyRow({ provider_conversion_id: '9001' }),
        legacyRow({ source: 'impact' }),
        legacyDecoyRow(),
      ]) {
        await h.reset();
        await h.store(row);
        answers.push(
          await h.run((tx) =>
            h.port().findUnmigratedInvolveConversion(9001, tx),
          ),
        );
      }

      expect(answers).toEqual([null, null, null]);
    });

    it('journalConversionMatchesGuard is true only while the row with that id still matches the guard', async () => {
      await h.store(decoyRow(), journalRow());
      const guard = { conversion_status: 'approved' };

      const holds = await h.run((tx) =>
        h.port().journalConversionMatchesGuard(PROVIDER_ID, guard, tx),
      );
      const moved = await h.run((tx) =>
        h
          .port()
          .journalConversionMatchesGuard(
            PROVIDER_ID,
            { conversion_status: 'pending' },
            tx,
          ),
      );
      const otherId = await h.run((tx) =>
        h.port().journalConversionMatchesGuard(LEGACY_ID, guard, tx),
      );

      expect([holds, moved, otherId]).toEqual([true, false, false]);
    });

    it('projectJournalConversion inserts at the address for an insert target and answers true', async () => {
      const written = await h.run((tx) =>
        h
          .port()
          .projectJournalConversion(
            { kind: 'insert', address: PROVIDER_KEY },
            { conversion_status: 'approved', lifecycle_transition_version: 1 },
            tx,
          ),
      );

      expect(written).toBe(true);
      const [row] = await h.stored();
      expect(row).toMatchObject({
        ...PROVIDER_KEY,
        conversion_status: 'approved',
        lifecycle_transition_version: 1,
      });
    });

    it('projectJournalConversion advances the row only while it is still at the high-water version, and changes nothing once it moved', async () => {
      await h.store(...providerKeyDecoys(), journalRow());
      const advance = {
        kind: 'advance',
        id: PROVIDER_ID,
        highWater: 2,
      } as const;

      const won = await h.run((tx) =>
        h
          .port()
          .projectJournalConversion(
            advance,
            { lifecycle_transition_version: 3, conversion_status: 'pending' },
            tx,
          ),
      );
      const afterWin = await storedById(h, PROVIDER_ID);
      const lost = await h.run((tx) =>
        h
          .port()
          .projectJournalConversion(
            advance,
            { lifecycle_transition_version: 4, conversion_status: 'rejected' },
            tx,
          ),
      );

      expect(won).toBe(true);
      expect(afterWin).toMatchObject({
        lifecycle_transition_version: 3,
        conversion_status: 'pending',
      });
      expect(lost).toBe(false);
      expect(await storedById(h, PROVIDER_ID)).toEqual(afterWin);
      expect(await storedById(h, DECOY_ID)).toEqual(decoyRow());
    });

    it('projectJournalConversion adopts a row with no lifecycle yet (version 0 or missing) and refuses one whose lifecycle started', async () => {
      const adopt = { kind: 'adopt', id: PROVIDER_ID } as const;
      const set = { lifecycle_transition_version: 1 };
      const answers: boolean[] = [];
      for (const row of [
        providerRow({ lifecycle_transition_version: 0 }),
        providerRow(),
        journalRow(),
      ]) {
        await h.reset();
        await h.store(row);
        answers.push(
          await h.run((tx) =>
            h.port().projectJournalConversion(adopt, set, tx),
          ),
        );
      }

      expect(answers).toEqual([true, true, false]);
      expect(await storedById(h, PROVIDER_ID)).toEqual(journalRow());
    });

    it('projectJournalConversion refuses a row that no longer matches the caller guard and never writes another id', async () => {
      await h.store(decoyRow(), journalRow());

      const refused = await h.run((tx) =>
        h.port().projectJournalConversion(
          {
            kind: 'advance',
            id: PROVIDER_ID,
            highWater: 2,
            onlyIfStoredMatches: { conversion_status: 'pending' },
          },
          { lifecycle_transition_version: 3 },
          tx,
        ),
      );
      const otherId = await h.run((tx) =>
        h
          .port()
          .projectJournalConversion(
            { kind: 'adopt', id: LEGACY_ID },
            { lifecycle_transition_version: 1 },
            tx,
          ),
      );

      expect([refused, otherId]).toEqual([false, false]);
      expect(await h.stored()).toEqual(
        [decoyRow(), journalRow()].sort((a, b) =>
          String(a._id).localeCompare(String(b._id)),
        ),
      );
    });

    it('projectJournalConversion never inserts for an adopt or advance target', async () => {
      const answers = await h.run(async (tx) => [
        await h
          .port()
          .projectJournalConversion(
            { kind: 'adopt', id: PROVIDER_ID },
            { ...PROVIDER_KEY, lifecycle_transition_version: 1 },
            tx,
          ),
        await h
          .port()
          .projectJournalConversion(
            { kind: 'advance', id: PROVIDER_ID, highWater: 0 },
            { ...PROVIDER_KEY, lifecycle_transition_version: 1 },
            tx,
          ),
      ]);

      expect(answers).toEqual([false, false]);
      expect(await h.stored()).toEqual([]);
    });

    it('journal writes commit with the run, and a read in the run sees them first', async () => {
      const seen = await h.run(async (tx) => {
        const port = h.port();
        await port.projectJournalConversion(
          { kind: 'insert', address: PROVIDER_KEY },
          { conversion_status: 'approved', lifecycle_transition_version: 1 },
          tx,
        );
        await port.insertJournalTransition(transitionRow(1), tx);
        await port.insertJournalOutbox(outboxRow(1), tx);
        return port.findJournalConversion(PROVIDER_KEY, tx);
      });

      expect(seen).toMatchObject({ lifecycle_transition_version: 1 });
      expect(await h.stored()).toHaveLength(1);
      expect(await h.storedIn('transitions')).toEqual([
        expect.objectContaining(transitionRow(1)),
      ]);
      expect(await h.storedIn('outbox')).toEqual([
        expect.objectContaining(outboxRow(1)),
      ]);
    });

    it('every write in a run that fails rolls back with it', async () => {
      await h.store(journalRow());

      const error = await rejectionOf(
        h.run(async (tx) => {
          const port = h.port();
          await port.projectJournalConversion(
            { kind: 'advance', id: PROVIDER_ID, highWater: 2 },
            { lifecycle_transition_version: 3 },
            tx,
          );
          await port.insertJournalTransition(transitionRow(3), tx);
          await port.insertJournalOutbox(outboxRow(3), tx);
          await port.insertQuarantineIfAbsent(quarantineRow('q-1'), tx);
          await port.claimMerchantOrder(claimRow('claim-1', 'owner-a'), tx);
          throw new RunFailed('the caller failed after every write');
        }),
      );

      expect(error).toBeInstanceOf(RunFailed);
      expect(await h.stored()).toEqual([journalRow()]);
      expect(await h.storedIn('transitions')).toEqual([]);
      expect(await h.storedIn('outbox')).toEqual([]);
      expect(await h.storedIn('quarantines')).toEqual([]);
      expect(await h.storedIn('claims')).toEqual([]);
    });

    it('insertJournalTransition refuses a second transition with the same id or the same conversion version with the unique-key error, and the run keeps nothing', async () => {
      await h.storeIn('transitions', transitionRow(2));

      const sameId = await rejectionOf(
        h.run(async (tx) => {
          await h.port().insertJournalOutbox(outboxRow(5), tx);
          await h.port().insertJournalTransition(
            transitionRow(5, {
              transition_id: transitionRow(2).transition_id,
            }),
            tx,
          );
        }),
      );
      const sameVersion = await rejectionOf(
        h.run((tx) =>
          h
            .port()
            .insertJournalTransition(
              transitionRow(2, { transition_id: 'other-id' }),
              tx,
            ),
        ),
      );

      expectUniqueKeyRefusal(sameId);
      expectUniqueKeyRefusal(sameVersion);
      expect(await h.storedIn('transitions')).toEqual([
        expect.objectContaining(transitionRow(2)),
      ]);
      expect(await h.storedIn('outbox')).toEqual([]);
    });

    it('insertJournalOutbox refuses a second event with the same source event id with the unique-key error, and the run keeps nothing', async () => {
      await h.storeIn('outbox', outboxRow(2));

      const error = await rejectionOf(
        h.run(async (tx) => {
          await h.port().insertJournalTransition(transitionRow(2), tx);
          await h
            .port()
            .insertJournalOutbox(outboxRow(2, { event_type: 'reversed' }), tx);
        }),
      );

      expectUniqueKeyRefusal(error);
      expect(await h.storedIn('outbox')).toEqual([
        expect.objectContaining(outboxRow(2)),
      ]);
      expect(await h.storedIn('transitions')).toEqual([]);
    });

    it('insertQuarantineIfAbsent inserts a record once, in a run or outside one, and never overwrites a stored record of the same key', async () => {
      await h.port().insertQuarantineIfAbsent(quarantineRow('q-1'), null);
      await h.run((tx) =>
        h.port().insertQuarantineIfAbsent(quarantineRow('q-2'), tx),
      );
      const first = (await h.storedIn('quarantines')).find(
        (row) => row.ambiguity_key === 'q-1',
      );

      await h.port().insertQuarantineIfAbsent(
        // The two fields a record may change later (an operator's
        // resolution): a repeat must not set them either.
        quarantineRow('q-1', {
          reason: 'other',
          payload: { other: true },
          status: 'dismissed',
          resolved_at: OCCURRED,
        }),
        null,
      );
      await h.run((tx) =>
        h
          .port()
          .insertQuarantineIfAbsent(
            quarantineRow('q-1', { observed_high_water_version: 9 }),
            tx,
          ),
      );

      const rows = await h.storedIn('quarantines');
      expect(rows.map((row) => row.ambiguity_key).sort()).toEqual([
        'q-1',
        'q-2',
      ]);
      const again = rows.find((row) => row.ambiguity_key === 'q-1');
      expect(again).toMatchObject(quarantineRow('q-1'));
      expect(again).not.toHaveProperty('resolved_at');
      expect(again?._id).toEqual(first?._id);
      expect(again?.createdAt).toEqual(first?.createdAt);
    });

    it('findMerchantOrderOwner reads a row that holds the order of that merchant, and none of another merchant or order', async () => {
      await h.store(
        orderRow({
          _id: MERCHANT_DECOY_ID,
          merchant_id: 21,
          conversion_id: 7010,
          provider_conversion_id: 'P-10',
        }),
        orderRow(),
      );

      const owner = await h.port().findMerchantOrderOwner(ORDER_IDENTITY);
      const inRun = await h.run((tx) =>
        h.port().findMerchantOrderOwner(ORDER_IDENTITY, tx),
      );
      const otherOrder = await h.port().findMerchantOrderOwner({
        ...ORDER_IDENTITY,
        normalizedOrderId: 'ORDER-2',
      });

      expectPlainRow(owner);
      expect(owner?._id).toEqual(MERCHANT_ROW_ID);
      expect(inRun?._id).toEqual(MERCHANT_ROW_ID);
      expect(otherOrder).toBeNull();
    });

    it('findMerchantOrderOwner looks for an operator row only on a line claim, and for nothing on a line of a line-item programme', async () => {
      await h.store(orderRow());

      const line = {
        ...ORDER_IDENTITY,
        strategy: 'adv_sub2_line' as const,
        lineItemKey: 'line-1',
      };
      const partnerRowOnly = await h.port().findMerchantOrderOwner(line);
      await h.reset();
      await h.store(
        orderRow({ provider_conversion_id: 'admin-order:20:ORDER-1' }),
      );
      const operatorRow = await h.port().findMerchantOrderOwner(line);
      const lineItem = await h.port().findMerchantOrderOwner({
        ...ORDER_IDENTITY,
        lineItemKey: 'line-1',
      });

      expect(partnerRowOnly).toBeNull();
      expect(operatorRow?._id).toEqual(MERCHANT_ROW_ID);
      expect(lineItem).toBeNull();
    });

    it('claimMerchantOrder stores the first claim and answers it; a later claim of the same order answers the first owner and changes nothing', async () => {
      await h.storeIn('claims', claimRow('claim-0', 'owner-z'));

      const first = await h
        .port()
        .claimMerchantOrder(claimRow('claim-1', 'owner-a'), null);
      const later = await h.run((tx) =>
        h
          .port()
          .claimMerchantOrder(
            claimRow('claim-1', 'owner-b', { merchant_id: 99 }),
            tx,
          ),
      );
      const again = await h
        .port()
        .claimMerchantOrder(claimRow('claim-1', 'owner-c'), null);

      expect(first).toEqual(claimRow('claim-1', 'owner-a'));
      expect(later).toEqual(claimRow('claim-1', 'owner-a'));
      expect(again).toEqual(claimRow('claim-1', 'owner-a'));
      expect(await h.storedIn('claims')).toEqual([
        claimRow('claim-0', 'owner-z'),
        claimRow('claim-1', 'owner-a'),
      ]);
    });

    it('claimMerchantOrder outside a run: concurrent claims of one order all answer the one stored owner', async () => {
      const answers = await Promise.all(
        ['owner-a', 'owner-b', 'owner-c'].map((owner) =>
          h.port().claimMerchantOrder(claimRow('claim-1', owner), null),
        ),
      );

      const [stored] = await h.storedIn('claims');
      expect(answers).toEqual([stored, stored, stored]);
    });

    it('findMerchantOrderClaim answers the stored claim by its id, and null for another id', async () => {
      await h.storeIn(
        'claims',
        claimRow('claim-0', 'owner-z'),
        claimRow('claim-1', 'owner-a'),
      );

      const claim = await h.port().findMerchantOrderClaim('claim-1');
      const none = await h.port().findMerchantOrderClaim('claim-2');

      expect(claim).toEqual(claimRow('claim-1', 'owner-a'));
      expect(none).toBeNull();
    });

    it('a database failure rejects from every method, never an empty or negative answer', async () => {
      const broken = h.brokenPort();
      const readState = { stored: legacyRow(), writtenFields: WRITTEN };
      const calls: Array<[string, () => Promise<unknown>]> = [
        ['findLegacyConversion', () => broken.findLegacyConversion(LEGACY_KEY)],
        [
          'findLegacyConversionAsStored',
          () => broken.findLegacyConversionAsStored(LEGACY_KEY),
        ],
        [
          'legacyConversionMatchesGuard',
          () =>
            broken.legacyConversionMatchesGuard(LEGACY_KEY, {
              conversion_status: 'pending',
            }),
        ],
        [
          'legacyConversionStillAsRead',
          () => broken.legacyConversionStillAsRead(LEGACY_KEY, readState),
        ],
        [
          'insertLegacyConversionIfAbsent',
          () =>
            broken.insertLegacyConversionIfAbsent(PROVIDER_KEY, {
              ...PROVIDER_KEY,
            }),
        ],
        [
          'upsertFirstLegacyConversion',
          () =>
            broken.upsertFirstLegacyConversion(PROVIDER_KEY, PROVIDER_KEY, {
              payout: 1,
            }),
        ],
        [
          'retryFirstLegacyConversion',
          () =>
            broken.retryFirstLegacyConversion(PROVIDER_KEY, PROVIDER_KEY, {
              payout: 1,
            }),
        ],
        [
          'updateLegacyConversion',
          () =>
            broken.updateLegacyConversion(
              LEGACY_KEY,
              { payout: 1 },
              { absentFields: [], readState },
            ),
        ],
        [
          'findJournalConversion',
          () => h.run((tx) => broken.findJournalConversion(PROVIDER_KEY, tx)),
        ],
        [
          'findUnmigratedInvolveConversion',
          () => h.run((tx) => broken.findUnmigratedInvolveConversion(9001, tx)),
        ],
        [
          'journalConversionMatchesGuard',
          () =>
            h.run((tx) =>
              broken.journalConversionMatchesGuard(
                PROVIDER_ID,
                { conversion_status: 'approved' },
                tx,
              ),
            ),
        ],
        [
          'projectJournalConversion',
          () =>
            h.run((tx) =>
              broken.projectJournalConversion(
                { kind: 'insert', address: PROVIDER_KEY },
                { payout: 1 },
                tx,
              ),
            ),
        ],
        [
          'insertJournalTransition',
          () =>
            h.run((tx) => broken.insertJournalTransition(transitionRow(1), tx)),
        ],
        [
          'insertJournalOutbox',
          () => h.run((tx) => broken.insertJournalOutbox(outboxRow(1), tx)),
        ],
        [
          'insertQuarantineIfAbsent',
          () => broken.insertQuarantineIfAbsent(quarantineRow('q-1'), null),
        ],
        [
          'findMerchantOrderOwner',
          () => broken.findMerchantOrderOwner(ORDER_IDENTITY),
        ],
        [
          'claimMerchantOrder',
          () => broken.claimMerchantOrder(claimRow('claim-1', 'owner-a'), null),
        ],
        [
          'findMerchantOrderClaim',
          () => broken.findMerchantOrderClaim('claim-1'),
        ],
      ];
      for (const [method, call] of calls) {
        await expect(
          call().then(
            () => `${method} answered`,
            () => `${method} rejected`,
          ),
        ).resolves.toBe(`${method} rejected`);
      }
    });
  });
}
