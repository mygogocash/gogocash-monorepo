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
        expect(await h.stored()).toEqual([]);
      });
    });
  });
}
