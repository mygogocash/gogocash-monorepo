import { Types } from 'mongoose';

import {
  runWithWriteFence,
  WriteFenceLostError,
  type WriteFence,
} from 'src/common/scheduler-lock/scheduler-fence';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  CachedDeeplinkIdentity,
  StuckReservationAdoption,
  StuckReservationRecord,
  StuckReservationsPort,
} from './stuck-reservations.port';

/**
 * The contract every `StuckReservationsPort` adapter keeps (#6402 Part 32).
 * The MongoDB adapter runs it on a real replica set and on in-memory
 * stand-ins for its model and connection (CI); a later store runs the same
 * suite.
 *
 * Every read and write meets decoys: for each condition of a method, a row
 * that differs from the wanted row in that condition alone, which the call
 * must leave out or leave alone. A decoy that could be answered instead of
 * the wanted row is stored BEFORE it. Each write runs in a run that commits,
 * in one that fails after it (which must leave the store as it was), and in
 * two runs at once (exactly one wins). A read with a token sees its run: the
 * run's own write, and not a row stored outside the run after the run read.
 * A store failure is a rejection from every method, never an empty list, a
 * null or a refusal.
 *
 * Rows keep the store's own values: an absent field stays absent, a stored
 * null stays null, ids and times keep their types.
 */
type Row = Record<string, unknown>;

