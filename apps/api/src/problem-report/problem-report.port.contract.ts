import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { ProblemReportPort } from './problem-report.port';

/**
 * The contract every `ProblemReportPort` adapter keeps (#6400 Part 1). The
 * MongoDB adapter runs it now; a later adapter runs the same suite, so the
 * two cannot drift. Data is synthetic.
 */
export interface ProblemReportContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): ProblemReportPort;
  /** Empties both stores. */
  reset(): Promise<void>;
  /** Every settings row, read outside the port, without store-only fields. */
  storedSettings(): Promise<Array<Record<string, unknown>>>;
  /** Every record row, read outside the port, without store-only fields. */
  storedRecords(): Promise<Array<Record<string, unknown>>>;
  /** Writes the settings row exactly as given, outside the port. */
  storeSettingsRaw(row: Record<string, unknown>): Promise<void>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): ProblemReportPort;
}

const SINGLETON = 'singleton';
const ADMIN = 'admin-1';

/** A record id whose embedded time is `seconds` after the epoch. */
const idAt = (seconds: number) => Types.ObjectId.createFromTime(seconds);

function newRecord(id: Types.ObjectId, overrides = {}) {
  return {
    _id: id,
    admin_id: ADMIN,
    route: '/brands/:id',
    error_code: 'OFFER_CHANGED' as string | null,
    request_id: '0b1f4d1e-6f0a-4a63-9a48-3f1d2c9a7b10' as string | null,
    ...overrides,
  };
}

