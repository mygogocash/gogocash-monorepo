import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  ProgrammeRulesPort,
  ProgrammeRulesWrite,
} from './programme-rules.port';

/**
 * The contract every `ProgrammeRulesPort` adapter keeps (#6396 Part 3).
 * The MongoDB adapter runs it now; a later adapter runs the same suite, so
 * the two cannot drift. Data is synthetic. A duplicate sequence answers
 * `false`; the contract does not name a store error.
 */
export interface ProgrammeRulesContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): ProgrammeRulesPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /** Every stored row, read outside the port, without store-only fields. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** Writes one row exactly as given, outside the port. */
  storeRaw(row: Record<string, unknown>): Promise<void>;
  /** Writes one offer exactly as given, so a missing field stays missing. */
  storeOffer(row: Record<string, unknown>): Promise<void>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): ProgrammeRulesPort;
  /**
   * Makes an unsorted read follow insertion order. On MongoDB the sequence
   * index already returns the highest sequence, so a missing sort would
   * still pass. The fake store already reads in insertion order.
   */
  prepareInsertionOrder(): Promise<void>;
  /** Puts back whatever `prepareInsertionOrder` changed. */
  restoreStoreOrder(): Promise<void>;
}

const OLDER = new Date('2026-11-14T05:00:00.000Z');
const MIDDLE = new Date('2026-11-14T17:00:00.000Z');
const NEWER = new Date('2026-11-15T05:00:00.000Z');
const OFFER = 'aaaaaaaaaaaaaaaaaaaaaaaa';

// Pin the port's projection independently of the adapter's select list.
const PROJECTED_OFFER_KEYS = new Set([
  '_id',
  'source',
  'offer_id',
  'offer_name',
  'offer_name_display',
  'partner_display_name',
  'partner_description',
  'description',
  'countries',
  'countries_iso',
  'cashback_allowed',
]);

function expectProjectedOffer(row: object | null): void {
  expectPlainRow(row);
  const keys = Object.keys(row ?? {});
  expect(keys.filter((key) => !PROJECTED_OFFER_KEYS.has(key))).toEqual([]);
}

function record(
  overrides: Partial<ProgrammeRulesWrite> = {},
): ProgrammeRulesWrite {
  return {
    source: 'involve',
    programme_id: '4242',
    kind: 'operator',
    sequence: 1,
    allowed_methods: ['content_sites'],
    prohibited_methods: ['email'],
    cashback: 'allowed',
    recorded_at: NEWER,
    programme_name: 'Recorded Shop',
    ...overrides,
  };
}

