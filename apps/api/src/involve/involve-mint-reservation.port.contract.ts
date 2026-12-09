import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import { textMemberId } from './testing/mint-reservation-rows';
import type {
  InvolveMintReservationPort,
  MintReservationHolder,
  MintReservationIdentity,
} from './involve-mint-reservation.port';

/**
 * The contract every `InvolveMintReservationPort` adapter keeps (#6465 Part
 * 7a). It runs now on the in-memory store
 * (`testing/fake-involve-mint-reservation-store.ts`); the MongoDB adapter of
 * Part 7b runs the same suite on a real replica set.
 *
 * - Every filter predicate of every method has its own case: a row that
 *   matches every other condition and differs in that one alone, and that
 *   the call must leave exactly as it was. Every call that names one row by
 *   id also finds two rows stored before it that match in every way but the
 *   id, one just below it and one just above, so a call that lost its id
 *   lands on a neighbour first and fails.
 * - Every bound on a time is checked at the bound, and one millisecond on
 *   either side of it.
 * - A predicate on a field a row may lack (`provider_started_at`,
 *   `tracked_deeplink`, `provider_status_code`, the lease, the fence) has a
 *   row that lacks the field and, apart, a row that stores it as null.
 * - Every write is read back whole, by the answer where it has one and by
 *   the stored rows always, so a value written wrong, a field left behind or
 *   a lease renewed where main renews none fails an answer.
 * - Where two callers can meet on one row, the contract sends them at once:
 *   of two first takes one inserts and the other is told `'duplicate'`, and
 *   of two reclaimers exactly one wins.
 * - A store failure throws for every method: the broken port never answers
 *   `null`, `false` or `'duplicate'`.
 *
 * The lease, the cooldown, the retention and the grace are written here as
 * numbers, not imported, so a store that changes one fails here.
 */

/**
 * A reservation stored or read outside the port. `_id` is the reservation
 * id; `user_id` is the member's id as 24 hex digits, a `textMemberId` (a
 * member's id stored as text), or null, or absent; a
 * date is a `Date`. Every other field is stored as given, and a field a row
 * lacks is no key.
 */
export type ReservationSeedRow = { _id: string } & Record<string, unknown>;

export interface InvolveMintReservationContractHarness {
  port(): InvolveMintReservationPort;
  /** A port on a store that refuses every command. */
  brokenPort(): InvolveMintReservationPort;
  /** Empties the reservations. */
  reset(): Promise<void>;
  /**
   * Stores the rows as given, in this order, outside the port. The store
   * keeps `user_id` as its own id type, and a null as null.
   */
  seed(rows: readonly ReservationSeedRow[]): Promise<void>;
  /** Every stored row, read outside the port, in the order of `_id`. */
  stored(): Promise<ReservationSeedRow[]>;
}

/** `MINT_LEASE_MS`, `involve.service.ts:226`. */
const LEASE_MS = 120_000;
/** `PROVIDER_REJECTION_RETRY_COOLDOWN_MS`, `involve.service.ts:247`. */
const COOLDOWN_MS = 30_000;
/** `AFFILIATE_MINT_RESERVATION_RETENTION_MS`: 90 days. */
const RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
/** `STUCK_RESERVATION_GRACE_MS`: 15 minutes. */
const GRACE_MS = 15 * 60 * 1000;

const NOW = new Date('2026-11-28T08:00:00.000Z');
const at = (offsetMs: number): Date => new Date(NOW.getTime() + offsetMs);
const EARLIER = at(-60 * 60 * 1000);
const EARLIER_RETENTION = new Date(EARLIER.getTime() + RETENTION_MS);

/** The reservation id under test, and the ids just below and above it. */
const ID = '5'.repeat(64);
const BELOW = `${'5'.repeat(63)}4`;
const ABOVE = `${'5'.repeat(63)}6`;

const MEMBER = 'a1'.repeat(12);
const OTHER_MEMBER = 'a2'.repeat(12);
const OFFER = 7001;
const MERCHANT = 8001;
const TARGET = 'https://shop.example.test/p/1';
const HASH = 'c'.repeat(64);
const LINK = 'https://invol.co/cl/minted-7001';
const OTHER_LINK = 'https://invol.co/cl/minted-7002';

const HOLDER: MintReservationHolder = {
  ownerToken: 'owner-a',
  attemptToken: 'attempt-a',
};
const RIVAL: MintReservationHolder = {
  ownerToken: 'owner-b',
  attemptToken: 'attempt-b',
};
const NEXT: MintReservationHolder = {
  ownerToken: 'owner-c',
  attemptToken: 'attempt-c',
};

const STATUSES = [
  'reserved',
  'pre_mint_failed',
  'provider_started',
  'provider_rejected',
  'provider_succeeded',
  'committed',
] as const;
type Status = (typeof STATUSES)[number];
/** One case of a table: its label, and the fields its row holds. */
type FieldCase = readonly [label: string, fields: Record<string, unknown>];
const statusesBut = (...kept: Status[]): Status[] =>
  STATUSES.filter((status) => !kept.includes(status));

/** A row with no `undefined` value: a store would keep that as null. */
function row(fields: Record<string, unknown>): ReservationSeedRow {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as ReservationSeedRow;
}

const held = (holder: MintReservationHolder) => ({
  owner_token: holder.ownerToken,
  attempt_token: holder.attemptToken,
});

/**
 * A reservation HOLDER took an hour ago, whose provider call has not
 * started. Its lease has a minute left.
 */
const reserved = (fields: Record<string, unknown> = {}): ReservationSeedRow =>
  row({
    _id: ID,
    source: 'involve',
    user_id: MEMBER,
    offer_id: OFFER,
    merchant_id: MERCHANT,
    destination_hash: HASH,
    destination_url: TARGET,
    status: 'reserved',
    ...held(HOLDER),
    lease_expires_at: at(60_000),
    expires_at: EARLIER_RETENTION,
    created_at: EARLIER,
    updated_at: EARLIER,
    ...fields,
  });

/** A take that failed before the provider was called. */
const preMintFailed = (fields: Record<string, unknown> = {}) =>
  reserved({
    status: 'pre_mint_failed',
    pre_mint_failed_at: EARLIER,
    failure_code: 'upstream_auth_failed',
    ...fields,
  });

/** A provider call in flight: started, and no retention. */
const started = (fields: Record<string, unknown> = {}) =>
  reserved({
    status: 'provider_started',
    provider_started_at: EARLIER,
    expires_at: undefined,
    ...fields,
  });