export function describeProblemReportPortContract(
  name: string,
  harness: () => ProblemReportContractHarness,
): void {
  describe(`ProblemReportPort contract: ${name}`, () => {
    let h: ProblemReportContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('findSettings', () => {
      it('answers null when no row was ever written', async () => {
        await expect(h.port().findSettings()).resolves.toBeNull();
      });

      it('answers the stored row as a plain row', async () => {
        const updatedAt = new Date('2026-11-09T03:00:00.000Z');
        await h.storeSettingsRaw({
          _id: SINGLETON,
          email: 'ops@gogocash.co',
          updated_by: ADMIN,
          updatedAt,
        });
        const row = await h.port().findSettings();
        expectPlainRow(row);
        expect(row).toEqual({
          _id: SINGLETON,
          email: 'ops@gogocash.co',
          updated_by: ADMIN,
          updatedAt,
        });
      });

      it('does not fill a default into a row stored without an email', async () => {
        await h.storeSettingsRaw({ _id: SINGLETON });
        const row = await h.port().findSettings();
        expect(row).toEqual({ _id: SINGLETON });
        expect(row).not.toHaveProperty('email');
      });
    });

    describe('setAddress', () => {
      it('creates the one row on the first call and answers it', async () => {
        const row = await h.port().setAddress('ops@gogocash.co', ADMIN);
        expectPlainRow(row);
        expect(row).toMatchObject({
          _id: SINGLETON,
          email: 'ops@gogocash.co',
          updated_by: ADMIN,
        });
        expect(row?.createdAt).toBeInstanceOf(Date);
        expect(row?.updatedAt).toBeInstanceOf(Date);
        expect(await h.storedSettings()).toEqual([
          expect.objectContaining({
            _id: SINGLETON,
            email: 'ops@gogocash.co',
            updated_by: ADMIN,
          }),
        ]);
      });

      it('updates the same row on the second call and keeps its creation time', async () => {
        const first = await h.port().setAddress('one@gogocash.co', ADMIN);
        const second = await h.port().setAddress('two@gogocash.co', 'admin-2');
        expect(second).toMatchObject({
          _id: SINGLETON,
          email: 'two@gogocash.co',
          updated_by: 'admin-2',
        });
        expect(second?.createdAt).toEqual(first?.createdAt);
        expect(second!.updatedAt!.getTime()).toBeGreaterThanOrEqual(
          first!.updatedAt!.getTime(),
        );
        expect(await h.storedSettings()).toHaveLength(1);
        await expect(h.port().findSettings()).resolves.toMatchObject({
          email: 'two@gogocash.co',
        });
      });

      it('clears the address with null and keeps the row', async () => {
        await h.port().setAddress('ops@gogocash.co', ADMIN);
        const row = await h.port().setAddress(null, ADMIN);
        expect(row).toMatchObject({ _id: SINGLETON, email: null });
        expect(await h.storedSettings()).toEqual([
          expect.objectContaining({ _id: SINGLETON, email: null }),
        ]);
      });

      it('stores null as the address when the first call clears it', async () => {
        await h.port().setAddress(null, ADMIN);
        expect(await h.storedSettings()).toEqual([
          expect.objectContaining({ _id: SINGLETON, email: null }),
        ]);
      });

      it('leaves one row when two first calls run at once, and neither throws', async () => {
        const results = await Promise.allSettled([
          h.port().setAddress('a@gogocash.co', 'admin-a'),
          h.port().setAddress('b@gogocash.co', 'admin-b'),
        ]);
        expect(results.map((r) => r.status)).toEqual([
          'fulfilled',
          'fulfilled',
        ]);
        const rows = await h.storedSettings();
        expect(rows).toHaveLength(1);
        expect(['a@gogocash.co', 'b@gogocash.co']).toContain(rows[0].email);
      });
    });

    describe('countRecordsSince', () => {
      it('counts only records written at or after the second, to the second', async () => {
        const base = 1_800_000_000;
        for (const seconds of [base - 1, base, base + 1, base + 100]) {
          await h.port().insertRecord(newRecord(idAt(seconds)));
        }
        // 500 ms into `base`: the second is what counts, so `base` is in.
        await expect(
          h.port().countRecordsSince(new Date(base * 1000 + 500)),
        ).resolves.toBe(3);
        await expect(
          h.port().countRecordsSince(new Date((base + 101) * 1000)),
        ).resolves.toBe(0);
      });

      it('answers 0 for an empty store', async () => {
        await expect(h.port().countRecordsSince(new Date(0))).resolves.toBe(0);
      });
    });

    describe('insertRecord', () => {
      it('stores the row with the caller id and the creation time', async () => {
        const id = idAt(1_800_000_000);
        await h.port().insertRecord(newRecord(id));
        expect(await h.storedRecords()).toEqual([
          {
            admin_id: ADMIN,
            route: '/brands/:id',
            error_code: 'OFFER_CHANGED',
            request_id: '0b1f4d1e-6f0a-4a63-9a48-3f1d2c9a7b10',
          },
        ]);
        await expect(
          h.port().countRecordsSince(new Date(1_800_000_000 * 1000)),
        ).resolves.toBe(1);
      });

      it('keeps null for an error code and a request id the report had none of', async () => {
        await h.port().insertRecord(
          newRecord(idAt(1_800_000_000), {
            error_code: null,
            request_id: null,
          }),
        );
        expect(await h.storedRecords()).toEqual([
          expect.objectContaining({ error_code: null, request_id: null }),
        ]);
      });

      it('applies the schema default of null to a missing error code and request id', async () => {
        const { error_code: _a, request_id: _b, ...bare } = newRecord(idAt(1));
        await h.port().insertRecord(bare as never);
        expect(await h.storedRecords()).toEqual([
          expect.objectContaining({ error_code: null, request_id: null }),
        ]);
      });

      it('refuses a row with no route and stores nothing', async () => {
        const { route: _route, ...noRoute } = newRecord(idAt(1));
        await expect(h.port().insertRecord(noRoute as never)).rejects.toThrow(
          /route/,
        );
        expect(await h.storedRecords()).toEqual([]);
      });
    });

    describe('deleteRecord', () => {
      it('deletes only the record with that id', async () => {
        const keep = idAt(1_800_000_000);
        const drop = idAt(1_800_000_001);
        await h.port().insertRecord(newRecord(keep));
        await h.port().insertRecord(newRecord(drop));
        await h.port().deleteRecord(drop);
        await expect(h.port().countRecordsSince(new Date(0))).resolves.toBe(1);
        await expect(
          h.port().countRecordsSince(new Date(1_800_000_001 * 1000)),
        ).resolves.toBe(0);
      });

      it('is not an error for an id that is not there', async () => {
        await expect(
          h.port().deleteRecord(idAt(1_800_000_000)),
        ).resolves.toBeUndefined();
      });
    });

    describe('a database failure', () => {
      it('makes every method throw, never an empty or zero answer', async () => {
        const broken = h.brokenPort();
        await expect(broken.findSettings()).rejects.toThrow();
        await expect(
          broken.setAddress('ops@gogocash.co', ADMIN),
        ).rejects.toThrow();
        await expect(broken.countRecordsSince(new Date(0))).rejects.toThrow();
        await expect(
          broken.insertRecord(newRecord(idAt(1_800_000_000))),
        ).rejects.toThrow();
        await expect(
          broken.deleteRecord(idAt(1_800_000_000)),
        ).rejects.toThrow();
      });
    });
  });
}