export function describeProgrammeRulesPortContract(
  name: string,
  harness: () => ProgrammeRulesContractHarness,
): void {
  describe(`ProgrammeRulesPort contract: ${name}`, () => {
    let h: ProgrammeRulesContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('latest', () => {
      it('answers null when no row was ever written', async () => {
        await expect(
          h.port().latest('involve', '4242', 'operator'),
        ).resolves.toBeNull();
      });

      it('answers the higher sequence even when it was recorded earlier', async () => {
        await h.port().append(record({ sequence: 1, recorded_at: NEWER }));
        await h.port().append(record({ sequence: 2, recorded_at: OLDER }));
        const row = await h.port().latest('involve', '4242', 'operator');
        expectPlainRow(row);
        expect(row).toMatchObject({ sequence: 2, recorded_at: OLDER });
      });

      it('does not answer a different kind, source, or programme', async () => {
        await h.port().append(record());
        await h.port().append(
          record({
            kind: 'partner_terms',
            sequence: 1,
            programme_id: '4242',
          }),
        );
        await expect(
          h.port().latest('impact', '4242', 'operator'),
        ).resolves.toBeNull();
        await expect(
          h.port().latest('involve', '9999', 'operator'),
        ).resolves.toBeNull();
        const partner = await h
          .port()
          .latest('involve', '4242', 'partner_terms');
        expect(partner).toMatchObject({ kind: 'partner_terms' });
      });

      it('does not answer a newer row of another kind', async () => {
        await h
          .port()
          .append(
            record({ kind: 'operator', sequence: 1, recorded_at: OLDER }),
          );
        await h.port().append(
          record({
            kind: 'partner_terms',
            sequence: 4,
            recorded_at: NEWER,
          }),
        );
        const row = await h.port().latest('involve', '4242', 'operator');
        expect(row).toMatchObject({
          kind: 'operator',
          sequence: 1,
          recorded_at: OLDER,
        });
      });

      it('answers the higher sequence when a lower one was inserted after it', async () => {
        await h.prepareInsertionOrder();
        try {
          await h.storeRaw({
            source: 'involve',
            programme_id: '4242',
            kind: 'operator',
            sequence: 1,
            cashback: 'prohibited',
            recorded_at: NEWER,
          });
          await h.storeRaw({
            source: 'involve',
            programme_id: '4242',
            kind: 'operator',
            sequence: 2,
            cashback: 'allowed',
            recorded_at: OLDER,
          });
          const row = await h.port().latest('involve', '4242', 'operator');
          expect(row).toMatchObject({ sequence: 2, cashback: 'allowed' });
        } finally {
          await h.restoreStoreOrder();
        }
      });

      it('answers a raw row without filling an absent field', async () => {
        await h.storeRaw({
          source: 'involve',
          programme_id: '4242',
          kind: 'operator',
          sequence: 1,
          cashback: 'allowed',
          recorded_at: NEWER,
        });
        const row = await h.port().latest('involve', '4242', 'operator');
        expect(row).toMatchObject({
          source: 'involve',
          programme_id: '4242',
          cashback: 'allowed',
        });
        expect(row).not.toHaveProperty('note');
        expect(row).not.toHaveProperty('offer_ref');
      });
    });

    describe('findByProgrammes', () => {
      it('answers an empty list for an empty id list', async () => {
        await h.port().append(record());
        await expect(
          h.port().findByProgrammes('involve', 'operator', []),
        ).resolves.toEqual([]);
      });

      it('returns only the asked programmes, programme id then newest sequence', async () => {
        await h.port().append(record({ programme_id: '2000', sequence: 1 }));
        await h.port().append(record({ programme_id: '1000', sequence: 1 }));
        await h.port().append(record({ programme_id: '1000', sequence: 2 }));
        await h.port().append(
          record({
            programme_id: '1000',
            sequence: 1,
            kind: 'partner_terms',
          }),
        );
        const rows = await h
          .port()
          .findByProgrammes('involve', 'operator', ['1000', '2000', 'missing']);
        expectPlainRow(rows);
        expect(rows.map((row) => [row.programme_id, row.sequence])).toEqual([
          ['1000', 2],
          ['1000', 1],
          ['2000', 1],
        ]);
      });
    });

    describe('append', () => {
      it('stores the record and answers true', async () => {
        await expect(h.port().append(record())).resolves.toBe(true);
        expect(await h.stored()).toEqual([
          expect.objectContaining({
            source: 'involve',
            programme_id: '4242',
            kind: 'operator',
            sequence: 1,
            cashback: 'allowed',
            recorded_at: NEWER,
          }),
        ]);
      });

      it('stores a hex offer ref so the caller can read it back as that id', async () => {
        await h.port().append(record({ offer_ref: OFFER }));
        const [row] = await h.stored();
        expect(String(row?.offer_ref)).toBe(OFFER);
      });

      it('answers false when that sequence already exists and leaves the row', async () => {
        await h.port().append(record({ note: 'first' }));
        await expect(h.port().append(record({ note: 'second' }))).resolves.toBe(
          false,
        );
        const rows = await h.stored();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ note: 'first' });
      });

      it('throws when the sequence is below 1, and stores nothing', async () => {
        await expect(
          h.port().append(record({ sequence: 0 })),
        ).rejects.toThrow();
        expect(await h.stored()).toEqual([]);
      });
    });

    describe('history', () => {
      it('answers the newest recorded_at first, then the higher sequence', async () => {
        await h.port().append(record({ sequence: 1, recorded_at: OLDER }));
        await h.port().append(record({ sequence: 3, recorded_at: NEWER }));
        await h.port().append(record({ sequence: 2, recorded_at: NEWER }));
        const rows = await h.port().history('involve', '4242', 2);
        expect(rows.map((row) => row.sequence)).toEqual([3, 2]);
      });

      it('answers newest recorded_at first when the rows were inserted in another order', async () => {
        await h.storeRaw({
          source: 'involve',
          programme_id: '4242',
          kind: 'operator',
          sequence: 1,
          cashback: 'allowed',
          recorded_at: NEWER,
        });
        await h.storeRaw({
          source: 'involve',
          programme_id: '4242',
          kind: 'operator',
          sequence: 3,
          cashback: 'prohibited',
          recorded_at: OLDER,
        });
        await h.storeRaw({
          source: 'involve',
          programme_id: '4242',
          kind: 'operator',
          sequence: 2,
          cashback: 'unknown',
          recorded_at: MIDDLE,
        });
        const rows = await h.port().history('involve', '4242', 3);
        expect(rows.map((row) => row.sequence)).toEqual([1, 2, 3]);
      });

      it('does not include another programme', async () => {
        await h.port().append(record({ programme_id: '9999' }));
        await expect(h.port().history('involve', '4242', 50)).resolves.toEqual(
          [],
        );
      });
    });

    describe('a store that is down', () => {
      it('throws on every call, and an append writes nothing', async () => {
        const port = h.brokenPort();
        await expect(
          port.latest('involve', '4242', 'operator'),
        ).rejects.toThrow();
        await expect(
          port.findByProgrammes('involve', 'operator', ['4242']),
        ).rejects.toThrow();
        await expect(port.history('involve', '4242', 50)).rejects.toThrow();
        await expect(port.append(record())).rejects.toThrow();
        await expect(port.findLiveForReport('all')).rejects.toThrow();
        await expect(
          port.findOfferById('aaaaaaaaaaaaaaaaaaaaaaaa'),
        ).rejects.toThrow();
        expect(await h.stored()).toEqual([]);
      });
    });

    describe('findLiveForReport', () => {
      function offerId(n: number): Types.ObjectId {
        return new Types.ObjectId(n.toString(16).padStart(24, '0'));
      }

      function liveOffer(
        n: number,
        name: string,
        fields: Record<string, unknown> = {},
        omit: readonly string[] = [],
      ): Record<string, unknown> {
        const document: Record<string, unknown> = {
          _id: offerId(n),
          offer_id: n,
          merchant_id: 7,
          offer_name: name,
          source: 'involve',
          countries_iso: ['TH'],
          cashback_allowed: true,
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          is_global: false,
          ...fields,
        };
        for (const key of omit) delete document[key];
        return document;
      }

      async function names(countrySet: 'all' | readonly string[]) {
        const rows = await h.port().findLiveForReport(countrySet);
        rows.forEach(expectProjectedOffer);
        return rows.map((row) => row.offer_name);
      }

      it('drops each liveness decoy and keeps a missing field and a null', async () => {
        await h.storeOffer(liveOffer(1, 'Z disabled', { disabled: true }));
        await h.storeOffer(
          liveOffer(2, 'Z pending', { status: 'pending_review' }),
        );
        await h.storeOffer(liveOffer(3, 'Z rejected', { status: 'rejected' }));
        await h.storeOffer(
          liveOffer(4, 'Z unavailable', {
            partner_availability: 'unavailable',
          }),
        );
        await h.storeOffer(
          liveOffer(5, 'Z cashback refused', { cashback_allowed: false }),
        );
        await h.storeOffer(
          liveOffer(11, 'A missing disabled', {}, ['disabled']),
        );
        await h.storeOffer(
          liveOffer(12, 'A null disabled', { disabled: null }),
        );
        await h.storeOffer(liveOffer(13, 'A missing status', {}, ['status']));
        await h.storeOffer(liveOffer(14, 'A null status', { status: null }));
        await h.storeOffer(
          liveOffer(15, 'A missing availability', {}, ['partner_availability']),
        );
        await h.storeOffer(
          liveOffer(16, 'A null availability', { partner_availability: null }),
        );
        await h.storeOffer(
          liveOffer(17, 'A missing cashback flag', {}, ['cashback_allowed']),
        );
        await h.storeOffer(
          liveOffer(18, 'A null cashback flag', { cashback_allowed: null }),
        );
        await h.storeOffer(liveOffer(19, 'A target'));
        await expect(names('all')).resolves.toEqual([
          'A missing disabled',
          'A null disabled',
          'A missing status',
          'A null status',
          'A missing availability',
          'A null availability',
          'A missing cashback flag',
          'A null cashback flag',
          'A target',
        ]);
      });

      it('keeps each Thailand branch and drops a row that matches none', async () => {
        await h.storeOffer(
          liveOffer(21, 'Z japan only', {
            countries_iso: ['JP'],
            is_global: false,
          }),
        );
        await h.storeOffer(
          liveOffer(22, 'Z null global japan', {
            countries_iso: ['JP'],
            is_global: null,
          }),
        );
        await h.storeOffer(
          liveOffer(23, 'Z missing both', {}, ['countries_iso', 'is_global']),
        );
        await h.storeOffer(
          liveOffer(24, 'Z null countries', {
            countries_iso: null,
            is_global: false,
          }),
        );
        await h.storeOffer(
          liveOffer(31, 'A global japan', {
            countries_iso: ['JP'],
            is_global: true,
          }),
        );
        await h.storeOffer(
          liveOffer(32, 'A thailand', {
            countries_iso: ['TH'],
            is_global: false,
          }),
        );
        await h.storeOffer(
          liveOffer(33, 'A global token', {
            countries_iso: ['GLOBAL'],
            is_global: false,
          }),
        );
        await h.storeOffer(
          liveOffer(34, 'A international token', {
            countries_iso: ['INTERNATIONAL'],
            is_global: false,
          }),
        );
        await h.storeOffer(
          liveOffer(35, 'A missing countries global', { is_global: true }, [
            'countries_iso',
          ]),
        );
        await h.storeOffer(
          liveOffer(36, 'A missing global flag', { countries_iso: ['TH'] }, [
            'is_global',
          ]),
        );
        await expect(names(['TH'])).resolves.toEqual([
          'A global japan',
          'A thailand',
          'A global token',
          'A international token',
          'A missing countries global',
          'A missing global flag',
        ]);
      });

      it('keeps offers from both assigned countries and drops the third country', async () => {
        await h.storeOffer(liveOffer(21, 'Japan', { countries_iso: ['JP'] }));
        await h.storeOffer(
          liveOffer(22, 'Thailand', { countries_iso: ['TH'] }),
        );
        await h.storeOffer(liveOffer(23, 'Vietnam', { countries_iso: ['VN'] }));

        await expect(names(['TH', 'VN'])).resolves.toStrictEqual([
          'Thailand',
          'Vietnam',
        ]);
      });

      it('returns no live offers for an empty country assignment', async () => {
        await h.storeOffer(liveOffer(21, 'Worldwide', { is_global: true }));
        await h.storeOffer(liveOffer(22, 'Thailand'));

        await expect(h.port().findLiveForReport([])).resolves.toStrictEqual([]);
      });

      it('returns every projected field for live offers with true and null cashback flags', async () => {
        const allowed = {
          _id: offerId(41),
          source: 'optimise',
          offer_id: 410,
          offer_name: 'Allowed Shop',
          offer_name_display: 'Allowed Display Name',
          partner_display_name: 'Allowed Partner Name',
          partner_description: 'Allowed partner description',
          description: 'Allowed description',
          countries: 'Vietnam',
          countries_iso: ['VN'],
          cashback_allowed: true,
        };
        const unknown = {
          ...allowed,
          _id: offerId(42),
          offer_id: 420,
          offer_name: 'Unspecified Shop',
          cashback_allowed: null,
        };
        await h.storeOffer(liveOffer(41, allowed.offer_name, allowed));
        await h.storeOffer(liveOffer(42, unknown.offer_name, unknown));

        const rows = await h.port().findLiveForReport('all');
        rows.forEach(expectProjectedOffer);
        expect(rows).toStrictEqual([allowed, unknown]);
      });

      it('returns the lower id first when the higher id was stored first', async () => {
        await h.storeOffer(liveOffer(50, 'Later'));
        await h.storeOffer(liveOffer(40, 'Earlier'));
        await expect(names('all')).resolves.toEqual(['Earlier', 'Later']);
      });

      it('stops one past the report cap', async () => {
        for (let n = 1; n <= 2002; n += 1) {
          await h.storeOffer(liveOffer(n, `Row ${String(n).padStart(4, '0')}`));
        }
        const rows = await h.port().findLiveForReport('all');
        expect(rows).toHaveLength(2001);
        expect(rows[0]?.offer_name).toBe('Row 0001');
        expect(rows[2000]?.offer_name).toBe('Row 2001');
      });
    });

    describe('findOfferById', () => {
      it('returns every projected field for the requested offer after a decoy', async () => {
        const decoy = new Types.ObjectId('b00000000000000000000021');
        const target = {
          _id: new Types.ObjectId('a00000000000000000000021'),
          source: 'optimise',
          offer_id: 42,
          offer_name: 'Target Shop',
          offer_name_display: 'Target Display Name',
          partner_display_name: 'Target Partner Name',
          partner_description: 'Target partner description',
          description: 'Target description',
          countries: 'Thailand',
          countries_iso: ['TH'],
          cashback_allowed: false,
        };
        await h.storeOffer({
          _id: decoy,
          offer_id: 41,
          offer_name: 'Decoy Shop',
          source: 'involve',
          status: 'approved',
          merchant_id: 9,
        });
        await h.storeOffer({
          ...target,
          status: 'approved',
          merchant_id: 9,
          disabled: false,
          partner_availability: 'available',
          is_global: false,
        });
        const row = await h.port().findOfferById(target._id.toHexString());
        expectProjectedOffer(row);
        expect(row).toStrictEqual(target);
      });

      it('returns null for an id no offer has, even when another offer is stored', async () => {
        await h.storeOffer({
          _id: new Types.ObjectId('b00000000000000000000021'),
          offer_id: 41,
          offer_name: 'Decoy Shop',
          source: 'involve',
        });
        await expect(
          h.port().findOfferById('000000000000000000000001'),
        ).resolves.toBeNull();
      });
    });
  });
}