export interface StuckReservationsContractHarness {
  port(): StuckReservationsPort;
  /** The transaction port of the same store. */
  transactions(): TransactionPort;
  /** Empties the reservations and the cached links. */
  reset(): Promise<void>;
  /** Stores reservations outside the port, as given, in the order given. */
  insertReservations(rows: Row[]): Promise<void>;
  /** Stores cached links outside the port, as given, in the order given. */
  insertDeeplinks(rows: Row[]): Promise<void>;
  /** Changes one stored reservation outside the port and outside any run. */
  changeReservation(id: string, set: Row, unset?: string[]): Promise<void>;
  /** The reservations as stored, every field, outside any run, in stored order. */
  storedReservations(): Promise<Row[]>;
  /** A port whose database fails every read and every write. */
  brokenPort(): StuckReservationsPort;
  /** True only for the broken store's own failure, never for another error. */
  isStoreDownError(error: unknown): boolean;
  /** Whether the backing store allows duplicate deeplinks with the same identity (true in MongoDB; false under PG unique index `affiliate_destination_identity_unique_v1`). */
  supportsDuplicateCachedDeeplinks?: boolean;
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

const CUTOFF = new Date('2026-11-15T05:00:00.000Z');
const AT = new Date('2026-11-15T05:30:00.000Z');
const HOUR = 60 * 60 * 1000;
const ms = (date: Date, offset: number) => new Date(date.getTime() + offset);
const AFTER_THE_WORK = new Error('the run fails after its work is done');
const TRACKED = 'https://invol.co/contract-adopted';

const member = (n: number) =>
  new Types.ObjectId(`66a32000000000000000${String(n).padStart(4, '0')}`);
const reservationId = (n: number) =>
  `contract-reservation-${String(n).padStart(4, '0')}`;

/**
 * A stuck reservation: started, its lease three hours before the cutoff,
 * alerted, no provider answer code and no tracked link. `n` fixes its id,
 * member, programme, merchant and destination; `extra` changes what a case
 * needs.
 */
function stuck(n: number, extra: Row = {}): Row {
  return {
    _id: reservationId(n),
    source: 'involve',
    user_id: member(n),
    offer_id: 7000 + n,
    merchant_id: 900 + n,
    destination_url: `https://example.invalid/contract-${n}`,
    destination_hash: `hash-${n}`,
    status: 'provider_started',
    owner_token: `owner-${n}`,
    attempt_token: `attempt-${n}`,
    lease_expires_at: ms(CUTOFF, -3 * HOUR),
    created_at: ms(CUTOFF, -5 * HOUR),
    updated_at: ms(CUTOFF, -4 * HOUR),
    ops_alerted_at: ms(CUTOFF, -HOUR),
    ...extra,
  };
}

/** A twin of `row` under another id: same identity, same state. */
function twin(row: Row, id: string): Row {
  return { ...row, _id: id };
}

/** The cached link stored under the identity of reservation `row`. */
function linkFor(row: Row, n: number, extra: Row = {}): Row {
  return {
    _id: new Types.ObjectId(
      `66a33000000000000000${String(n).padStart(4, '0')}`,
    ),
    source: row.source,
    user_id: row.user_id,
    offer_id: row.offer_id,
    merchant_id: row.merchant_id,
    destination_hash: row.destination_hash,
    destination_url: row.destination_url,
    deeplink: `https://invol.co/contract-link-${n}`,
    ...extra,
  };
}

const identityOf = (row: Row) =>
  ({
    source: row.source,
    user_id: row.user_id,
    offer_id: row.offer_id,
    merchant_id: row.merchant_id,
    destination_hash: row.destination_hash,
  }) as unknown as CachedDeeplinkIdentity;

const asRecord = (row: Row) => row as unknown as StuckReservationRecord;

/** Each condition of the identity fence, broken alone on the stored row. */
const FENCE_BREAKS: Array<[string, Row]> = [
  ['the status moved on', { status: 'provider_succeeded' }],
  ['the source changed', { source: 'other' }],
  ['the member changed', { user_id: member(99) }],
  ['the member is stored as its text', { user_id: member(1).toHexString() }],
  ['the programme changed', { offer_id: 7999 }],
  ['the merchant changed', { merchant_id: 999 }],
  ['the destination hash changed', { destination_hash: 'hash-other' }],
  [
    'the destination changed',
    { destination_url: 'https://example.invalid/other' },
  ],
  ['a provider answer code arrived', { provider_status_code: 500 }],
  ['a provider answer code of null arrived', { provider_status_code: null }],
  ['a tracked link arrived', { tracked_deeplink: TRACKED }],
  ['a tracked link of null arrived', { tracked_deeplink: null }],
];

export function describeStuckReservationsPortContract(
  name: string,
  makeHarness: () => StuckReservationsContractHarness,
): void {
  describe(`StuckReservationsPort contract (${name})`, () => {
    const h = makeHarness();
    const port = () => h.port();
    const run = <T>(fn: (tx: TransactionToken) => Promise<T>) =>
      h.transactions().run(fn);

    beforeEach(async () => {
      await h.reset();
    });

    const adoption = (
      row: Row,
      extra: Partial<StuckReservationAdoption> = {},
    ): StuckReservationAdoption => ({
      id: String(row._id),
      seen: asRecord(row),
      cutoff: CUTOFF,
      trackedDeeplink: TRACKED,
      at: AT,
      ...extra,
    });

    /** The row as an adoption leaves it. */
    const adopted = (row: Row): Row => {
      const { ops_alerted_at: _alerted, ...rest } = row;
      return {
        ...rest,
        status: 'provider_succeeded',
        tracked_deeplink: TRACKED,
        provider_succeeded_at: AT,
        updated_at: AT,
      };
    };

    /** The row as a release leaves it. */
    const released = (row: Row): Row => {
      const { ops_alerted_at: _alerted, ...rest } = row;
      return { ...rest, status: 'provider_rejected', updated_at: AT };
    };

    describe('listStartedLeasedBy', () => {
      it('answers the started rows whose lease ended by the cutoff, the one ending exactly at it included, every field as stored, in stored order', async () => {
        const inGrace = stuck(1, { lease_expires_at: ms(CUTOFF, 1) });
        const rejected = stuck(2, { status: 'provider_rejected' });
        const succeeded = stuck(3, { status: 'provider_succeeded' });
        const noLease = stuck(4);
        delete noLease.lease_expires_at;
        const leaseAsText = stuck(5, {
          lease_expires_at: ms(CUTOFF, -HOUR).toISOString(),
        });
        const atCutoff = stuck(6, { lease_expires_at: CUTOFF });
        const old = stuck(7, { provider_status_code: null });
        delete old.ops_alerted_at;
        await h.insertReservations([
          inGrace,
          rejected,
          succeeded,
          noLease,
          leaseAsText,
          atCutoff,
          old,
        ]);

        const rows = await port().listStartedLeasedBy(CUTOFF);

        expectPlainRow(rows);
        expect(rows).toStrictEqual([atCutoff, old]);
      });

      it('answers an empty list when no row is stuck', async () => {
        await h.insertReservations([
          stuck(1, { lease_expires_at: ms(CUTOFF, 1) }),
        ]);
        expect(await port().listStartedLeasedBy(CUTOFF)).toStrictEqual([]);
      });

      it('rejects when the store fails', async () => {
        const error = await failureOf(() =>
          h.brokenPort().listStartedLeasedBy(CUTOFF),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('findCachedDeeplinks', () => {
      const row = stuck(1);
      const decoys: Array<[string, Row]> = [
        ['another source', { source: 'other' }],
        ['another member', { user_id: member(2) }],
        ["the member's id as text", { user_id: member(1).toHexString() }],
        ['another programme', { offer_id: 7002 }],
        ['the programme as text', { offer_id: '7001' }],
        ['another merchant', { merchant_id: 902 }],
        ['another destination hash', { destination_hash: 'hash-2' }],
      ];

      it('answers the one link stored under exactly the identity, every field as stored, never a link that differs in one value (stored first)', async () => {
        const target = linkFor(row, 50);
        const batchDecoys =
          h.supportsDuplicateCachedDeeplinks === false
            ? decoys.filter(([label]) => label !== "the member's id as text")
            : decoys;
        await h.insertDeeplinks([
          ...batchDecoys.map(([, extra], i) => linkFor(row, 10 + i, extra)),
          target,
        ]);

        const rows = await port().findCachedDeeplinks(identityOf(row));

        expectPlainRow(rows);
        expect(rows).toStrictEqual([target]);
      });

      it.each(decoys)(
        'answers no link when the only one stored has %s',
        async (_name, extra) => {
          await h.insertDeeplinks([linkFor(row, 10, extra)]);
          expect(
            await port().findCachedDeeplinks(identityOf(row)),
          ).toStrictEqual([]);
        },
      );

      it('answers at most two links, the first two stored, when more share the identity', async () => {
        if (h.supportsDuplicateCachedDeeplinks === false) return;
        const links = [linkFor(row, 1), linkFor(row, 2), linkFor(row, 3)];
        await h.insertDeeplinks(links);
        expect(await port().findCachedDeeplinks(identityOf(row))).toStrictEqual(
          links.slice(0, 2),
        );
      });

      it('answers both when exactly two share the identity', async () => {
        if (h.supportsDuplicateCachedDeeplinks === false) return;
        const links = [linkFor(row, 1), linkFor(row, 2)];
        await h.insertDeeplinks(links);
        expect(await port().findCachedDeeplinks(identityOf(row))).toStrictEqual(
          links,
        );
      });

      it('reads inside the run with its token: a link stored outside the run after the run read is not seen in it, and is seen without the token', async () => {
        await h.insertReservations([row]);
        const seen = await run(async (tx) => {
          await port().findAdoptable(String(row._id), CUTOFF, tx);
          await h.insertDeeplinks([linkFor(row, 1)]);
          return {
            inRun: await port().findCachedDeeplinks(identityOf(row), tx),
            outside: await port().findCachedDeeplinks(identityOf(row)),
          };
        });
        expect(seen.inRun).toStrictEqual([]);
        expect(seen.outside).toStrictEqual([linkFor(row, 1)]);
      });

      it('rejects when the store fails, outside a run and inside one', async () => {
        const outside = await failureOf(() =>
          h.brokenPort().findCachedDeeplinks(identityOf(row)),
        );
        expect(h.isStoreDownError(outside)).toBe(true);
        const inside = await failureOf(() =>
          run((tx) => h.brokenPort().findCachedDeeplinks(identityOf(row), tx)),
        );
        expect(h.isStoreDownError(inside)).toBe(true);
      });
    });

    describe('findReservation', () => {
      it('answers the row stored under the id, every field as stored, never another (stored first)', async () => {
        const target = stuck(2, { status: 'committed' });
        await h.insertReservations([stuck(1), target]);
        const found = await port().findReservation(reservationId(2));
        expectPlainRow(found);
        expect(found).toStrictEqual(target);
      });

      it('answers null for an id with no row', async () => {
        await h.insertReservations([stuck(1)]);
        expect(await port().findReservation(reservationId(9))).toBeNull();
      });

      it('rejects when the store fails', async () => {
        const error = await failureOf(() =>
          h.brokenPort().findReservation(reservationId(1)),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('findAdoptable', () => {
      it('answers the row while it is started and its lease ended by the cutoff, never another stuck row (stored first)', async () => {
        const target = stuck(2, { lease_expires_at: CUTOFF });
        await h.insertReservations([stuck(1), target]);
        const found = await run((tx) =>
          port().findAdoptable(reservationId(2), CUTOFF, tx),
        );
        expectPlainRow(found);
        expect(found).toStrictEqual(target);
      });

      it.each<[string, Row]>([
        ['its status moved on', { status: 'provider_succeeded' }],
        [
          'its lease ends a millisecond after the cutoff',
          { lease_expires_at: ms(CUTOFF, 1) },
        ],
      ])('answers null when %s', async (_name, extra) => {
        await h.insertReservations([stuck(1), stuck(2, extra)]);
        expect(
          await run((tx) => port().findAdoptable(reservationId(2), CUTOFF, tx)),
        ).toBeNull();
      });

      it("reads inside the run with its token: it sees the run's own write, and a read outside the run does not", async () => {
        const row = stuck(1);
        await h.insertReservations([row]);
        const seen = await run(async (tx) => {
          await port().releaseAsRejected(
            reservationId(1),
            asRecord(row),
            AT,
            tx,
          );
          return {
            inRun: await port().findAdoptable(reservationId(1), CUTOFF, tx),
            outside: await port().findReservation(reservationId(1)),
          };
        });
        expect(seen.inRun).toBeNull();
        expect(seen.outside).toStrictEqual(row);
      });

      it('rejects when the store fails', async () => {
        const error = await failureOf(() =>
          run((tx) =>
            h.brokenPort().findAdoptable(reservationId(1), CUTOFF, tx),
          ),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('findUnchanged', () => {
      it('answers the row while it is still the row seen, never its twin under another id (stored first)', async () => {
        const target = stuck(1, { provider_status_code: null });
        await h.insertReservations([twin(target, reservationId(9)), target]);
        const found = await run((tx) =>
          port().findUnchanged(reservationId(1), asRecord(target), tx),
        );
        expectPlainRow(found);
        expect(found).toStrictEqual(target);
      });

      it.each(FENCE_BREAKS)('answers null when %s', async (_name, change) => {
        const seen = stuck(1);
        await h.insertReservations([seen]);
        await h.changeReservation(reservationId(1), change);
        expect(
          await run((tx) =>
            port().findUnchanged(reservationId(1), asRecord(seen), tx),
          ),
        ).toBeNull();
      });

      it('answers null when the lease time changed', async () => {
        const seen = stuck(1);
        await h.insertReservations([seen]);
        await h.changeReservation(reservationId(1), {
          lease_expires_at: ms(CUTOFF, -2 * HOUR),
        });
        expect(
          await run((tx) =>
            port().findUnchanged(reservationId(1), asRecord(seen), tx),
          ),
        ).toBeNull();
      });

      it('answers the row seen with a provider answer code of null after the field was removed: null matches a missing field, as MongoDB reads it', async () => {
        const seen = stuck(1, { provider_status_code: null });
        await h.insertReservations([seen]);
        await h.changeReservation(reservationId(1), {}, [
          'provider_status_code',
        ]);
        const { provider_status_code: _code, ...stored } = seen;
        expect(
          await run((tx) =>
            port().findUnchanged(reservationId(1), asRecord(seen), tx),
          ),
        ).toStrictEqual(stored);
      });

      it("reads inside the run with its token: it sees the run's own write", async () => {
        const row = stuck(1);
        await h.insertReservations([row]);
        const inRun = await run(async (tx) => {
          await port().releaseAsRejected(
            reservationId(1),
            asRecord(row),
            AT,
            tx,
          );
          return port().findUnchanged(reservationId(1), asRecord(row), tx);
        });
        expect(inRun).toBeNull();
      });

      it('rejects when the store fails', async () => {
        const error = await failureOf(() =>
          run((tx) =>
            h
              .brokenPort()
              .findUnchanged(reservationId(1), asRecord(stuck(1)), tx),
          ),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('adoptTrackedDeeplink', () => {
      it('adopts the link on that row alone: succeeded, the link, the time twice, the alert stamp dropped, every other field kept', async () => {
        const row = stuck(1, { lease_expires_at: CUTOFF });
        const other = twin(row, reservationId(0));
        await h.insertReservations([other, row]);

        const answer = await run((tx) =>
          port().adoptTrackedDeeplink(adoption(row), tx),
        );

        expect(answer).toBe('adopted');
        expect(await h.storedReservations()).toStrictEqual([
          other,
          adopted(row),
        ]);
      });

      it('adopts a row seen with a provider answer code of null while it is still null', async () => {
        const row = stuck(1, { provider_status_code: null });
        await h.insertReservations([row]);
        expect(
          await run((tx) => port().adoptTrackedDeeplink(adoption(row), tx)),
        ).toBe('adopted');
        expect(await h.storedReservations()).toStrictEqual([adopted(row)]);
      });

      it.each(FENCE_BREAKS)(
        'answers not_adopted and changes nothing when %s',
        async (_name, change) => {
          const seen = stuck(1);
          await h.insertReservations([seen]);
          await h.changeReservation(reservationId(1), change);
          const before = await h.storedReservations();
          expect(
            await run((tx) => port().adoptTrackedDeeplink(adoption(seen), tx)),
          ).toBe('not_adopted');
          expect(await h.storedReservations()).toStrictEqual(before);
        },
      );

      it('answers not_adopted and changes nothing when the lease ends a millisecond after the cutoff', async () => {
        const row = stuck(1, { lease_expires_at: ms(CUTOFF, 1) });
        await h.insertReservations([row]);
        expect(
          await run((tx) => port().adoptTrackedDeeplink(adoption(row), tx)),
        ).toBe('not_adopted');
        expect(await h.storedReservations()).toStrictEqual([row]);
      });

      it('adopts a row whose lease moved but still ended by the cutoff', async () => {
        const seen = stuck(1);
        await h.insertReservations([seen]);
        await h.changeReservation(reservationId(1), {
          lease_expires_at: ms(CUTOFF, -2 * HOUR),
        });
        expect(
          await run((tx) => port().adoptTrackedDeeplink(adoption(seen), tx)),
        ).toBe('adopted');
      });

      it('answers not_adopted for an id with no row, and creates none', async () => {
        const seen = stuck(1);
        expect(
          await run((tx) => port().adoptTrackedDeeplink(adoption(seen), tx)),
        ).toBe('not_adopted');
        expect(await h.storedReservations()).toStrictEqual([]);
      });

      it('writes inside the run: a run that fails after the write leaves the row as it was', async () => {
        const row = stuck(1);
        await h.insertReservations([row]);
        let answer: unknown;
        const error = await failureOf(() =>
          run(async (tx) => {
            answer = await port().adoptTrackedDeeplink(adoption(row), tx);
            throw AFTER_THE_WORK;
          }),
        );
        expect(answer).toBe('adopted');
        expect(error).toBe(AFTER_THE_WORK);
        expect(await h.storedReservations()).toStrictEqual([row]);
      });

      it('adopts once when two runs adopt the same row at the same time', async () => {
        const row = stuck(1);
        await h.insertReservations([row]);
        const answers = await Promise.all([
          run((tx) => port().adoptTrackedDeeplink(adoption(row), tx)),
          run((tx) => port().adoptTrackedDeeplink(adoption(row), tx)),
        ]);
        expect([...answers].sort()).toEqual(['adopted', 'not_adopted']);
        expect(await h.storedReservations()).toStrictEqual([adopted(row)]);
      });

      it('rejects when the store fails, and the run with it', async () => {
        const error = await failureOf(() =>
          run((tx) =>
            h.brokenPort().adoptTrackedDeeplink(adoption(stuck(1)), tx),
          ),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('releaseAsRejected', () => {
      it('releases that row alone: rejected, the time, the alert stamp dropped, every other field kept', async () => {
        const row = stuck(1);
        const other = twin(row, reservationId(0));
        await h.insertReservations([other, row]);

        const answer = await run((tx) =>
          port().releaseAsRejected(reservationId(1), asRecord(row), AT, tx),
        );

        expect(answer).toBe('released');
        expect(await h.storedReservations()).toStrictEqual([
          other,
          released(row),
        ]);
      });

      it('releases a row seen with a provider answer code of null while it is still null', async () => {
        const row = stuck(1, { provider_status_code: null });
        await h.insertReservations([row]);
        expect(
          await run((tx) =>
            port().releaseAsRejected(reservationId(1), asRecord(row), AT, tx),
          ),
        ).toBe('released');
        expect(await h.storedReservations()).toStrictEqual([released(row)]);
      });

      it.each(FENCE_BREAKS)(
        'answers fence_lost and changes nothing when %s',
        async (_name, change) => {
          const seen = stuck(1);
          await h.insertReservations([seen]);
          await h.changeReservation(reservationId(1), change);
          const before = await h.storedReservations();
          expect(
            await run((tx) =>
              port().releaseAsRejected(
                reservationId(1),
                asRecord(seen),
                AT,
                tx,
              ),
            ),
          ).toBe('fence_lost');
          expect(await h.storedReservations()).toStrictEqual(before);
        },
      );

      it('answers fence_lost and changes nothing when the lease time changed', async () => {
        const seen = stuck(1);
        await h.insertReservations([seen]);
        await h.changeReservation(reservationId(1), {
          lease_expires_at: ms(CUTOFF, -2 * HOUR),
        });
        const before = await h.storedReservations();
        expect(
          await run((tx) =>
            port().releaseAsRejected(reservationId(1), asRecord(seen), AT, tx),
          ),
        ).toBe('fence_lost');
        expect(await h.storedReservations()).toStrictEqual(before);
      });

      it('answers fence_lost for an id with no row, and creates none', async () => {
        expect(
          await run((tx) =>
            port().releaseAsRejected(
              reservationId(1),
              asRecord(stuck(1)),
              AT,
              tx,
            ),
          ),
        ).toBe('fence_lost');
        expect(await h.storedReservations()).toStrictEqual([]);
      });

      it('writes inside the run: a run that fails after the write leaves the row as it was', async () => {
        const row = stuck(1);
        await h.insertReservations([row]);
        let answer: unknown;
        const error = await failureOf(() =>
          run(async (tx) => {
            answer = await port().releaseAsRejected(
              reservationId(1),
              asRecord(row),
              AT,
              tx,
            );
            throw AFTER_THE_WORK;
          }),
        );
        expect(answer).toBe('released');
        expect(error).toBe(AFTER_THE_WORK);
        expect(await h.storedReservations()).toStrictEqual([row]);
      });

      it('releases once when two runs release the same row at the same time', async () => {
        const row = stuck(1);
        await h.insertReservations([row]);
        const answers = await Promise.all([
          run((tx) =>
            port().releaseAsRejected(reservationId(1), asRecord(row), AT, tx),
          ),
          run((tx) =>
            port().releaseAsRejected(reservationId(1), asRecord(row), AT, tx),
          ),
        ]);
        expect([...answers].sort()).toEqual(['fence_lost', 'released']);
        expect(await h.storedReservations()).toStrictEqual([released(row)]);
      });

      it('rejects when the store fails, and the run with it', async () => {
        const error = await failureOf(() =>
          run((tx) =>
            h
              .brokenPort()
              .releaseAsRejected(reservationId(1), asRecord(stuck(1)), AT, tx),
          ),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('assertWriteFence', () => {
      /** A fence that counts the checks it is asked for, and holds or refuses. */
      const fence = (holds: boolean) => {
        const asked: unknown[] = [];
        const value: WriteFence = {
          assertInSession: (session) => {
            asked.push(session);
            return holds
              ? Promise.resolve()
              : Promise.reject(new WriteFenceLostError());
          },
          assertHeld: () => Promise.reject(new Error('never a plain read')),
        };
        return { value, asked };
      };

      it('outside a fenced run writes nothing and lets the run commit', async () => {
        const row = stuck(1);
        await h.insertReservations([row]);
        const answer = await run(async (tx) => {
          await port().assertWriteFence(tx);
          return port().releaseAsRejected(
            reservationId(1),
            asRecord(row),
            AT,
            tx,
          );
        });
        expect(answer).toBe('released');
        expect(await h.storedReservations()).toStrictEqual([released(row)]);
      });

      it('in a fenced run whose lock is still held asks the fence once per call and lets the run commit', async () => {
        const row = stuck(1);
        await h.insertReservations([row]);
        const held = fence(true);
        await runWithWriteFence(held.value, () =>
          run(async (tx) => {
            await port().assertWriteFence(tx);
            await port().releaseAsRejected(
              reservationId(1),
              asRecord(row),
              AT,
              tx,
            );
          }),
        );
        expect(held.asked).toHaveLength(1);
        expect(await h.storedReservations()).toStrictEqual([released(row)]);
      });

      it('in a fenced run whose lock changed hands rejects with WriteFenceLostError, and the run commits nothing', async () => {
        const row = stuck(1);
        await h.insertReservations([row]);
        const lost = fence(false);
        let wroteFirst: unknown;
        const error = await failureOf(() =>
          runWithWriteFence(lost.value, () =>
            run(async (tx) => {
              wroteFirst = await port().releaseAsRejected(
                reservationId(1),
                asRecord(row),
                AT,
                tx,
              );
              await port().assertWriteFence(tx);
            }),
          ),
        );
        expect(wroteFirst).toBe('released');
        expect(error).toBeInstanceOf(WriteFenceLostError);
        expect(lost.asked).toHaveLength(1);
        expect(await h.storedReservations()).toStrictEqual([row]);
      });
    });
  });
}
