import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  PartnerListAcceptance,
  PartnerListsPort,
} from './partner-lists.port';

/**
 * The contract every `PartnerListsPort` adapter keeps (#6402 Part 31). The
 * MongoDB adapter runs it on a real replica set and on in-memory stand-ins
 * for its model and connection (CI); a later store runs the same suite.
 *
 * Every read and write meets decoys: for each condition of a method, a row
 * that differs from the wanted row in that condition alone, stored BEFORE the
 * wanted row, which the call must leave out or leave alone. Each branch of
 * the accept's "last good list is older" condition has a row that matches
 * through it alone, and its time bound has a row on it and on each side of
 * it. Each enum value the refusal reason can hold has a decoy. The write
 * runs in a run that commits and in one that fails after it, which must
 * leave the store as it was. A store failure is a rejection from every
 * method, never an empty list, a null or `'stale'`.
 *
 * Rows keep the store's own values: `_id` is the partner's source name, and
 * every other stored value comes back as stored, odd ones included.
 */
type Row = Record<string, unknown>;

export interface PartnerListsContractHarness {
  port(): PartnerListsPort;
  /** The transaction port of the same store. */
  transactions(): TransactionPort;
  /** Empties the baselines. */
  reset(): Promise<void>;
  /** Stores rows outside the port, as given, in the order given. */
  insert(rows: Row[]): Promise<void>;
  /** The baselines as stored, every field, read outside any run, in stored order. */
  stored(): Promise<Row[]>;
  /** A port whose database fails every read and every write. */
  brokenPort(): PartnerListsPort;
  /** True only for the broken store's own failure, never for another error. */
  isStoreDownError(error: unknown): boolean;
}

/**
 * What a call fails with. It must fail: a call that answers instead returns a
 * marker the caller's `expect` rejects, so a swallowed store error cannot pass.
 */
const ANSWERED = Symbol('answered instead of failing');
async function failureOf(call: () => unknown): Promise<unknown> {
  try {
    await call();
  } catch (error) {
    return error;
  }
  return ANSWERED;
}

const STAMP = new Date('2026-11-01T00:00:00.000Z');
const GOOD_AT = new Date('2026-11-10T00:00:00.000Z');
const REFUSED_AT = new Date('2026-11-12T00:00:00.000Z');
const ACCEPTED_AT = new Date('2026-11-15T05:00:00.000Z');
const ms = (date: Date, offset: number) => new Date(date.getTime() + offset);
const AFTER_THE_WORK = new Error('the run fails after its work is done');

/** A partner whose short list of 300 (of a good 500) waits to be accepted. */
function pending(id: string, extra: Row = {}): Row {
  return {
    _id: id,
    last_good_count: 500,
    last_good_at: GOOD_AT,
    last_refused_count: 300,
    last_refused_at: REFUSED_AT,
    last_refused_why: 'short_list',
    createdAt: STAMP,
    updatedAt: STAMP,
    ...extra,
  };
}

/** `row` without the named keys (a stored row that never had them). */
function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

const ACCEPTANCE: PartnerListAcceptance = {
  refusedAt: REFUSED_AT,
  refusedCount: 300,
  previousCount: 500,
  acceptedAt: ACCEPTED_AT,
  acceptedById: 'synthetic-admin-1',
  acceptedByLabel: 'synthetic-admin-1@example.invalid',
  reason: 'Checked with the partner: the smaller list is real',
};

/** The fields an accept of `acceptance` writes onto the partner's row. */
function acceptedFields(acceptance: PartnerListAcceptance): Row {
  return {
    last_good_count: acceptance.refusedCount,
    last_good_at: acceptance.refusedAt,
    accepted_count: acceptance.refusedCount,
    accepted_previous_count: acceptance.previousCount,
    accepted_refused_at: acceptance.refusedAt,
    accepted_at: acceptance.acceptedAt,
    accepted_by_id: acceptance.acceptedById.slice(0, 128),
    accepted_by_label: acceptance.acceptedByLabel.slice(0, 320),
    accepted_reason: acceptance.reason,
  };
}

/** `row` with its store-stamped update time left out of a comparison. */
function withoutStamp(row: Row | undefined): Row | undefined {
  if (!row) return row;
  const { updatedAt: _updatedAt, ...rest } = row;
  return rest;
}

const byId = (rows: Row[]) =>
  [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));