/** A provider call the provider refused. */
const rejected = (fields: Record<string, unknown> = {}) =>
  started({
    status: 'provider_rejected',
    provider_rejected_at: EARLIER,
    provider_status_code: 404,
    failure_code: 'provider_offer_not_found',
    expires_at: EARLIER_RETENTION,
    ...fields,
  });

/** A provider call whose link is stored. */
const succeeded = (fields: Record<string, unknown> = {}) =>
  started({
    status: 'provider_succeeded',
    tracked_deeplink: LINK,
    provider_succeeded_at: EARLIER,
    ...fields,
  });

/** A result whose link is cached. */
const committed = (fields: Record<string, unknown> = {}) =>
  succeeded({
    status: 'committed',
    committed_at: EARLIER,
    expires_at: EARLIER_RETENTION,
    ...fields,
  });

const identity = (
  fields: Partial<MintReservationIdentity> = {},
): MintReservationIdentity => ({
  source: 'involve',
  userId: MEMBER,
  offerId: OFFER,
  merchantId: MERCHANT,
  destinationHash: HASH,
  destinationUrl: TARGET,
  ...fields,
});

/** The same row under another id. */
const under = (id: string, stored: ReservationSeedRow): ReservationSeedRow => ({
  ...stored,
  _id: id,
});

/** A row without these keys. */
function without(
  stored: ReservationSeedRow,
  ...keys: string[]
): ReservationSeedRow {
  return Object.fromEntries(
    Object.entries(stored).filter(([key]) => !keys.includes(key)),
  ) as ReservationSeedRow;
}

/** Rows in the order of `_id`, as `stored()` answers them. */
const inIdOrder = (rows: readonly ReservationSeedRow[]): ReservationSeedRow[] =>
  [...rows].sort((a, b) => (a._id < b._id ? -1 : a._id > b._id ? 1 : 0));

/** An answered row: plain, no database value, and exactly this row. */
function expectRow(actual: unknown, expected: ReservationSeedRow): void {
  expectExactPortRow(actual, Object.keys(expected));
  expect(actual).toStrictEqual(expected);
}

/** The row after a reclaim by `holder` at NOW, less the fields it removes. */
const reclaimedBy = (
  before: ReservationSeedRow,
  holder: MintReservationHolder,
  ...removed: string[]
): ReservationSeedRow =>
  without(
    {
      ...before,
      status: 'reserved',
      ...held(holder),
      lease_expires_at: at(LEASE_MS),
      expires_at: at(RETENTION_MS),
      updated_at: NOW,
    },
    ...removed,
  );

type Reclaim = (
  port: InvolveMintReservationPort,
  holder: MintReservationHolder,
) => Promise<unknown>;

