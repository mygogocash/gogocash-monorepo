import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import type { ConversionLifecyclePort } from './conversion-lifecycle.port';

/**
 * The contract every `ConversionLifecyclePort` adapter keeps (#6403 Part 9b,
 * PR B). It pins what the legacy lifecycle path relies on and a recording
 * cannot isolate: the stored types of the guarded read, the refusals of each
 * conditional write (each changes nothing), the insert-only first write and
 * the unique-key refusal of the unguarded one.
 */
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

    it('upsertFirstLegacyConversion refuses, as main does (#6501), to insert a key whose field is matched again among the immutable fields', async () => {
      await expect(
        h.port().upsertFirstLegacyConversion(PROVIDER_KEY, PROVIDER_KEY, {
          conversion_status: 'pending',
        }),
      ).rejects.toMatchObject({ code: 54 });
      expect(await h.stored()).toEqual([]);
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