export function describePartnerListsPortContract(
  name: string,
  makeHarness: () => PartnerListsContractHarness,
): void {
  describe(`PartnerListsPort contract (${name})`, () => {
    const h = makeHarness();
    const port = () => h.port();

    beforeEach(async () => {
      await h.reset();
    });

    /** Runs one accept in a run that commits, and answers what it answered. */
    const acceptInRun = (
      source: string,
      acceptance: PartnerListAcceptance = ACCEPTANCE,
    ) =>
      h
        .transactions()
        .run((tx: TransactionToken) =>
          port().acceptRefusedList(source, acceptance, tx),
        );

    describe('listBaselines', () => {
      it("answers the named partners' rows, each once, every field as stored, and never another partner's row (stored first)", async () => {
        const decoy = pending('accesstrade');
        const optimise = pending('optimise', {
          accepted_count: 280,
          accepted_by_id: 'synthetic-admin-0',
        });
        const involve = pending('involve', { last_refused_why: 'other' });
        await h.insert([decoy, optimise, involve]);

        const rows = await port().listBaselines(['involve', 'optimise']);

        expectPlainRow(rows);
        expect(byId(rows)).toEqual(byId([involve, optimise]));
      });

      it('finds each named partner through its own name alone', async () => {
        await h.insert([pending('optimise'), pending('involve')]);
        expect(await port().listBaselines(['involve'])).toEqual([
          pending('involve'),
        ]);
        expect(await port().listBaselines(['optimise'])).toEqual([
          pending('optimise'),
        ]);
      });

      it('leaves out a named partner with no row, and answers an empty list when none has one', async () => {
        await h.insert([pending('accesstrade'), pending('optimise')]);
        expect(await port().listBaselines(['involve', 'optimise'])).toEqual([
          pending('optimise'),
        ]);
        expect(await port().listBaselines(['involve'])).toEqual([]);
      });

      it('hands odd stored values over as stored, for the service to judge', async () => {
        const odd = {
          _id: 'involve',
          last_good_count: 0,
          last_good_at: 'not a date',
          last_refused_count: -1,
          last_refused_at: '2026-11-12T00:00:00.000Z',
          last_refused_why: 'short_list',
          accepted_count: 'x',
          accepted_previous_count: 2.5,
          accepted_at: null,
          accepted_by_label: 42,
        };
        await h.insert([odd]);
        expect(await port().listBaselines(['involve'])).toEqual([odd]);
      });

      it('rejects when the store fails', async () => {
        const error = await failureOf(() =>
          h.brokenPort().listBaselines(['involve', 'optimise']),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('readBaseline', () => {
      it("answers the partner's row, every field as stored, never another partner's (stored first)", async () => {
        const wanted = pending('optimise', { accepted_reason: 'an older one' });
        await h.insert([pending('involve'), wanted]);
        const row = await port().readBaseline('optimise', null);
        expectPlainRow(row);
        expect(row).toEqual(wanted);
      });

      it('answers null for a partner with no row', async () => {
        await h.insert([pending('involve')]);
        expect(await port().readBaseline('optimise', null)).toBeNull();
      });

      it("reads inside a run with its token, seeing the run's own write; a read without the token sees the stored row", async () => {
        const stored = pending('optimise');
        await h.insert([stored]);
        const seen = await h.transactions().run(async (tx) => {
          expect(
            await port().acceptRefusedList('optimise', ACCEPTANCE, tx),
          ).toBe('accepted');
          return {
            inRun: await port().readBaseline('optimise', tx),
            outside: await port().readBaseline('optimise', null),
          };
        });
        expect(withoutStamp(seen.inRun ?? undefined)).toEqual(
          withoutStamp({ ...stored, ...acceptedFields(ACCEPTANCE) }),
        );
        expect(seen.outside).toEqual(stored);
      });

      it('rejects when the store fails, outside a run and inside one', async () => {
        expect(
          h.isStoreDownError(
            await failureOf(() =>
              h.brokenPort().readBaseline('optimise', null),
            ),
          ),
        ).toBe(true);
        expect(
          h.isStoreDownError(
            await failureOf(() =>
              h
                .transactions()
                .run((tx) => h.brokenPort().readBaseline('optimise', tx)),
            ),
          ),
        ).toBe(true);
      });
    });

    describe('acceptRefusedList', () => {
      it("makes the pending refused list the last good list and records the accept on that partner's row alone", async () => {
        // Another partner with the very same refusal, stored first.
        const decoy = pending('involve');
        const wanted = pending('optimise');
        await h.insert([decoy, wanted]);

        expect(await acceptInRun('optimise')).toBe('accepted');

        const [storedDecoy, storedWanted] = await h.stored();
        expect(storedDecoy).toEqual(decoy);
        expect(withoutStamp(storedWanted)).toEqual(
          withoutStamp({ ...wanted, ...acceptedFields(ACCEPTANCE) }),
        );
        expect(storedWanted.updatedAt).toBeInstanceOf(Date);
      });

      it('stores a previous count of null as null', async () => {
        const wanted = without(
          pending('optimise'),
          'last_good_count',
          'last_good_at',
        );
        await h.insert([wanted]);
        const acceptance = { ...ACCEPTANCE, previousCount: null };
        expect(await acceptInRun('optimise', acceptance)).toBe('accepted');
        const [row] = await h.stored();
        expect(withoutStamp(row)).toEqual(
          withoutStamp({ ...wanted, ...acceptedFields(acceptance) }),
        );
        expect(row.accepted_previous_count).toBeNull();
      });

      // Each row differs from a pending refusal of 300 at REFUSED_AT in one
      // condition alone: the write must not land on it.
      const stale: Array<[string, Row]> = [
        ['a refusal read 1 ms later', { last_refused_at: ms(REFUSED_AT, 1) }],
        [
          'a refusal read 1 ms earlier',
          { last_refused_at: ms(REFUSED_AT, -1) },
        ],
        ['a refusal of one brand more', { last_refused_count: 301 }],
        ['a refusal of one brand fewer', { last_refused_count: 299 }],
        [
          'a list cut short at its page budget',
          { last_refused_why: 'feed_incomplete' },
        ],
        [
          'a refusal reason the guard never writes',
          { last_refused_why: 'other' },
        ],
        ['a refusal reason of null', { last_refused_why: null }],
        [
          'a last good list read at the refusal time',
          { last_good_at: REFUSED_AT },
        ],
        [
          'a last good list read 1 ms after the refusal',
          { last_good_at: ms(REFUSED_AT, 1) },
        ],
        ['a last good list whose time is text', { last_good_at: 'not a date' }],
      ];
      it.each(stale)(
        'answers stale and changes nothing for %s',
        async (_name, change) => {
          const row = pending('optimise', change);
          await h.insert([row]);
          expect(await acceptInRun('optimise')).toBe('stale');
          expect(await h.stored()).toEqual([row]);
        },
      );

      it('answers stale and changes nothing for a refusal with no reason stored', async () => {
        const row = without(pending('optimise'), 'last_refused_why');
        await h.insert([row]);
        expect(await acceptInRun('optimise')).toBe('stale');
        expect(await h.stored()).toEqual([row]);
      });

      // Each branch of "the last good list is older than the refusal" has a
      // row that matches through it alone.
      const older: Array<[string, Row]> = [
        [
          'no last good time stored',
          without(pending('optimise'), 'last_good_at'),
        ],
        [
          'a last good time of null',
          pending('optimise', { last_good_at: null }),
        ],
        [
          'a last good time 1 ms before the refusal',
          pending('optimise', { last_good_at: ms(REFUSED_AT, -1) }),
        ],
      ];
      it.each(older)('accepts over %s', async (_name, row) => {
        await h.insert([row]);
        expect(await acceptInRun('optimise')).toBe('accepted');
        const [stored] = await h.stored();
        expect(withoutStamp(stored)).toEqual(
          withoutStamp({ ...row, ...acceptedFields(ACCEPTANCE) }),
        );
      });

      it('answers stale for a partner with no row, and creates none', async () => {
        await h.insert([pending('involve')]);
        expect(await acceptInRun('optimise')).toBe('stale');
        expect(await h.stored()).toEqual([pending('involve')]);
      });

      it("keeps the first 128 characters of the admin's id and the first 320 of the label, and a value at the limit whole", async () => {
        await h.insert([pending('optimise'), pending('involve')]);
        const long = {
          ...ACCEPTANCE,
          acceptedById: 'i'.repeat(200),
          acceptedByLabel: 'l'.repeat(400),
        };
        const atLimit = {
          ...ACCEPTANCE,
          acceptedById: 'j'.repeat(128),
          acceptedByLabel: 'm'.repeat(320),
        };
        expect(await acceptInRun('optimise', long)).toBe('accepted');
        expect(await acceptInRun('involve', atLimit)).toBe('accepted');
        const [optimise, involve] = await h.stored();
        expect(optimise.accepted_by_id).toBe('i'.repeat(128));
        expect(optimise.accepted_by_label).toBe('l'.repeat(320));
        expect(involve.accepted_by_id).toBe('j'.repeat(128));
        expect(involve.accepted_by_label).toBe('m'.repeat(320));
      });

      it('writes inside the run: a run that fails after the write leaves the row as it was', async () => {
        const row = pending('optimise');
        await h.insert([row]);
        const error = await failureOf(() =>
          h.transactions().run(async (tx) => {
            await port().acceptRefusedList('optimise', ACCEPTANCE, tx);
            throw AFTER_THE_WORK;
          }),
        );
        expect(error).toBe(AFTER_THE_WORK);
        expect(await h.stored()).toEqual([row]);
      });

      it('rejects when the store fails, and the run with it', async () => {
        const error = await failureOf(() =>
          h
            .transactions()
            .run((tx) =>
              h.brokenPort().acceptRefusedList('optimise', ACCEPTANCE, tx),
            ),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });
  });
}
