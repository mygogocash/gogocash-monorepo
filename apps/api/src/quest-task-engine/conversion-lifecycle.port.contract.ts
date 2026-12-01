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

    it('findLegacyConversion matches the provider key on every field and answers null when none matches', async () => {
      await h.store(decoyRow(), providerRow());

      const row = await h.port().findLegacyConversion(PROVIDER_KEY);
      const none = await h.port().findLegacyConversion({
        ...PROVIDER_KEY,
        provider_account: 'acct-c',
      });

      expect(row?._id).toEqual(PROVIDER_ID);
      expect(none).toBeNull();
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