export function describeInvolveMintReservationPortContract(
  name: string,
  harness: () => InvolveMintReservationContractHarness,
): void {
  describe(`InvolveMintReservationPort (${name})`, () => {
    let h: InvolveMintReservationContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    /**
     * Stores two rows that match the call in every way but the id, one just
     * below the id under test and one just above it, and then `target`
     * under the id under test. Answers the rows in the order stored.
     */
    async function seedBetweenNeighbours(
      wanted: ReservationSeedRow,
      target: ReservationSeedRow = wanted,
    ): Promise<ReservationSeedRow[]> {
      const rows = [under(BELOW, wanted), under(ABOVE, wanted), target];
      await h.seed(rows);
      return rows;
    }

    async function expectStored(
      rows: readonly ReservationSeedRow[],
    ): Promise<void> {
      expect(await h.stored()).toStrictEqual(inIdOrder(rows));
    }

    /** Two reclaimers at once: exactly one takes the row, and holds it. */
    async function expectOneWinner(
      before: ReservationSeedRow,
      reclaim: Reclaim,
    ): Promise<void> {
      await h.seed([before]);
      const port = h.port();

      const answers = await Promise.all([
        reclaim(port, HOLDER),
        reclaim(port, NEXT),
      ]);

      const winners = answers.filter((answer) => answer !== null);
      expect(winners).toHaveLength(1);
      const [stored] = await h.stored();
      expect(winners[0]).toStrictEqual(stored);
      expect([HOLDER.ownerToken, NEXT.ownerToken]).toContain(
        stored.owner_token,
      );
    }

    describe('acquire', () => {
      const firstTake = (fields: Record<string, unknown> = {}) =>
        row({
          _id: ID,
          source: 'involve',
          user_id: MEMBER,
          offer_id: OFFER,
          merchant_id: MERCHANT,
          destination_hash: HASH,
          destination_url: TARGET,
          status: 'reserved',
          ...held(HOLDER),
          lease_expires_at: at(LEASE_MS),
          expires_at: at(RETENTION_MS),
          created_at: NOW,
          updated_at: NOW,
          ...fields,
        });

      it('inserts the first take and answers the row it sent: reserved, the lease and the retention from now', async () => {
        const neighbours = [
          under(BELOW, started(held(RIVAL))),
          under(ABOVE, committed(held(RIVAL))),
        ];
        await h.seed(neighbours);

        const answer = await h.port().acquire(ID, identity(), HOLDER, NOW);

        expect(answer.outcome).toBe('inserted');
        expectRow(
          answer.outcome === 'inserted' ? answer.row : null,
          firstTake(),
        );
        await expectStored([...neighbours, firstTake()]);
      });

      it('stores every identity field as given: another offer, merchant and hash, and the general link', async () => {
        const answer = await h.port().acquire(
          ID,
          identity({
            userId: OTHER_MEMBER,
            offerId: 7002,
            merchantId: 8002,
            destinationHash: 'd'.repeat(64),
            destinationUrl: '',
          }),
          HOLDER,
          NOW,
        );

        const expected = firstTake({
          user_id: OTHER_MEMBER,
          offer_id: 7002,
          merchant_id: 8002,
          destination_hash: 'd'.repeat(64),
          destination_url: '',
        });
        expectRow(answer.outcome === 'inserted' ? answer.row : null, expected);
        await expectStored([expected]);
      });

      it('stores a member id given in capitals as the id it names, answered in lower case', async () => {
        const answer = await h
          .port()
          .acquire(ID, identity({ userId: MEMBER.toUpperCase() }), HOLDER, NOW);

        expectRow(
          answer.outcome === 'inserted' ? answer.row : null,
          firstTake(),
        );
        expectRow(await h.port().findById(ID), firstTake());
      });

      it.each([
        ['text that is no id', 'not-a-member-id'],
        ['12 characters', 'a1a1a1a1a1a1'],
        ['25 hex digits', `${MEMBER}0`],
      ])(
        'refuses a member id of %s, and stores nothing',
        async (_label, userId) => {
          await expect(
            h.port().acquire(ID, identity({ userId }), HOLDER, NOW),
          ).rejects.toThrow();

          await expectStored([]);
        },
      );

      it.each(STATUSES)(
        'answers duplicate for a stored %s reservation, throws nothing and writes nothing',
        async (status) => {
          const stored = [
            reserved({ status, ...held(RIVAL), created_at: EARLIER }),
          ];
          await h.seed(stored);

          await expect(
            h.port().acquire(ID, identity(), HOLDER, NOW),
          ).resolves.toStrictEqual({ outcome: 'duplicate' });

          await expectStored(stored);
        },
      );

      it('answers duplicate for a stored id whatever the row holds: another member and an expired lease', async () => {
        const stored = [
          reserved({
            user_id: OTHER_MEMBER,
            lease_expires_at: at(-LEASE_MS),
            ...held(RIVAL),
          }),
        ];
        await h.seed(stored);

        await expect(
          h.port().acquire(ID, identity(), HOLDER, NOW),
        ).resolves.toStrictEqual({ outcome: 'duplicate' });

        await expectStored(stored);
      });

      it('two first takes of one id at once: one inserted, one duplicate, and findById answers the winner', async () => {
        const port = h.port();

        const answers = await Promise.all([
          port.acquire(ID, identity(), HOLDER, NOW),
          port.acquire(ID, identity(), RIVAL, NOW),
        ]);

        expect(answers.map((answer) => answer.outcome).sort()).toEqual([
          'duplicate',
          'inserted',
        ]);
        const inserted = answers.find(
          (answer) => answer.outcome === 'inserted',
        );
        const winner = inserted?.outcome === 'inserted' ? inserted.row : null;
        expect(await port.findById(ID)).toStrictEqual(winner);
        await expectStored([winner as ReservationSeedRow]);
      });
    });

    describe('findById', () => {
      it('answers the stored row whole: the member as hex and every date as a date', async () => {
        const target = committed({
          provider_status_code: 200,
          ops_alerted_at: EARLIER,
          pre_mint_failed_at: EARLIER,
        });
        await h.seed([
          under(BELOW, committed({ tracked_deeplink: OTHER_LINK })),
          under(ABOVE, started()),
          target,
        ]);

        const found = await h.port().findById(ID);

        expectRow(found, target);
        expect(found?.user_id).toBe(MEMBER);
        expect(found?.committed_at).toBeInstanceOf(Date);
      });

      it('answers null when no row has the id, though rows just below and above it are stored', async () => {
        await h.seed([under(BELOW, reserved()), under(ABOVE, reserved())]);

        await expect(h.port().findById(ID)).resolves.toBeNull();
      });

      it('answers a row that lacks the optional fields with no key for them', async () => {
        const target = reserved({ expires_at: undefined });
        await h.seed([target]);

        const found = await h.port().findById(ID);

        expectRow(found, target);
        expect(Object.keys(found ?? {})).not.toContain('expires_at');
      });

      it('answers a member id stored as null as null, and one stored without it as no key, never the text null', async () => {
        await h.seed([
          reserved({ user_id: null }),
          without(under(ABOVE, reserved()), 'user_id'),
        ]);

        const withNull = await h.port().findById(ID);
        const withNone = await h.port().findById(ABOVE);

        expect(withNull?.user_id).toBeNull();
        expect(withNone).not.toBeNull();
        expect(Object.keys(withNone ?? {})).not.toContain('user_id');
      });

      it('answers a member id stored as text as null, never as the text that names the member', async () => {
        await h.seed([
          reserved({ user_id: textMemberId(MEMBER) }),
          under(
            ABOVE,
            reserved({
              status: 'provider_succeeded',
              tracked_deeplink: LINK,
              user_id: textMemberId(MEMBER),
            }),
          ),
        ]);

        const found = await h.port().findById(ID);
        const durable = await h.port().findDurableResult(ABOVE, LINK, null);

        expect(found).not.toBeNull();
        expect(found?.user_id).toBeNull();
        expect(durable).not.toBeNull();
        expect(durable?.user_id).toBeNull();
      });
    });

    describe('reclaimExpiredUnstarted', () => {
      const reclaim: Reclaim = (port, holder) =>
        port.reclaimExpiredUnstarted(ID, holder, NOW);
      const expired = reserved({ ...held(RIVAL), lease_expires_at: at(-1) });

      it('takes over an expired reserved row: the new holder, a fresh lease and retention, the rest kept', async () => {
        const stored = await seedBetweenNeighbours(expired);

        const answer = await reclaim(h.port(), HOLDER);

        const after = reclaimedBy(expired, HOLDER);
        expectRow(answer, after);
        await expectStored([stored[0], stored[1], after]);
      });

      it.each([
        ['at now', true, 0],
        ['one millisecond before now', true, -1],
        ['one millisecond after now', false, 1],
      ])('a lease ending %s: taken is %s', async (_label, taken, offsetMs) => {
        const before = reserved({
          ...held(RIVAL),
          lease_expires_at: at(offsetMs),
        });
        const stored = await seedBetweenNeighbours(before);

        const answer = await reclaim(h.port(), HOLDER);

        if (taken) {
          expectRow(answer, reclaimedBy(before, HOLDER));
          await expectStored([
            stored[0],
            stored[1],
            reclaimedBy(before, HOLDER),
          ]);
        } else {
          expect(answer).toBeNull();
          await expectStored(stored);
        }
      });

      it.each(statusesBut('reserved'))(
        'leaves a %s row with an expired lease and no provider start',
        async (status) => {
          const stored = await seedBetweenNeighbours(
            expired,
            without(reserved({ ...expired, status }), 'provider_started_at'),
          );

          await expect(reclaim(h.port(), HOLDER)).resolves.toBeNull();
          expect((await h.stored())[1]).toStrictEqual(stored[2]);
        },
      );

      it.each([
        ['a start time', EARLIER],
        ['a start stored as null', null],
      ])(
        'leaves an expired reserved row whose provider call has %s',
        async (_label, providerStartedAt) => {
          const stored = await seedBetweenNeighbours(
            expired,
            reserved({ ...expired, provider_started_at: providerStartedAt }),
          );

          await expect(reclaim(h.port(), HOLDER)).resolves.toBeNull();
          expect((await h.stored())[1]).toStrictEqual(stored[2]);
        },
      );

      it.each([
        ['no lease', undefined],
        ['a lease stored as null', null],
      ])('leaves a reserved row with %s', async (_label, lease) => {
        const stored = await seedBetweenNeighbours(
          expired,
          reserved({ ...expired, lease_expires_at: lease }),
        );

        await expect(reclaim(h.port(), HOLDER)).resolves.toBeNull();
        expect((await h.stored())[1]).toStrictEqual(stored[2]);
      });

      it('two reclaimers at once: exactly one takes it', async () => {
        await expectOneWinner(expired, reclaim);
      });
    });

    describe('reclaimPreMintFailed', () => {
      const reclaim: Reclaim = (port, holder) =>
        port.reclaimPreMintFailed(ID, holder, NOW);
      const failed = preMintFailed(held(RIVAL));

      it('takes over a pre-mint failure whose lease is still live, and clears the failure', async () => {
        const stored = await seedBetweenNeighbours(failed);

        const answer = await reclaim(h.port(), HOLDER);

        const after = reclaimedBy(
          failed,
          HOLDER,
          'pre_mint_failed_at',
          'failure_code',
        );
        expectRow(answer, after);
        await expectStored([stored[0], stored[1], after]);
      });

      it('takes over a pre-mint failure whose lease ran out', async () => {
        const before = preMintFailed({
          ...held(RIVAL),
          lease_expires_at: at(-LEASE_MS),
        });
        await seedBetweenNeighbours(before);

        expectRow(
          await reclaim(h.port(), HOLDER),
          reclaimedBy(before, HOLDER, 'pre_mint_failed_at', 'failure_code'),
        );
      });

      it('takes over a failure that lacks its time and code, and leaves them lacking', async () => {
        const before = without(failed, 'pre_mint_failed_at', 'failure_code');
        await seedBetweenNeighbours(before);

        expectRow(await reclaim(h.port(), HOLDER), reclaimedBy(before, HOLDER));
      });

      it.each(statusesBut('pre_mint_failed'))(
        'leaves a %s row with no provider start',
        async (status) => {
          const stored = await seedBetweenNeighbours(
            failed,
            without(reserved({ ...failed, status }), 'provider_started_at'),
          );

          await expect(reclaim(h.port(), HOLDER)).resolves.toBeNull();
          expect((await h.stored())[1]).toStrictEqual(stored[2]);
        },
      );

      it.each([
        ['a start time', EARLIER],
        ['a start stored as null', null],
      ])(
        'leaves a pre-mint failure whose provider call has %s',
        async (_label, providerStartedAt) => {
          const stored = await seedBetweenNeighbours(
            failed,
            preMintFailed({
              ...failed,
              provider_started_at: providerStartedAt,
            }),
          );

          await expect(reclaim(h.port(), HOLDER)).resolves.toBeNull();
          expect((await h.stored())[1]).toStrictEqual(stored[2]);
        },
      );

      it('two reclaimers at once: exactly one takes it', async () => {
        await expectOneWinner(failed, reclaim);
      });
    });

    describe('reclaimProviderRejected', () => {
      const reclaim: Reclaim = (port, holder) =>
        port.reclaimProviderRejected(ID, holder, NOW);
      const cooled = rejected({ ...held(RIVAL), lease_expires_at: at(-1) });
      const REJECTION_FIELDS = [
        'provider_started_at',
        'provider_rejected_at',
        'provider_status_code',
        'failure_code',
      ];

      it('takes over a rejected row once its cooldown has passed, and clears the rejection', async () => {
        const stored = await seedBetweenNeighbours(cooled);

        const answer = await reclaim(h.port(), HOLDER);

        const after = reclaimedBy(cooled, HOLDER, ...REJECTION_FIELDS);
        expectRow(answer, after);
        await expectStored([stored[0], stored[1], after]);
      });

      it.each([
        ['at now', true, 0],
        ['one millisecond before now', true, -1],
        ['one millisecond after now', false, 1],
      ])(
        'a cooldown ending %s: taken is %s',
        async (_label, taken, offsetMs) => {
          const before = rejected({
            ...held(RIVAL),
            lease_expires_at: at(offsetMs),
          });
          const stored = await seedBetweenNeighbours(before);

          const answer = await reclaim(h.port(), HOLDER);

          if (taken) {
            expectRow(answer, reclaimedBy(before, HOLDER, ...REJECTION_FIELDS));
          } else {
            expect(answer).toBeNull();
            await expectStored(stored);
          }
        },
      );

      it('takes over a rejected row that lacks the rejection fields, and leaves them lacking', async () => {
        const before = without(cooled, ...REJECTION_FIELDS);
        await seedBetweenNeighbours(before);

        expectRow(await reclaim(h.port(), HOLDER), reclaimedBy(before, HOLDER));
      });

      it.each(statusesBut('provider_rejected'))(
        'leaves a %s row whose lease ran out',
        async (status) => {
          const stored = await seedBetweenNeighbours(
            cooled,
            rejected({ ...cooled, status }),
          );

          await expect(reclaim(h.port(), HOLDER)).resolves.toBeNull();
          expect((await h.stored())[1]).toStrictEqual(stored[2]);
        },
      );

      it.each([
        ['no lease', undefined],
        ['a lease stored as null', null],
      ])('leaves a rejected row with %s', async (_label, lease) => {
        const stored = await seedBetweenNeighbours(
          cooled,
          rejected({ ...cooled, lease_expires_at: lease }),
        );

        await expect(reclaim(h.port(), HOLDER)).resolves.toBeNull();
        expect((await h.stored())[1]).toStrictEqual(stored[2]);
      });

      it('two reclaimers at once: exactly one takes it', async () => {
        await expectOneWinner(cooled, reclaim);
      });
    });

    describe('reclaimExpiredUncertainProviderStarted', () => {
      const reclaim: Reclaim = (port, holder) =>
        port.reclaimExpiredUncertainProviderStarted(ID, holder, NOW);
      const stuck = started({
        ...held(RIVAL),
        lease_expires_at: at(-GRACE_MS - 1),
        ops_alerted_at: EARLIER,
      });
      const THAW_FIELDS = ['provider_started_at', 'ops_alerted_at'];

      it('thaws an uncertain started row once the grace has passed, and clears the start and the alert', async () => {
        const stored = await seedBetweenNeighbours(stuck);

        const answer = await reclaim(h.port(), HOLDER);

        const after = reclaimedBy(stuck, HOLDER, ...THAW_FIELDS);
        expectRow(answer, after);
        await expectStored([stored[0], stored[1], after]);
      });

      it.each([
        ['at the end of the grace', true, -GRACE_MS],
        ['one millisecond past the grace', true, -GRACE_MS - 1],
        ['one millisecond inside the grace', false, -GRACE_MS + 1],
        ['one millisecond after the lease ran out', false, -1],
        ['at now', false, 0],
      ])(
        'a lease that ran out %s: thawed is %s',
        async (_label, thawed, offsetMs) => {
          const before = started({
            ...held(RIVAL),
            lease_expires_at: at(offsetMs),
          });
          const stored = await seedBetweenNeighbours(before);

          const answer = await reclaim(h.port(), HOLDER);

          if (thawed) {
            expectRow(answer, reclaimedBy(before, HOLDER, ...THAW_FIELDS));
          } else {
            expect(answer).toBeNull();
            await expectStored(stored);
          }
        },
      );

      it('thaws a row that was never alerted and lacks its start time, and leaves both lacking', async () => {
        const before = without(stuck, ...THAW_FIELDS);
        await seedBetweenNeighbours(before);

        expectRow(await reclaim(h.port(), HOLDER), reclaimedBy(before, HOLDER));
      });

      it.each([
        ['a tracked link', { tracked_deeplink: LINK }],
        ['a tracked link stored as null', { tracked_deeplink: null }],
        ['a provider status', { provider_status_code: 504 }],
        ['a provider status stored as null', { provider_status_code: null }],
      ])('never thaws a started row that holds %s', async (_label, fields) => {
        const stored = await seedBetweenNeighbours(
          stuck,
          started({ ...stuck, ...fields }),
        );

        await expect(reclaim(h.port(), HOLDER)).resolves.toBeNull();
        expect((await h.stored())[1]).toStrictEqual(stored[2]);
      });

      it.each(statusesBut('provider_started'))(
        'leaves a %s row past the grace with no link and no provider status',
        async (status) => {
          const stored = await seedBetweenNeighbours(
            stuck,
            started({ ...stuck, status }),
          );

          await expect(reclaim(h.port(), HOLDER)).resolves.toBeNull();
          expect((await h.stored())[1]).toStrictEqual(stored[2]);
        },
      );

      it.each([
        ['no lease', undefined],
        ['a lease stored as null', null],
      ])('leaves a started row with %s', async (_label, lease) => {
        const stored = await seedBetweenNeighbours(
          stuck,
          started({ ...stuck, lease_expires_at: lease }),
        );

        await expect(reclaim(h.port(), HOLDER)).resolves.toBeNull();
        expect((await h.stored())[1]).toStrictEqual(stored[2]);
      });

      it('two reclaimers at once: exactly one thaws it', async () => {
        await expectOneWinner(stuck, reclaim);
      });
    });

    describe('markPreMintFailed', () => {
      const mark = () => h.port().markPreMintFailed(ID, HOLDER, NOW);
      const mine = reserved();
      const failedAt = (before: ReservationSeedRow) => ({
        ...before,
        status: 'pre_mint_failed',
        pre_mint_failed_at: NOW,
        failure_code: 'upstream_auth_failed',
        expires_at: at(RETENTION_MS),
        updated_at: NOW,
      });

      it("records the holder's failure before the provider call, with the retention, and keeps the lease", async () => {
        const stored = await seedBetweenNeighbours(mine);

        await expect(mark()).resolves.toBe(true);

        await expectStored([stored[0], stored[1], failedAt(mine)]);
      });

      it('records it though the lease has run out: there is no lease bound', async () => {
        const before = reserved({ lease_expires_at: at(-LEASE_MS) });
        const stored = await seedBetweenNeighbours(before);

        await expect(mark()).resolves.toBe(true);

        await expectStored([stored[0], stored[1], failedAt(before)]);
      });

      it('records it on a row that lacks a retention, and gives it one', async () => {
        const before = reserved({ expires_at: undefined });
        await seedBetweenNeighbours(before);

        await expect(mark()).resolves.toBe(true);

        expect((await h.stored())[1]).toStrictEqual(failedAt(before));
      });

      it.each<FieldCase>([
        ['another owner', { owner_token: RIVAL.ownerToken }],
        ['another attempt of the same owner', { attempt_token: 'attempt-b' }],
        ['no owner', { owner_token: undefined }],
        ['no attempt', { attempt_token: undefined }],
        ...statusesBut('reserved').map(
          (status) => [`status ${status}`, { status }] as const,
        ),
        ['a provider start time', { provider_started_at: EARLIER }],
        ['a provider start stored as null', { provider_started_at: null }],
      ])(
        'answers false for a row with %s, and leaves it',
        async (_label, fields) => {
          const stored = await seedBetweenNeighbours(
            mine,
            reserved({ ...fields }),
          );

          await expect(mark()).resolves.toBe(false);

          expect((await h.stored())[1]).toStrictEqual(stored[2]);
        },
      );

      it('answers false when no row has the id', async () => {
        const stored = [under(BELOW, mine), under(ABOVE, mine)];
        await h.seed(stored);

        await expect(mark()).resolves.toBe(false);

        await expectStored(stored);
      });
    });

    describe('markProviderStarted', () => {
      const mark = () => h.port().markProviderStarted(ID, HOLDER, NOW);
      const mine = reserved();
      const startedAt = (before: ReservationSeedRow) =>
        without(
          {
            ...before,
            status: 'provider_started',
            provider_started_at: NOW,
            lease_expires_at: at(LEASE_MS),
            updated_at: NOW,
          },
          'expires_at',
        );

      it('fences the provider call: started, the start time, a fresh lease, and no retention left', async () => {
        const stored = await seedBetweenNeighbours(mine);

        await expect(mark()).resolves.toBe(true);

        const after = startedAt(mine);
        await expectStored([stored[0], stored[1], after]);
        expect(Object.keys(after)).not.toContain('expires_at');
      });

      it('fences a row that has no retention to remove, and adds none', async () => {
        const before = reserved({ expires_at: undefined });
        await seedBetweenNeighbours(before);

        await expect(mark()).resolves.toBe(true);

        expect((await h.stored())[1]).toStrictEqual(startedAt(before));
      });

      it.each([
        ['at now', false, 0],
        ['one millisecond before now', false, -1],
        ['one millisecond after now', true, 1],
      ])(
        'a lease ending %s: fenced is %s',
        async (_label, fenced, offsetMs) => {
          const before = reserved({ lease_expires_at: at(offsetMs) });
          const stored = await seedBetweenNeighbours(before);

          await expect(mark()).resolves.toBe(fenced);

          expect((await h.stored())[1]).toStrictEqual(
            fenced ? startedAt(before) : stored[2],
          );
        },
      );

      it.each<FieldCase>([
        ['another owner', { owner_token: RIVAL.ownerToken }],
        ['another attempt of the same owner', { attempt_token: 'attempt-b' }],
        ['no owner', { owner_token: undefined }],
        ['no attempt', { attempt_token: undefined }],
        ...statusesBut('reserved').map(
          (status) => [`status ${status}`, { status }] as const,
        ),
        ['a provider start time', { provider_started_at: EARLIER }],
        ['a provider start stored as null', { provider_started_at: null }],
        ['no lease', { lease_expires_at: undefined }],
        ['a lease stored as null', { lease_expires_at: null }],
      ])(
        'answers false for a row with %s, and leaves it',
        async (_label, fields) => {
          const stored = await seedBetweenNeighbours(
            mine,
            reserved({ ...fields }),
          );

          await expect(mark()).resolves.toBe(false);

          expect((await h.stored())[1]).toStrictEqual(stored[2]);
        },
      );
    });

    describe('markProviderRejected', () => {
      const mine = started();
      const rejectedAt = (
        before: ReservationSeedRow,
        statusCode = 404,
        failureCode = 'provider_offer_not_found',
      ) => ({
        ...before,
        status: 'provider_rejected',
        provider_rejected_at: NOW,
        provider_status_code: statusCode,
        failure_code: failureCode,
        lease_expires_at: at(COOLDOWN_MS),
        expires_at: at(RETENTION_MS),
        updated_at: NOW,
      });
      const mark = () =>
        h
          .port()
          .markProviderRejected(
            ID,
            HOLDER,
            { statusCode: 404, failureCode: 'provider_offer_not_found' },
            NOW,
          );

      it('records a definitive refusal: the cooldown as the lease, the retention, and the start kept', async () => {
        const stored = await seedBetweenNeighbours(mine);

        await expect(mark()).resolves.toBe(true);

        await expectStored([stored[0], stored[1], rejectedAt(mine)]);
      });

      it('records it though the lease has run out: there is no lease bound', async () => {
        const before = started({ lease_expires_at: at(-LEASE_MS) });
        await seedBetweenNeighbours(before);

        await expect(mark()).resolves.toBe(true);

        expect((await h.stored())[1]).toStrictEqual(rejectedAt(before));
      });

      it.each([
        [404, 'provider_offer_not_found'],
        [200, 'provider_untrusted_tracking_url'],
        [429, 'provider_rate_limited'],
      ] as const)(
        'stores the status %s and the failure %s it is given',
        async (statusCode, failureCode) => {
          await seedBetweenNeighbours(mine);

          await expect(
            h
              .port()
              .markProviderRejected(
                ID,
                HOLDER,
                { statusCode, failureCode },
                NOW,
              ),
          ).resolves.toBe(true);

          expect((await h.stored())[1]).toStrictEqual(
            rejectedAt(mine, statusCode, failureCode),
          );
        },
      );

      it.each<FieldCase>([
        ['another owner', { owner_token: RIVAL.ownerToken }],
        ['another attempt of the same owner', { attempt_token: 'attempt-b' }],
        ['no owner', { owner_token: undefined }],
        ['no attempt', { attempt_token: undefined }],
        ...statusesBut('provider_started').map(
          (status) => [`status ${status}`, { status }] as const,
        ),
      ])(
        'answers false for a row with %s, and leaves it',
        async (_label, fields) => {
          const stored = await seedBetweenNeighbours(
            mine,
            started({ ...fields }),
          );

          await expect(mark()).resolves.toBe(false);

          expect((await h.stored())[1]).toStrictEqual(stored[2]);
        },
      );
    });

    describe('persistProviderResult', () => {
      const persist = (trackedDeeplink = LINK) =>
        h.port().persistProviderResult(ID, HOLDER, trackedDeeplink, NOW);
      const mine = started();
      const succeededAt = (before: ReservationSeedRow, link = LINK) =>
        without(
          {
            ...before,
            status: 'provider_succeeded',
            tracked_deeplink: link,
            provider_succeeded_at: NOW,
            updated_at: NOW,
          },
          'expires_at',
        );

      it("stores the link for the holder's live call, keeps the lease, and keeps no retention", async () => {
        const stored = await seedBetweenNeighbours(mine);

        const answer = await persist();

        expectRow(answer, succeededAt(mine));
        await expectStored([stored[0], stored[1], succeededAt(mine)]);
      });

      it('stores the link it is given', async () => {
        await seedBetweenNeighbours(mine);

        expectRow(await persist(OTHER_LINK), succeededAt(mine, OTHER_LINK));
      });

      it('removes a retention a started row still holds', async () => {
        const before = started({ expires_at: EARLIER_RETENTION });
        await seedBetweenNeighbours(before);

        const answer = await persist();

        expectRow(answer, succeededAt(before));
        expect(Object.keys(answer ?? {})).not.toContain('expires_at');
      });

      it.each([
        ['at now', false, 0],
        ['one millisecond before now', false, -1],
        ['one millisecond after now', true, 1],
      ])(
        'a lease ending %s: stored is %s',
        async (_label, persisted, offsetMs) => {
          const before = started({ lease_expires_at: at(offsetMs) });
          const stored = await seedBetweenNeighbours(before);

          const answer = await persist();

          if (persisted) {
            expectRow(answer, succeededAt(before));
          } else {
            expect(answer).toBeNull();
            expect((await h.stored())[1]).toStrictEqual(stored[2]);
          }
        },
      );

      it.each<FieldCase>([
        ['another owner', { owner_token: RIVAL.ownerToken }],
        ['another attempt of the same owner', { attempt_token: 'attempt-b' }],
        ['no owner', { owner_token: undefined }],
        ['no attempt', { attempt_token: undefined }],
        ...statusesBut('provider_started').map(
          (status) => [`status ${status}`, { status }] as const,
        ),
        ['no lease', { lease_expires_at: undefined }],
        ['a lease stored as null', { lease_expires_at: null }],
      ])(
        'answers null for a row with %s, and writes nothing',
        async (_label, fields) => {
          const stored = await seedBetweenNeighbours(
            mine,
            started({ ...fields }),
          );

          await expect(persist()).resolves.toBeNull();

          expect((await h.stored())[1]).toStrictEqual(stored[2]);
        },
      );
    });

    describe('findDurableResult', () => {
      const find = (fence: MintReservationHolder | null = null, link = LINK) =>
        h.port().findDurableResult(ID, link, fence);

      it.each([
        ['succeeded', succeeded()],
        ['committed', committed()],
      ])('answers a %s result with the link, whole', async (_label, target) => {
        await seedBetweenNeighbours(target);

        expectRow(await find(), target);
      });

      it('with the fence, answers the result its holder stored', async () => {
        await seedBetweenNeighbours(succeeded());

        expectRow(await find(HOLDER), succeeded());
      });

      it('without a fence, answers the result whoever stored it', async () => {
        await seedBetweenNeighbours(succeeded(held(RIVAL)));

        expectRow(await find(null), succeeded(held(RIVAL)));
      });

      it.each([
        [
          'another owner',
          { ownerToken: RIVAL.ownerToken, attemptToken: 'attempt-a' },
        ],
        [
          'another attempt of the same owner',
          { ownerToken: 'owner-a', attemptToken: 'attempt-b' },
        ],
      ])('with a fence of %s, answers null', async (_label, fence) => {
        await seedBetweenNeighbours(succeeded());

        await expect(find(fence)).resolves.toBeNull();
      });

      it.each([
        ['no owner', { owner_token: undefined }],
        ['no attempt', { attempt_token: undefined }],
      ])(
        'with the fence, answers null for a result with %s',
        async (_label, fields) => {
          await seedBetweenNeighbours(succeeded(), succeeded(fields));

          await expect(find(HOLDER)).resolves.toBeNull();
        },
      );

      it.each<FieldCase>([
        ['another link', { tracked_deeplink: OTHER_LINK }],
        ['no link', { tracked_deeplink: undefined }],
        ['a link stored as null', { tracked_deeplink: null }],
        ...statusesBut('provider_succeeded', 'committed').map(
          (status) => [`status ${status}`, { status }] as const,
        ),
      ])('answers null for a row with %s', async (_label, fields) => {
        await seedBetweenNeighbours(succeeded(), succeeded(fields));

        await expect(find()).resolves.toBeNull();
      });

      it('answers null when no row has the id', async () => {
        await h.seed([under(BELOW, succeeded()), under(ABOVE, succeeded())]);

        await expect(find()).resolves.toBeNull();
      });
    });

    describe('markReservationCommitted', () => {
      const commit = () => h.port().markReservationCommitted(ID, LINK, NOW);
      const committedAt = (before: ReservationSeedRow) => ({
        ...before,
        status: 'committed',
        committed_at: NOW,
        updated_at: NOW,
        expires_at: at(RETENTION_MS),
      });

      it('commits a succeeded result whoever stored it: committed, its times, the retention, the lease kept', async () => {
        const before = succeeded(held(RIVAL));
        const stored = await seedBetweenNeighbours(before);

        await expect(commit()).resolves.toBe(true);

        await expectStored([stored[0], stored[1], committedAt(before)]);
      });

      it('commits a committed result again, with the new times', async () => {
        const before = committed();
        await seedBetweenNeighbours(before);

        await expect(commit()).resolves.toBe(true);

        expect((await h.stored())[1]).toStrictEqual(committedAt(before));
      });

      it.each<FieldCase>([
        ['another link', { tracked_deeplink: OTHER_LINK }],
        ['no link', { tracked_deeplink: undefined }],
        ['a link stored as null', { tracked_deeplink: null }],
        ...statusesBut('provider_succeeded', 'committed').map(
          (status) => [`status ${status}`, { status }] as const,
        ),
      ])(
        'answers false for a row with %s, and leaves it',
        async (_label, fields) => {
          const stored = await seedBetweenNeighbours(
            succeeded(),
            succeeded(fields),
          );

          await expect(commit()).resolves.toBe(false);

          expect((await h.stored())[1]).toStrictEqual(stored[2]);
        },
      );

      it('answers false when no row has the id, and leaves the rows around it', async () => {
        const stored = [under(BELOW, succeeded()), under(ABOVE, succeeded())];
        await h.seed(stored);

        await expect(commit()).resolves.toBe(false);

        await expectStored(stored);
      });
    });

    describe('reconcileProviderSucceededFromCache', () => {
      const reconcile = (fields: Partial<MintReservationIdentity> = {}) =>
        h
          .port()
          .reconcileProviderSucceededFromCache(ID, identity(fields), LINK, NOW);
      const mine = succeeded(held(RIVAL));
      const committedAt = (before: ReservationSeedRow) => ({
        ...before,
        status: 'committed',
        committed_at: NOW,
        updated_at: NOW,
        expires_at: at(RETENTION_MS),
      });

      it("commits the member's succeeded reservation whose cached link matches, found by the member's hex id", async () => {
        const stored = await seedBetweenNeighbours(mine);

        await expect(reconcile()).resolves.toBeUndefined();

        await expectStored([stored[0], stored[1], committedAt(mine)]);
      });

      it('finds the member given in capitals', async () => {
        await seedBetweenNeighbours(mine);

        await reconcile({ userId: MEMBER.toUpperCase() });

        expect((await h.stored())[1]).toStrictEqual(committedAt(mine));
      });

      it.each<FieldCase>([
        ['status committed', { status: 'committed', committed_at: EARLIER }],
        ['status provider_started', { status: 'provider_started' }],
        ['another source', { source: 'involve_xtra_click' }],
        ['another member', { user_id: OTHER_MEMBER }],
        ['another offer', { offer_id: OFFER + 1 }],
        ['another merchant', { merchant_id: MERCHANT + 1 }],
        ['another destination hash', { destination_hash: 'd'.repeat(64) }],
        ['another destination', { destination_url: `${TARGET}?b=1` }],
        ['another link', { tracked_deeplink: OTHER_LINK }],
        ...[
          'source',
          'user_id',
          'offer_id',
          'merchant_id',
          'destination_hash',
          'destination_url',
          'tracked_deeplink',
        ].flatMap((field) => [
          [`no ${field}`, { [field]: undefined }] as const,
          [`${field} stored as null`, { [field]: null }] as const,
        ]),
      ])('leaves a row with %s', async (_label, fields) => {
        const stored = await seedBetweenNeighbours(
          mine,
          succeeded({ ...held(RIVAL), ...fields }),
        );

        await expect(reconcile()).resolves.toBeUndefined();

        expect((await h.stored())[1]).toStrictEqual(stored[2]);
      });

      it('leaves the general link of the same member when the cache hit is for a destination', async () => {
        const stored = await seedBetweenNeighbours(
          mine,
          succeeded({ ...held(RIVAL), destination_url: '' }),
        );

        await reconcile();

        expect((await h.stored())[1]).toStrictEqual(stored[2]);
      });

      it.each([
        ['text that is no id', 'not-a-member-id'],
        ['12 characters', 'a1a1a1a1a1a1'],
      ])(
        'refuses a member id of %s, and writes nothing',
        async (_label, userId) => {
          const stored = await seedBetweenNeighbours(mine);

          await expect(reconcile({ userId })).rejects.toThrow();

          await expectStored(stored);
        },
      );
    });

    describe('one take replaces another', () => {
      it('a take whose lease ran out before the provider call can neither fence it nor fail it once another holds the row', async () => {
        await h.seed([reserved({ lease_expires_at: at(-1) })]);
        const port = h.port();

        expect(
          await port.reclaimExpiredUnstarted(ID, NEXT, NOW),
        ).not.toBeNull();
        const after = await h.stored();

        await expect(port.markProviderStarted(ID, HOLDER, NOW)).resolves.toBe(
          false,
        );
        await expect(port.markPreMintFailed(ID, HOLDER, NOW)).resolves.toBe(
          false,
        );
        expect(await h.stored()).toStrictEqual(after);
      });

      it('a started take whose row was thawed can neither store a result nor a refusal', async () => {
        await h.seed([started({ lease_expires_at: at(-GRACE_MS) })]);
        const port = h.port();

        expect(
          await port.reclaimExpiredUncertainProviderStarted(ID, NEXT, NOW),
        ).not.toBeNull();
        expect(await port.markProviderStarted(ID, NEXT, NOW)).toBe(true);
        const after = await h.stored();

        await expect(
          port.persistProviderResult(ID, HOLDER, LINK, NOW),
        ).resolves.toBeNull();
        await expect(
          port.markProviderRejected(
            ID,
            HOLDER,
            { statusCode: 404, failureCode: 'provider_offer_not_found' },
            NOW,
          ),
        ).resolves.toBe(false);
        await expect(
          port.findDurableResult(ID, LINK, HOLDER),
        ).resolves.toBeNull();
        expect(await h.stored()).toStrictEqual(after);
      });

      it('one take from start to commit: acquire, fence, result, durable read, commit', async () => {
        const port = h.port();

        const taken = await port.acquire(ID, identity(), HOLDER, NOW);
        expect(taken.outcome).toBe('inserted');
        await expect(port.markProviderStarted(ID, HOLDER, at(1))).resolves.toBe(
          true,
        );
        const result = await port.persistProviderResult(
          ID,
          HOLDER,
          LINK,
          at(2),
        );
        expect(result?.status).toBe('provider_succeeded');
        expectRow(
          await port.findDurableResult(ID, LINK, HOLDER),
          result as ReservationSeedRow,
        );
        await expect(
          port.markReservationCommitted(ID, LINK, at(3)),
        ).resolves.toBe(true);

        expect(await h.stored()).toStrictEqual([
          row({
            _id: ID,
            source: 'involve',
            user_id: MEMBER,
            offer_id: OFFER,
            merchant_id: MERCHANT,
            destination_hash: HASH,
            destination_url: TARGET,
            status: 'committed',
            ...held(HOLDER),
            lease_expires_at: at(1 + LEASE_MS),
            expires_at: at(3 + RETENTION_MS),
            created_at: NOW,
            updated_at: at(3),
            provider_started_at: at(1),
            tracked_deeplink: LINK,
            provider_succeeded_at: at(2),
            committed_at: at(3),
          }),
        ]);
      });
    });

    describe('a store that refuses every command', () => {
      const calls: Array<
        [string, (port: InvolveMintReservationPort) => Promise<unknown>]
      > = [
        ['acquire', (port) => port.acquire(ID, identity(), HOLDER, NOW)],
        ['findById', (port) => port.findById(ID)],
        [
          'reclaimExpiredUnstarted',
          (port) => port.reclaimExpiredUnstarted(ID, HOLDER, NOW),
        ],
        [
          'reclaimPreMintFailed',
          (port) => port.reclaimPreMintFailed(ID, HOLDER, NOW),
        ],
        [
          'reclaimProviderRejected',
          (port) => port.reclaimProviderRejected(ID, HOLDER, NOW),
        ],
        [
          'reclaimExpiredUncertainProviderStarted',
          (port) =>
            port.reclaimExpiredUncertainProviderStarted(ID, HOLDER, NOW),
        ],
        [
          'markPreMintFailed',
          (port) => port.markPreMintFailed(ID, HOLDER, NOW),
        ],
        [
          'markProviderStarted',
          (port) => port.markProviderStarted(ID, HOLDER, NOW),
        ],
        [
          'markProviderRejected',
          (port) =>
            port.markProviderRejected(
              ID,
              HOLDER,
              { statusCode: 404, failureCode: 'provider_offer_not_found' },
              NOW,
            ),
        ],
        [
          'persistProviderResult',
          (port) => port.persistProviderResult(ID, HOLDER, LINK, NOW),
        ],
        [
          'findDurableResult',
          (port) => port.findDurableResult(ID, LINK, HOLDER),
        ],
        [
          'markReservationCommitted',
          (port) => port.markReservationCommitted(ID, LINK, NOW),
        ],
        [
          'reconcileProviderSucceededFromCache',
          (port) =>
            port.reconcileProviderSucceededFromCache(ID, identity(), LINK, NOW),
        ],
      ];

      it.each(calls)(
        '%s throws, and answers no null, false or duplicate',
        async (_name, call) => {
          await h.seed([succeeded()]);

          await expect(call(h.brokenPort())).rejects.toThrow();
        },
      );
    });
  });
}
