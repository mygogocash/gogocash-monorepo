import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  PosthogPersonDeletionPort,
  PosthogPersonDeletionRow,
} from './posthog-person-deletion.port';

/**
 * The contract every `PosthogPersonDeletionPort` adapter keeps (#6400 Part
 * 11). The MongoDB adapter runs it now; a Postgres adapter runs the same
 * suite. It pins what `PosthogPersonDeletionService` did before the move: how a
 * request is made and never re-armed, which rows one claim may take, in which
 * order, what concurrent consumers get, and what each write after a claim does,
 * including the answer to a consumer that no longer holds the row.
 *
 * The claim respects the lease (#6645): a row held on a running lease is not
 * claimed again, a lease that ran out or a `leased` row with no expiry at all
 * is, and of any number of consumers at once one wins a row. A request is
 * never given up on: there is no `failed` write, `markRetry` counts the
 * errors, and only `markDone` ends a row through the drain.
 */
export type PosthogPersonDeletionSeed = {
  _id?: Types.ObjectId;
  distinct_id?: string;
  user_id_hash?: string;
  status: string;
  attempts?: number;
  /** Left out: a stored row with no `available_at`. */
  available_at?: Date | null;
  lease_token?: string;
  lease_expires_at?: Date;
  completed_at?: Date;
  last_error?: string;
  vendor_job_id?: string;
  vendor_person_uuids?: string[];
  vendor_person_requested_at?: Date;
  vendor_requests_sent?: number;
  vendor_answers_read?: number;
  vendor_receipt?: {
    persons_found: number;
    persons_queued_for_deletion: number;
    events_queued_for_deletion: boolean;
  };
  /** Left out: a row stored before the field existed. */
  error_count?: number;
  verified_at?: Date;
  /** `null` stores a null, as a hand-written row could. */
  verification?: string | null;
  requested_at: Date;
};

export interface PosthogPersonDeletionContractHarness {
  port(): PosthogPersonDeletionPort;
  reset(): Promise<void>;
  /** Stores the rows as given (the raw collection: `requested_at` is the test's). */
  seed(rows: PosthogPersonDeletionSeed[]): Promise<Types.ObjectId[]>;
  /** Every row as stored, read outside the port. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): PosthogPersonDeletionPort;
  /**
   * Whether the store accepts legacy/non-conformant shapes (unknown `status`
   * or `verification` labels, missing `available_at`/`requested_at`, string
   * `vendor_requests_sent`, omitted `error_count`). PostgreSQL enforces CHECK
   * and NOT NULL constraints in `0051_platform_ops_and_misc_tables.sql`;
   * defaults to `true`.
   */
  supportsNonConformantRows?: boolean;
  /**
   * Whether `verification: null` is distinguishable from an absent
   * `verification` field. PostgreSQL represents both as SQL `NULL`;
   * defaults to `true`.
   */
  supportsNullVerificationDistinction?: boolean;
}

const NOW = new Date(Date.UTC(2026, 10, 16, 12, 0, 0));
const MS = (n: number) => new Date(NOW.getTime() + n);
const LEASE_MS = 60_000;
const FAR = new Date(Date.UTC(2099, 0, 1));
const claimAt = (now: Date, leaseToken: string = randomUUID()) => ({
  leaseToken,
  now,
  leaseExpiresAt: new Date(now.getTime() + LEASE_MS),
});
const T = (minute: number) => new Date(Date.UTC(2026, 10, 1, 0, minute, 0));

let counter = 0;
function row(
  overrides: Partial<PosthogPersonDeletionSeed> = {},
): PosthogPersonDeletionSeed {
  counter += 1;
  return {
    distinct_id: `contract-member-${counter}`,
    status: 'pending',
    attempts: 0,
    available_at: MS(-60_000),
    requested_at: T(counter % 50),
    ...overrides,
  };
}

const idOf = (r: unknown) => String((r as { _id: Types.ObjectId })._id);

export function describePosthogPersonDeletionPortContract(
  name: string,
  harness: () => PosthogPersonDeletionContractHarness,
): void {
  describe(`PosthogPersonDeletionPort contract: ${name}`, () => {
    let h: PosthogPersonDeletionContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const storedBy = async (id: Types.ObjectId) =>
      (await h.stored()).find((r) => idOf(r) === String(id)) as Record<
        string,
        unknown
      >;
    const storedFor = async (distinctId: string) =>
      (await h.stored()).filter((r) => r.distinct_id === distinctId);

    describe('enqueue', () => {
      it('creates a pending row with attempts 0, the request time as available_at and requested_at, and the hash', async () => {
        const at = MS(7);
        const answer = await h.port().enqueue({
          distinctId: 'member-a',
          userIdHash: 'hash-a',
          now: at,
        });

        const rows = await storedFor('member-a');
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          distinct_id: 'member-a',
          user_id_hash: 'hash-a',
          status: 'pending',
          attempts: 0,
          available_at: at,
          requested_at: at,
        });
        for (const absent of [
          'lease_token',
          'lease_expires_at',
          'completed_at',
          'last_error',
          'vendor_job_id',
          'vendor_person_uuids',
          'vendor_receipt',
          'verified_at',
          'verification',
        ]) {
          expect(rows[0]).not.toHaveProperty(absent);
        }
        expect(answer).toMatchObject({
          distinct_id: 'member-a',
          status: 'pending',
          attempts: 0,
          requested_at: at,
        });
        expect(String(answer._id)).toBe(idOf(rows[0]));
        expectPlainRow(answer);
      });

      it('stores no user_id_hash when none is given', async () => {
        await h.port().enqueue({ distinctId: 'member-b', now: NOW });
        expect((await storedFor('member-b'))[0]).not.toHaveProperty(
          'user_id_hash',
        );
      });

      it.each(['pending', 'leased', 'completed', 'failed', 'suppressed'])(
        'a second request for a member whose row is %s changes nothing and answers the row as it is',
        async (status) => {
          const [id] = await h.seed([
            row({
              distinct_id: 'member-c',
              status,
              attempts: 3,
              requested_at: T(2),
              available_at: MS(-5),
              last_error: 'earlier',
            }),
          ]);
          const { updatedAt: _before, ...before } = await storedBy(id);
          const answer = await h.port().enqueue({
            distinctId: 'member-c',
            userIdHash: 'another-hash',
            now: MS(99),
          });
          expect(await storedFor('member-c')).toHaveLength(1);
          // Every field stays. `updatedAt` is not pinned: the store's own
          // timestamps may touch it on the no-op upsert.
          const { updatedAt: _after, ...after } = await storedBy(id);
          expect(after).toEqual(before);
          expect(answer).toMatchObject({
            status,
            attempts: 3,
            requested_at: T(2),
          });
          expect(String(answer._id)).toBe(String(id));
        },
      );

      it('ten requests at once for one member leave one row, and every caller gets that row', async () => {
        for (let round = 0; round < 6; round += 1) {
          await h.reset();
          const answers = await Promise.all(
            Array.from({ length: 10 }, (_, i) =>
              h.port().enqueue({
                distinctId: 'member-d',
                userIdHash: `h${i}`,
                now: MS(i),
              }),
            ),
          );
          const rows = await storedFor('member-d');
          expect(rows).toHaveLength(1);
          expect(rows[0]).toMatchObject({ status: 'pending', attempts: 0 });
          expect(new Set(answers.map((a) => String(a._id)))).toEqual(
            new Set([idOf(rows[0])]),
          );
        }
      });

      it('keeps one row per member and one row per request across different members', async () => {
        await Promise.all(
          Array.from({ length: 12 }, (_, i) =>
            h.port().enqueue({ distinctId: `member-${i % 4}`, now: NOW }),
          ),
        );
        expect(await h.stored()).toHaveLength(4);
      });
    });

    describe('suppress', () => {
      it('turns a pending row suppressed, stamps completed_at, sets the reason, removes the token and expiry, and keeps the rest', async () => {
        const [id] = await h.seed([
          row({
            distinct_id: 'member-e',
            status: 'leased',
            lease_token: 'holder',
            lease_expires_at: MS(5),
            attempts: 2,
            vendor_job_id: 'requested:x',
            requested_at: T(3),
          }),
        ]);
        const answer = await h.port().suppress('member-e', MS(9), 'because');
        const stored = await storedBy(id);
        expect(stored).toMatchObject({
          status: 'suppressed',
          completed_at: MS(9),
          last_error: 'because',
          attempts: 2,
          vendor_job_id: 'requested:x',
          requested_at: T(3),
        });
        expect(stored).not.toHaveProperty('lease_token');
        expect(stored).not.toHaveProperty('lease_expires_at');
        expect(answer).toMatchObject({ status: 'suppressed', attempts: 2 });
        expect(String(answer._id)).toBe(String(id));
        expectPlainRow(answer);
      });

      it('without a reason leaves last_error as it was', async () => {
        const [id] = await h.seed([
          row({ distinct_id: 'member-f', last_error: 'earlier' }),
        ]);
        await h.port().suppress('member-f', MS(1));
        expect(await storedBy(id)).toMatchObject({
          status: 'suppressed',
          last_error: 'earlier',
        });
      });

      it('a distinct id with no row gets one: suppressed, attempts 0, available_at and requested_at now', async () => {
        const answer = await h.port().suppress('member-g', MS(4), 'ops');
        const rows = await storedFor('member-g');
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          status: 'suppressed',
          attempts: 0,
          available_at: MS(4),
          requested_at: MS(4),
          completed_at: MS(4),
          last_error: 'ops',
        });
        expect(rows[0]).not.toHaveProperty('user_id_hash');
        expect(answer.status).toBe('suppressed');
      });

      it.each(['completed', 'failed', 'suppressed', 'pending'])(
        'a %s row becomes suppressed',
        async (status) => {
          const [id] = await h.seed([row({ distinct_id: 'member-h', status })]);
          await h.port().suppress('member-h', MS(2));
          expect((await storedBy(id)).status).toBe('suppressed');
        },
      );

      it('ends a held claim: the holder can no longer write', async () => {
        const [id] = await h.seed([row({ distinct_id: 'member-i' })]);
        await h.port().claimNext(claimAt(NOW, 'holder'));
        await h.port().suppress('member-i', MS(1));
        await expect(h.port().markPending(id, 'holder', MS(9))).resolves.toBe(
          'lost',
        );
        expect((await storedBy(id)).status).toBe('suppressed');
      });

      it('ten at once for one member leave one suppressed row', async () => {
        for (let round = 0; round < 6; round += 1) {
          await h.reset();
          await Promise.all(
            Array.from({ length: 10 }, (_, i) =>
              h.port().suppress('member-j', MS(i)),
            ),
          );
          const rows = await storedFor('member-j');
          expect(rows).toHaveLength(1);
          expect(rows[0].status).toBe('suppressed');
        }
      });

      it('an enqueue racing a suppress for a new member leaves one row, and never leaves it pending after the suppress', async () => {
        for (let round = 0; round < 6; round += 1) {
          await h.reset();
          await Promise.all([
            h.port().enqueue({ distinctId: 'member-k', now: MS(1) }),
            h.port().suppress('member-k', MS(2)),
            h.port().enqueue({ distinctId: 'member-k', now: MS(3) }),
          ]);
          const rows = await storedFor('member-k');
          expect(rows).toHaveLength(1);
          expect(rows[0].status).toBe('suppressed');
        }
      });
    });

    describe('isSuppressed', () => {
      it.each([
        ['completed', true],
        ['suppressed', true],
        ['pending', false],
        ['leased', false],
        ['failed', false],
      ])('a %s row answers %s', async (status, expected) => {
        await h.seed([row({ distinct_id: 'member-l', status })]);
        await expect(h.port().isSuppressed('member-l')).resolves.toBe(expected);
      });

      it('answers false for a member with no row, and looks at that member only', async () => {
        await h.seed([row({ distinct_id: 'other', status: 'suppressed' })]);
        await expect(h.port().isSuppressed('member-m')).resolves.toBe(false);
      });
    });

    describe('isErased', () => {
      it.each([
        ['pending', true],
        ['leased', true],
        ['completed', true],
        ['suppressed', true],
        ['failed', true],
      ])(
        'a %s row answers %s: a row means the member asked',
        async (status, expected) => {
          await h.seed([row({ distinct_id: 'member-e', status })]);
          await expect(h.port().isErased('member-e')).resolves.toBe(expected);
        },
      );

      it('answers false for a member with no row, and looks at that member only', async () => {
        await h.seed([row({ distinct_id: 'other', status: 'pending' })]);
        await expect(h.port().isErased('member-none')).resolves.toBe(false);
      });
    });

    describe('listErasedDistinctIds', () => {
      it('answers the distinct id of every row whatever its status, and says the limit was not hit', async () => {
        await h.seed(
          ['pending', 'leased', 'completed', 'suppressed', 'failed'].map(
            (status) => row({ distinct_id: `erased-${status}`, status }),
          ),
        );
        const answer = await h.port().listErasedDistinctIds(100);
        expect([...answer.ids].sort()).toEqual(
          [
            'erased-completed',
            'erased-failed',
            'erased-leased',
            'erased-pending',
            'erased-suppressed',
          ].sort(),
        );
        expect(answer.truncated).toBe(false);
      });

      it('answers ids only: plain strings, nothing else from the row', async () => {
        await h.seed([
          row({
            distinct_id: 'erased-x',
            user_id_hash: 'hash-x',
            last_error: 'boom',
          }),
        ]);
        const answer = await h.port().listErasedDistinctIds(10);
        expect(Object.keys(answer).sort()).toEqual(['ids', 'truncated']);
        expect(answer.ids).toEqual(['erased-x']);
      });

      it('answers an empty list and not truncated on an empty collection', async () => {
        await expect(h.port().listErasedDistinctIds(10)).resolves.toEqual({
          ids: [],
          truncated: false,
        });
      });

      it('is not truncated when the rows are exactly the limit', async () => {
        await h.seed([row(), row(), row()]);
        const answer = await h.port().listErasedDistinctIds(3);
        expect(answer.ids).toHaveLength(3);
        expect(answer.truncated).toBe(false);
      });

      it('stops at the limit and says so when there are more rows', async () => {
        await h.seed([row(), row(), row(), row()]);
        const answer = await h.port().listErasedDistinctIds(3);
        expect(answer.ids).toHaveLength(3);
        expect(new Set(answer.ids).size).toBe(3);
        expect(answer.truncated).toBe(true);
      });

      it.each([0, -1, 1.5, Number.NaN])(
        'refuses the limit %p',
        async (limit) => {
          await expect(h.port().listErasedDistinctIds(limit)).rejects.toThrow();
        },
      );
    });

    describe('countQueued', () => {
      it('counts pending and leased rows, due or not, and nothing else', async () => {
        await h.seed([
          row({ status: 'pending' }),
          row({ status: 'pending', available_at: MS(99_999) }),
          row({ status: 'leased', lease_token: 't' }),
          row({ status: 'completed' }),
          row({ status: 'failed' }),
          row({ status: 'suppressed' }),
        ]);
        await expect(h.port().countQueued()).resolves.toBe(3);
      });

      it('answers 0 for an empty collection', async () => {
        await expect(h.port().countQueued()).resolves.toBe(0);
      });
    });

    describe('claimNext: which rows', () => {
      it('answers null when the collection is empty', async () => {
        await expect(h.port().claimNext(claimAt(NOW))).resolves.toBeNull();
      });

      it.each([
        ['pending and due', { status: 'pending', available_at: MS(-1) }],
        [
          'leased and its lease ran out',
          { status: 'leased', lease_token: 'old', lease_expires_at: MS(-1) },
        ],
        [
          'leased and its lease ran out, whatever its available_at',
          {
            status: 'leased',
            lease_token: 'old',
            lease_expires_at: MS(-1),
            available_at: MS(1),
          },
        ],
        [
          'leased with no expiry stored (a crashed process left it)',
          { status: 'leased', lease_token: 'old' },
        ],
        [
          'leased with no expiry and no token',
          { status: 'leased', available_at: MS(99) },
        ],
      ])('claims a row that is %s', async (_label, fields) => {
        const [id] = await h.seed([row(fields)]);
        const claimed = await h.port().claimNext(claimAt(NOW));
        expect(claimed && String(claimed._id)).toBe(String(id));
      });

      it.each([
        ['pending, not yet due', { status: 'pending', available_at: MS(1) }],
        [
          'leased and its lease still runs',
          {
            status: 'leased',
            lease_token: 'old',
            lease_expires_at: MS(30_000),
            available_at: MS(-1),
          },
        ],
        [
          'leased and its lease runs one millisecond longer',
          {
            status: 'leased',
            lease_token: 'old',
            lease_expires_at: MS(1),
            available_at: MS(-1),
          },
        ],
        [
          'pending with a running lease field and a future available_at',
          { status: 'pending', available_at: MS(1), lease_expires_at: MS(-1) },
        ],
        ['completed', { status: 'completed', available_at: MS(-1) }],
        ['failed', { status: 'failed', available_at: MS(-1) }],
        ['suppressed', { status: 'suppressed', available_at: MS(-1) }],
        ['an unknown status', { status: 'weird', available_at: MS(-1) }],
        [
          'pending with no available_at',
          { status: 'pending', available_at: null },
        ],
        [
          'failed with an expired lease field',
          { status: 'failed', lease_expires_at: MS(-1) },
        ],
        [
          'suppressed with no lease expiry',
          { status: 'suppressed', lease_token: 'old' },
        ],
      ])('refuses a row that is %s', async (label, fields) => {
        if (
          h.supportsNonConformantRows === false &&
          (label === 'an unknown status' ||
            label === 'pending with no available_at')
        ) {
          return;
        }
        const [id] = await h.seed([row(fields)]);
        await expect(h.port().claimNext(claimAt(NOW))).resolves.toBeNull();
        expect((await storedBy(id)).status).toBe(fields.status);
      });

      it('takes the available_at boundary instant for a pending row: equal to now is due, one millisecond later is not, one before is', async () => {
        await h.seed([row({ status: 'pending', available_at: MS(1) })]);
        await expect(h.port().claimNext(claimAt(NOW))).resolves.toBeNull();
        await h.reset();
        const [equal] = await h.seed([
          row({ status: 'pending', available_at: NOW }),
        ]);
        expect(String((await h.port().claimNext(claimAt(NOW)))?._id)).toBe(
          String(equal),
        );
        await h.reset();
        const [before] = await h.seed([
          row({ status: 'pending', available_at: MS(-1) }),
        ]);
        expect(String((await h.port().claimNext(claimAt(NOW)))?._id)).toBe(
          String(before),
        );
      });

      it('takes the lease boundary instant: expiry equal to now is claimable, one millisecond later is not, one before is', async () => {
        const stale = {
          status: 'leased',
          lease_token: 'old',
          available_at: MS(-1),
        };
        await h.seed([row({ ...stale, lease_expires_at: MS(1) })]);
        await expect(h.port().claimNext(claimAt(NOW))).resolves.toBeNull();
        await h.reset();
        const [equal] = await h.seed([
          row({ ...stale, lease_expires_at: NOW }),
        ]);
        expect(String((await h.port().claimNext(claimAt(NOW)))?._id)).toBe(
          String(equal),
        );
        await h.reset();
        const [before] = await h.seed([
          row({ ...stale, lease_expires_at: MS(-1) }),
        ]);
        expect(String((await h.port().claimNext(claimAt(NOW)))?._id)).toBe(
          String(before),
        );
      });

      it('judges eligibility by the now the caller passes, not the store clock', async () => {
        await h.seed([row({ available_at: new Date('2099-01-01') })]);
        await expect(h.port().claimNext(claimAt(NOW))).resolves.toBeNull();
        await expect(
          h.port().claimNext(claimAt(new Date('2099-01-02'))),
        ).resolves.not.toBeNull();
      });

      it('a row held on a running lease is not claimed again; once the lease ran out the next caller takes it and the first holder loses it', async () => {
        const [id] = await h.seed([row()]);
        const first = await h.port().claimNext(claimAt(NOW, 'first'));
        expect(first?.attempts).toBe(1);
        // The first lease runs until NOW + LEASE_MS.
        await expect(
          h.port().claimNext(claimAt(MS(1), 'second')),
        ).resolves.toBeNull();
        await expect(
          h.port().claimNext(claimAt(MS(LEASE_MS - 1), 'second')),
        ).resolves.toBeNull();
        expect((await storedBy(id)).lease_token).toBe('first');

        const second = await h
          .port()
          .claimNext(claimAt(MS(LEASE_MS), 'second'));
        expect(String(second?._id)).toBe(String(id));
        expect(second).toMatchObject({ attempts: 2, lease_token: 'second' });
        await expect(h.port().markPending(id, 'first', FAR)).resolves.toBe(
          'lost',
        );
        await expect(h.port().markPending(id, 'second', FAR)).resolves.toBe(
          'applied',
        );
      });
    });

    describe('claimNext: what it sets and answers', () => {
      it('sets the status, token and expiry, adds 1 to attempts, keeps the failure and the vendor job, and answers the row as it now is', async () => {
        const [id] = await h.seed([
          row({
            distinct_id: 'member-n',
            user_id_hash: 'hash-n',
            attempts: 2,
            last_error: 'earlier',
            vendor_job_id: 'requested:2026-11-01T00:00:00.000Z',
            requested_at: T(7),
          }),
        ]);
        const claim = claimAt(NOW, 'token-1');
        const claimed = await h.port().claimNext(claim);

        expect(claimed).toMatchObject({
          distinct_id: 'member-n',
          user_id_hash: 'hash-n',
          status: 'leased',
          lease_token: 'token-1',
          lease_expires_at: claim.leaseExpiresAt,
          attempts: 3,
          last_error: 'earlier',
          vendor_job_id: 'requested:2026-11-01T00:00:00.000Z',
          requested_at: T(7),
        });
        expect(await storedBy(id)).toMatchObject({
          status: 'leased',
          lease_token: 'token-1',
          lease_expires_at: claim.leaseExpiresAt,
          attempts: 3,
        });
        expect(claimed?._id).toBeInstanceOf(Types.ObjectId);
        expect(claimed?.requested_at).toBeInstanceOf(Date);
        expect(claimed?.lease_expires_at).toBeInstanceOf(Date);
      });

      it('answers a plain row, the uuids and the receipt plain too', async () => {
        await h.seed([
          row({
            vendor_person_uuids: ['uuid-a', 'uuid-b'],
            vendor_receipt: {
              persons_found: 2,
              persons_queued_for_deletion: 2,
              events_queued_for_deletion: true,
            },
            error_count: 2,
          }),
        ]);
        const claimed = await h.port().claimNext(claimAt(NOW));
        expectPlainRow(claimed);
        expectPlainRow(claimed?.vendor_receipt);
        expect(Object.getPrototypeOf(claimed?.vendor_person_uuids)).toBe(
          Array.prototype,
        );
        expect(claimed).toMatchObject({
          vendor_person_uuids: ['uuid-a', 'uuid-b'],
          vendor_receipt: {
            persons_found: 2,
            persons_queued_for_deletion: 2,
            events_queued_for_deletion: true,
          },
          error_count: 2,
        });
      });

      it('keeps the error count and the request fields as they were', async () => {
        const [id] = await h.seed([
          row({
            error_count: 5,
            vendor_job_id: 'requested:x',
            vendor_person_uuids: ['uuid-a'],
          }),
        ]);
        await h.port().claimNext(claimAt(NOW));
        expect(await storedBy(id)).toMatchObject({
          error_count: 5,
          vendor_job_id: 'requested:x',
          vendor_person_uuids: ['uuid-a'],
        });
      });

      it('changes only the row it claims', async () => {
        await h.seed([
          row({ requested_at: T(1) }),
          row({ requested_at: T(2) }),
        ]);
        await h.port().claimNext(claimAt(NOW));
        const statuses = (await h.stored())
          .map((r) => r.status as string)
          .sort();
        expect(statuses).toEqual(['leased', 'pending']);
      });
    });

    describe('claimNext: order', () => {
      it('takes the oldest requested_at first, whatever the status or available_at', async () => {
        const [newest, oldest, middle] = await h.seed([
          row({ status: 'pending', requested_at: T(30), available_at: MS(-9) }),
          row({ status: 'pending', requested_at: T(10), available_at: MS(-1) }),
          row({
            status: 'leased',
            lease_token: 'old',
            requested_at: T(20),
            available_at: MS(-99),
          }),
        ]);
        const order: string[] = [];
        for (let i = 0; i < 3; i += 1) {
          const claimed = await h.port().claimNext(claimAt(NOW));
          if (!claimed) break;
          order.push(String(claimed._id));
          // Hand it back for later, so the next claim moves on.
          await h
            .port()
            .markPending(claimed._id, claimed.lease_token as string, FAR);
        }
        expect(order).toEqual([oldest, middle, newest].map(String));
      });

      it('on equal requested_at takes one of the tied rows and never a younger one', async () => {
        const [a, b] = await h.seed([
          row({ requested_at: T(5) }),
          row({ requested_at: T(5) }),
          row({ requested_at: T(6) }),
        ]);
        const first = (await h
          .port()
          .claimNext(claimAt(NOW))) as PosthogPersonDeletionRow;
        await h.port().markPending(first._id, first.lease_token as string, FAR);
        const second = (await h
          .port()
          .claimNext(claimAt(NOW))) as PosthogPersonDeletionRow;
        expect(new Set([String(first._id), String(second._id)])).toEqual(
          new Set([String(a), String(b)]),
        );
      });

      it('skips a row that is not claimable and takes the next oldest', async () => {
        const [, due] = await h.seed([
          row({ requested_at: T(1), available_at: MS(1) }),
          row({ requested_at: T(2) }),
        ]);
        expect(String((await h.port().claimNext(claimAt(NOW)))?._id)).toBe(
          String(due),
        );
      });
    });

    describe('claimNext: concurrent consumers', () => {
      /** Each consumer claims until it gets nothing; answers what it got. */
      async function drain(
        consumers: number,
      ): Promise<Array<{ token: string; ids: string[] }>> {
        return Promise.all(
          Array.from({ length: consumers }, async () => {
            const token = randomUUID();
            const ids: string[] = [];
            // Bounded, so a claim that never lets a row go fails the counts
            // instead of looping.
            for (let i = 0; i < 100; i += 1) {
              const claimed = await h.port().claimNext(claimAt(NOW, token));
              if (!claimed) break;
              ids.push(String(claimed._id));
            }
            return { token, ids };
          }),
        );
      }

      const rounds = 12;

      it.each([
        [2, 24],
        [10, 40],
      ])(
        '%i consumers at once over %i due rows claim every row exactly once, over many rounds',
        async (consumers, rows) => {
          for (let round = 0; round < rounds; round += 1) {
            await h.reset();
            const ids = await h.seed(
              Array.from({ length: rows }, (_, i) =>
                row({ requested_at: T(i), available_at: MS(-1) }),
              ),
            );

            const results = await drain(consumers);

            const all = results.flatMap((r) => r.ids);
            expect(all).toHaveLength(rows);
            expect(new Set(all).size).toBe(rows);
            expect(new Set(all)).toEqual(new Set(ids.map(String)));
            // No row was claimed twice, and each row holds the token of the
            // consumer that got it.
            const holder = new Map<string, string>();
            for (const r of results)
              for (const id of r.ids) holder.set(id, r.token);
            for (const stored of await h.stored()) {
              expect(stored.attempts).toBe(1);
              expect(stored.status).toBe('leased');
              expect(stored.lease_token).toBe(holder.get(idOf(stored)));
            }
          }
        },
      );

      it('ten consumers at once over one due row: exactly one gets it, the rest get nothing', async () => {
        for (let round = 0; round < rounds; round += 1) {
          await h.reset();
          const [id] = await h.seed([row()]);
          const claims = await Promise.all(
            Array.from({ length: 10 }, () => {
              const claim = claimAt(NOW);
              return h
                .port()
                .claimNext(claim)
                .then((claimed) => ({ claimed, token: claim.leaseToken }));
            }),
          );
          const winners = claims.filter((c) => c.claimed !== null);
          expect(winners).toHaveLength(1);
          expect(String(winners[0].claimed?._id)).toBe(String(id));
          const stored = await storedBy(id);
          expect(stored.attempts).toBe(1);
          expect(stored.lease_token).toBe(winners[0].token);
        }
      });

      it('ten consumers at once over one leased row with no expiry: exactly one gets it', async () => {
        for (let round = 0; round < 4; round += 1) {
          await h.reset();
          const [id] = await h.seed([
            row({ status: 'leased', lease_token: 'crashed', attempts: 1 }),
          ]);
          const claims = await Promise.all(
            Array.from({ length: 10 }, () => h.port().claimNext(claimAt(NOW))),
          );
          expect(claims.filter((c) => c !== null)).toHaveLength(1);
          expect((await storedBy(id)).attempts).toBe(2);
        }
      });

      it('one consumer that hands each row back drains the due rows once each, oldest first', async () => {
        const ids = await h.seed(
          Array.from({ length: 40 }, (_, i) =>
            row({ requested_at: T(i), available_at: MS(-1) }),
          ),
        );
        const order: string[] = [];
        for (let i = 0; i < 100; i += 1) {
          const claimed = await h.port().claimNext(claimAt(NOW, 'only'));
          if (!claimed) break;
          order.push(String(claimed._id));
          await h.port().markPending(claimed._id, 'only', FAR);
        }
        expect(order).toEqual(ids.map(String));
        for (const stored of await h.stored()) expect(stored.attempts).toBe(1);
      });

      it('consumers that hand each row back never lose a claim from the count, however the claims interleave', async () => {
        for (let round = 0; round < 4; round += 1) {
          await h.reset();
          await h.seed(
            Array.from({ length: 12 }, (_, i) =>
              row({ requested_at: T(i), available_at: MS(-1) }),
            ),
          );
          const results = await Promise.all(
            Array.from({ length: 5 }, async () => {
              const token = randomUUID();
              const got: Array<{ id: string; attempts: number }> = [];
              // Bounded: a hand-back that loses its token leaves the row due
              // for the next claim, so a consumer may go round a few times.
              for (let i = 0; i < 20; i += 1) {
                const claimed = await h.port().claimNext(claimAt(NOW, token));
                if (!claimed) break;
                got.push({
                  id: String(claimed._id),
                  attempts: claimed.attempts,
                });
                await h.port().markPending(claimed._id, token, FAR);
              }
              return got;
            }),
          );
          const claims = results.flat();
          for (const stored of await h.stored()) {
            const mine = claims.filter((c) => c.id === idOf(stored));
            expect(stored.attempts).toBe(mine.length);
            expect(mine.map((c) => c.attempts).sort((x, y) => x - y)).toEqual(
              mine.map((_, i) => i + 1),
            );
          }
        }
      });

      it('claims the same way for rows whose lease ran out', async () => {
        for (let round = 0; round < 4; round += 1) {
          await h.reset();
          const ids = await h.seed(
            Array.from({ length: 20 }, (_, i) =>
              row({
                status: 'leased',
                lease_token: 'old',
                lease_expires_at: MS(-1),
                attempts: 1,
                requested_at: T(i),
              }),
            ),
          );
          const all = (await drain(10)).flatMap((r) => r.ids);
          expect(all).toHaveLength(20);
          expect(new Set(all)).toEqual(new Set(ids.map(String)));
          for (const stored of await h.stored())
            expect(stored.attempts).toBe(2);
        }
      });
    });

    describe('the writes after a claim', () => {
      async function claimed(
        overrides: Partial<PosthogPersonDeletionSeed> = {},
      ) {
        const [id] = await h.seed([row(overrides)]);
        const claim = claimAt(NOW, 'holder');
        const got = (await h
          .port()
          .claimNext(claim)) as PosthogPersonDeletionRow;
        return { id, claim, got };
      }

      const receipt = {
        persons_found: 1,
        persons_queued_for_deletion: 1,
        events_queued_for_deletion: true,
      };

      it('recordAttempt: sets the uuids, the time and the sent counter and nothing else; the holder keeps the lease', async () => {
        const { id } = await claimed({ last_error: 'earlier', error_count: 2 });
        const before = await storedBy(id);
        await expect(
          h.port().recordAttempt(id, 'holder', {
            personUuids: ['uuid-a', 'uuid-b'],
            personRequestedAt: MS(1_000),
          }),
        ).resolves.toBe('applied');
        expect(await storedBy(id)).toEqual({
          ...before,
          vendor_person_uuids: ['uuid-a', 'uuid-b'],
          vendor_person_requested_at: MS(1_000),
          vendor_requests_sent: 1,
          updatedAt: expect.any(Date),
        });
        await expect(h.port().markPending(id, 'holder', MS(5))).resolves.toBe(
          'applied',
        );
      });

      it('recordAttempt: adds 1 to the counter on every call, a row stored with none counts from 0', async () => {
        const { id } = await claimed();
        expect(await storedBy(id)).not.toHaveProperty('vendor_requests_sent');
        for (let n = 1; n <= 4; n += 1) {
          await h.port().recordAttempt(id, 'holder', { personUuids: [] });
          expect((await storedBy(id)).vendor_requests_sent).toBe(n);
        }
        const { id: other } = await claimed({ vendor_requests_sent: 5 });
        await h.port().recordAttempt(other, 'holder', { personUuids: [] });
        expect((await storedBy(other)).vendor_requests_sent).toBe(6);
      });

      it('recordAttempt: an empty list leaves the stored list alone, and never clears it', async () => {
        const { id } = await claimed({ vendor_person_uuids: ['uuid-a'] });
        await h.port().recordAttempt(id, 'holder', { personUuids: [] });
        expect((await storedBy(id)).vendor_person_uuids).toEqual(['uuid-a']);
        await h.port().recordAttempt(id, 'holder', {
          personUuids: ['uuid-a', 'uuid-b'],
        });
        expect((await storedBy(id)).vendor_person_uuids).toEqual([
          'uuid-a',
          'uuid-b',
        ]);
      });

      it('recordAttempt: an empty list on a row with none stores no list', async () => {
        const { id } = await claimed();
        await h.port().recordAttempt(id, 'holder', { personUuids: [] });
        expect(await storedBy(id)).not.toHaveProperty('vendor_person_uuids');
      });

      it('recordAttempt: sets the time once; a later time, or none, leaves it', async () => {
        const { id } = await claimed();
        await h.port().recordAttempt(id, 'holder', {
          personUuids: ['uuid-a'],
          personRequestedAt: MS(1_000),
        });
        await h.port().recordAttempt(id, 'holder', {
          personUuids: ['uuid-a'],
          personRequestedAt: MS(9_000),
        });
        await h.port().recordAttempt(id, 'holder', {
          personUuids: ['uuid-a'],
        });
        expect((await storedBy(id)).vendor_person_requested_at).toEqual(
          MS(1_000),
        );
        const { id: stored } = await claimed({
          vendor_person_requested_at: MS(-7),
        });
        await h.port().recordAttempt(stored, 'holder', {
          personUuids: ['uuid-a'],
          personRequestedAt: MS(100),
        });
        expect((await storedBy(stored)).vendor_person_requested_at).toEqual(
          MS(-7),
        );
      });

      it('recordAttempt: with a wrong token, or after the lease went to another claimer, nothing is written', async () => {
        const { id } = await claimed();
        const before = await storedBy(id);
        await expect(
          h.port().recordAttempt(id, 'not-the-holder', {
            personUuids: ['uuid-a'],
            personRequestedAt: MS(100),
          }),
        ).resolves.toBe('lost');
        expect(await storedBy(id)).toEqual(before);

        await h.port().claimNext(claimAt(MS(LEASE_MS), 'second'));
        const taken = await storedBy(id);
        await expect(
          h.port().recordAttempt(id, 'holder', { personUuids: ['uuid-a'] }),
        ).resolves.toBe('lost');
        expect(await storedBy(id)).toEqual(taken);
        await expect(
          h
            .port()
            .recordAttempt(new Types.ObjectId(), 'second', { personUuids: [] }),
        ).resolves.toBe('lost');
      });

      it('recordPersons: sets the uuids and the time once and does not count a request', async () => {
        const { id } = await claimed({ vendor_requests_sent: 1 });
        await expect(
          h.port().recordPersons(id, 'holder', {
            personUuids: ['uuid-9'],
            personRequestedAt: MS(2_000),
          }),
        ).resolves.toBe('applied');
        await h.port().recordPersons(id, 'holder', {
          personUuids: ['uuid-9'],
          personRequestedAt: MS(8_000),
        });
        expect(await storedBy(id)).toMatchObject({
          vendor_person_uuids: ['uuid-9'],
          vendor_person_requested_at: MS(2_000),
          vendor_requests_sent: 1,
        });
      });

      it('recordPersons: with nothing to write it changes nothing, and still answers lost for a token the row does not hold', async () => {
        const { id } = await claimed({ vendor_person_uuids: ['uuid-a'] });
        const before = await storedBy(id);
        await expect(
          h.port().recordPersons(id, 'holder', { personUuids: [] }),
        ).resolves.toBe('applied');
        expect(await storedBy(id)).toEqual(before);
        await expect(
          h.port().recordPersons(id, 'not-the-holder', { personUuids: [] }),
        ).resolves.toBe('lost');
      });

      it('recordPersons: with a wrong token nothing is written', async () => {
        const { id } = await claimed();
        const before = await storedBy(id);
        await expect(
          h.port().recordPersons(id, 'not-the-holder', {
            personUuids: ['uuid-a'],
            personRequestedAt: MS(100),
          }),
        ).resolves.toBe('lost');
        expect(await storedBy(id)).toEqual(before);
      });

      it('recordRequest: sets the job marker and the receipt, adds 1 to the answers counter, and touches no uuid or time; the holder keeps the lease', async () => {
        const { id } = await claimed({
          last_error: 'earlier',
          error_count: 2,
          vendor_person_uuids: ['uuid-a', 'uuid-b'],
          vendor_person_requested_at: MS(-9),
          vendor_requests_sent: 1,
        });
        const before = await storedBy(id);
        await expect(
          h.port().recordRequest(id, 'holder', {
            vendorJobId: 'requested:2026-11-16T12:00:00.000Z',
            receipt,
          }),
        ).resolves.toBe('applied');
        expect(await storedBy(id)).toEqual({
          ...before,
          vendor_job_id: 'requested:2026-11-16T12:00:00.000Z',
          vendor_receipt: receipt,
          vendor_answers_read: 1,
          updatedAt: expect.any(Date),
        });
        await expect(h.port().markPending(id, 'holder', MS(5))).resolves.toBe(
          'applied',
        );
      });

      it('recordRequest: adds 1 to the counter each time and leaves a row with no uuids without them', async () => {
        const { id } = await claimed();
        for (let n = 1; n <= 3; n += 1) {
          await h.port().recordRequest(id, 'holder', {
            vendorJobId: `requested:${n}`,
            receipt: { ...receipt, persons_found: 0 },
          });
          expect((await storedBy(id)).vendor_answers_read).toBe(n);
        }
        const stored = await storedBy(id);
        expect(stored).not.toHaveProperty('vendor_person_uuids');
        expect(stored).not.toHaveProperty('vendor_person_requested_at');
      });

      it('recordRequest: a caller that lost its lease writes nothing', async () => {
        const { id } = await claimed();
        await h.port().claimNext(claimAt(MS(LEASE_MS), 'second'));
        const before = await storedBy(id);
        await expect(
          h.port().recordRequest(id, 'holder', {
            vendorJobId: 'requested:x',
            receipt,
          }),
        ).resolves.toBe('lost');
        expect(await storedBy(id)).toEqual(before);
        await expect(
          h.port().recordRequest(new Types.ObjectId(), 'second', {
            vendorJobId: 'requested:y',
            receipt,
          }),
        ).resolves.toBe('lost');
      });

      it('markPending: sets pending and the new available_at, clears the error count, removes the token, expiry and last failure, keeps attempts and the request', async () => {
        const { id } = await claimed({
          last_error: 'earlier',
          attempts: 1,
          error_count: 3,
          vendor_job_id: 'requested:x',
          vendor_person_uuids: ['uuid-a'],
        });
        const availableAt = MS(60_000);
        await expect(
          h.port().markPending(id, 'holder', availableAt),
        ).resolves.toBe('applied');
        const stored = await storedBy(id);
        expect(stored).toMatchObject({
          status: 'pending',
          available_at: availableAt,
          attempts: 2,
          error_count: 0,
          vendor_job_id: 'requested:x',
          vendor_person_uuids: ['uuid-a'],
        });
        for (const gone of ['lease_token', 'lease_expires_at', 'last_error']) {
          expect(stored).not.toHaveProperty(gone);
        }
        // Not claimable before its available_at, claimable at it.
        await expect(
          h.port().claimNext(claimAt(MS(59_999))),
        ).resolves.toBeNull();
        await expect(
          h.port().claimNext(claimAt(MS(60_000))),
        ).resolves.not.toBeNull();
      });

      it('markRetry: sets pending, the new available_at and the message, adds 1 to the error count, and removes the token and expiry', async () => {
        const { id } = await claimed({ error_count: 2 });
        const availableAt = MS(120_000);
        await expect(
          h
            .port()
            .markRetry(id, 'holder', { availableAt, message: 'HTTP 500' }),
        ).resolves.toBe('applied');
        const stored = await storedBy(id);
        expect(stored).toMatchObject({
          status: 'pending',
          available_at: availableAt,
          last_error: 'HTTP 500',
          attempts: 1,
          error_count: 3,
        });
        expect(stored).not.toHaveProperty('lease_token');
        expect(stored).not.toHaveProperty('lease_expires_at');
      });

      it('markRetry: a row stored with no error count counts 1 after its first error, and the row is never dropped however many errors', async () => {
        const { id } = await claimed();
        if (h.supportsNonConformantRows === false) {
          expect((await storedBy(id)).error_count).toBe(0);
        } else {
          expect(await storedBy(id)).not.toHaveProperty('error_count');
        }
        let at = NOW;
        for (let n = 1; n <= 12; n += 1) {
          const token = `t${n}`;
          if (n > 1) {
            at = MS(n * 1_000_000_000);
            await h.port().claimNext(claimAt(at, token));
          }
          await h.port().markRetry(id, n === 1 ? 'holder' : token, {
            availableAt: MS(n * 1_000_000_000 + 1),
            message: 'HTTP 500',
          });
          const stored = await storedBy(id);
          expect(stored.error_count).toBe(n);
          expect(stored.status).toBe('pending');
        }
      });

      it('markDone: sets suppressed with the stamps and a zero error count, removes the token, expiry, last failure and uuids, keeps the request and the receipt', async () => {
        const { id } = await claimed({
          last_error: 'earlier',
          error_count: 4,
          attempts: 6,
          vendor_job_id: 'requested:x',
          vendor_person_uuids: ['uuid-a'],
          vendor_receipt: receipt,
        });
        const at = MS(5);
        await expect(
          h.port().markDone(id, 'holder', {
            at,
            verification: 'provider_completed',
          }),
        ).resolves.toBe('applied');
        const stored = await storedBy(id);
        expect(stored).toMatchObject({
          status: 'suppressed',
          completed_at: at,
          verified_at: at,
          verification: 'provider_completed',
          error_count: 0,
          attempts: 7,
          vendor_job_id: 'requested:x',
          vendor_receipt: receipt,
        });
        for (const gone of [
          'lease_token',
          'lease_expires_at',
          'last_error',
          'vendor_person_uuids',
        ]) {
          expect(stored).not.toHaveProperty(gone);
        }
        await expect(
          h.port().claimNext(claimAt(new Date('2099-01-01'))),
        ).resolves.toBeNull();
        await expect(
          h.port().isSuppressed(String(stored.distinct_id)),
        ).resolves.toBe(true);
      });

      it.each(['no_person_found', 'person_absent_events_unverified'] as const)(
        'markDone: stores the verification %s as given',
        async (verification) => {
          const { id } = await claimed();
          await h.port().markDone(id, 'holder', { at: NOW, verification });
          const stored = await storedBy(id);
          expect(stored).toMatchObject({
            status: 'suppressed',
            completed_at: NOW,
            verification,
          });
          // Neither is a proof: no verified_at.
          expect(stored).not.toHaveProperty('verified_at');
        },
      );

      it.each([
        [
          'markPending',
          (p: PosthogPersonDeletionPort, id: Types.ObjectId) =>
            p.markPending(id, 'not-the-holder', MS(9)),
        ],
        [
          'markRetry',
          (p: PosthogPersonDeletionPort, id: Types.ObjectId) =>
            p.markRetry(id, 'not-the-holder', {
              availableAt: MS(9),
              message: 'm',
            }),
        ],
        [
          'recordAttempt',
          (p: PosthogPersonDeletionPort, id: Types.ObjectId) =>
            p.recordAttempt(id, 'not-the-holder', { personUuids: ['uuid-a'] }),
        ],
        [
          'recordPersons',
          (p: PosthogPersonDeletionPort, id: Types.ObjectId) =>
            p.recordPersons(id, 'not-the-holder', { personUuids: ['uuid-a'] }),
        ],
        [
          'recordRequest',
          (p: PosthogPersonDeletionPort, id: Types.ObjectId) =>
            p.recordRequest(id, 'not-the-holder', {
              vendorJobId: 'requested:x',
              receipt: {
                persons_found: 1,
                persons_queued_for_deletion: 1,
                events_queued_for_deletion: true,
              },
            }),
        ],
        [
          'markDone',
          (p: PosthogPersonDeletionPort, id: Types.ObjectId) =>
            p.markDone(id, 'not-the-holder', {
              at: MS(9),
              verification: 'provider_completed',
            }),
        ],
      ])(
        '%s with a token the row does not hold changes nothing and answers lost',
        async (_name, write) => {
          const { id } = await claimed();
          const before = await storedBy(id);
          await expect(write(h.port(), id)).resolves.toBe('lost');
          expect(await storedBy(id)).toEqual(before);
        },
      );

      it('a consumer that lost its lease to a second claimer cannot mark the row; the new holder can', async () => {
        const { id } = await claimed();
        const taken = await h.port().claimNext(claimAt(MS(LEASE_MS), 'second'));
        expect(String(taken?._id)).toBe(String(id));
        expect(taken?.attempts).toBe(2);

        await expect(
          h.port().markDone(id, 'holder', {
            at: MS(9),
            verification: 'no_person_found',
          }),
        ).resolves.toBe('lost');
        expect(await storedBy(id)).toMatchObject({
          status: 'leased',
          lease_token: 'second',
        });
        await expect(h.port().markPending(id, 'second', MS(5))).resolves.toBe(
          'applied',
        );
      });

      it('a lease that ran out but was not taken over can still be marked by its holder', async () => {
        const { id } = await claimed();
        await expect(
          h.port().markPending(id, 'holder', MS(LEASE_MS * 10)),
        ).resolves.toBe('applied');
      });

      it('answers lost for a row id that does not exist, and for a second write with the same token', async () => {
        const { id } = await claimed();
        await expect(
          h.port().markPending(new Types.ObjectId(), 'holder', MS(1)),
        ).resolves.toBe('lost');
        await expect(h.port().markPending(id, 'holder', MS(1))).resolves.toBe(
          'applied',
        );
        await expect(h.port().markPending(id, 'holder', MS(2))).resolves.toBe(
          'lost',
        );
      });

      it('writes only the row it names', async () => {
        const [a, b] = await h.seed([
          row({ requested_at: T(1) }),
          row({ requested_at: T(2) }),
        ]);
        await h.port().claimNext(claimAt(NOW, 'one'));
        await h.port().markPending(a, 'one', FAR);
        // The next claim takes b, a being pending but not due.
        expect(
          String((await h.port().claimNext(claimAt(NOW, 'two')))?._id),
        ).toBe(String(b));
        await expect(h.port().markPending(a, 'two', FAR)).resolves.toBe('lost');
        expect((await storedBy(b)).status).toBe('leased');
        expect((await storedBy(a)).status).toBe('pending');
      });
    });

    describe('summarize', () => {
      const DAY = 24 * 60 * 60 * 1000;
      const ZEROS = {
        waiting: {
          count: 0,
          oldestRequestedAt: null,
          olderThan14Days: 0,
          withErrors: 0,
          asked: 0,
          notAsked: 0,
          withoutRequestedAt: 0,
        },
        closed: {
          proven: 0,
          noPersonFound: 0,
          personAbsentEventsUnverified: 0,
          unchecked: 0,
        },
        failed: 0,
        other: 0,
      };
      const summaryOf = (over: {
        waiting?: Partial<typeof ZEROS.waiting>;
        closed?: Partial<typeof ZEROS.closed>;
        failed?: number;
        other?: number;
      }) => ({
        waiting: { ...ZEROS.waiting, ...over.waiting },
        closed: { ...ZEROS.closed, ...over.closed },
        failed: over.failed ?? 0,
        other: over.other ?? 0,
      });
      /** A row requested `days` days before NOW unless it says otherwise. */
      const at = (days: number) => new Date(NOW.getTime() - days * DAY);

      it('answers zeros and a null date for an empty collection', async () => {
        await expect(h.port().summarize(NOW)).resolves.toEqual(ZEROS);
      });

      it('puts one row of every kind in exactly one bucket', async () => {
        const includeNonConformant = h.supportsNonConformantRows !== false;
        await h.seed([
          row({ status: 'pending', requested_at: at(1) }),
          row({ status: 'leased', lease_token: 't', requested_at: at(1) }),
          row({
            status: 'suppressed',
            verification: 'provider_completed',
            requested_at: at(1),
          }),
          row({
            status: 'suppressed',
            verification: 'no_person_found',
            requested_at: at(1),
          }),
          row({
            status: 'suppressed',
            verification: 'person_absent_events_unverified',
            requested_at: at(1),
          }),
          row({ status: 'suppressed', requested_at: at(1) }),
          row({ status: 'completed', requested_at: at(1) }),
          row({ status: 'failed', requested_at: at(1) }),
          ...(includeNonConformant
            ? [row({ status: 'archived', requested_at: at(1) })]
            : []),
        ]);
        const answer = await h.port().summarize(NOW);
        expect(answer).toEqual(
          summaryOf({
            waiting: {
              count: 2,
              oldestRequestedAt: at(1),
              notAsked: 2,
            },
            closed: {
              proven: 1,
              noPersonFound: 1,
              personAbsentEventsUnverified: 1,
              unchecked: 2,
            },
            failed: 1,
            other: includeNonConformant ? 1 : 0,
          }),
        );
        const w = answer.waiting;
        const c = answer.closed;
        expect(
          w.count +
            c.proven +
            c.noPersonFound +
            c.personAbsentEventsUnverified +
            c.unchecked +
            answer.failed +
            answer.other,
        ).toBe(includeNonConformant ? 9 : 8);
      });

      it('counts a leased row as waiting', async () => {
        await h.seed([
          row({ status: 'leased', lease_token: 't', requested_at: at(3) }),
        ]);
        const answer = await h.port().summarize(NOW);
        expect(answer.waiting.count).toBe(1);
        expect(answer.waiting.oldestRequestedAt).toEqual(at(3));
      });

      it('counts a closed row with a label it does not know as unchecked', async () => {
        if (h.supportsNonConformantRows === false) return;
        await h.seed([
          row({
            status: 'suppressed',
            verification: 'something_else',
            requested_at: at(1),
          }),
        ]);
        await expect(h.port().summarize(NOW)).resolves.toEqual(
          summaryOf({ closed: { unchecked: 1 } }),
        );
      });

      it('counts a waiting row as older than 14 days only when it is strictly more: exactly 14 days is not, one millisecond more is', async () => {
        await h.seed([
          row({ status: 'pending', requested_at: at(14) }),
          row({
            status: 'pending',
            requested_at: new Date(at(14).getTime() + 1),
          }),
          row({
            status: 'pending',
            requested_at: new Date(at(14).getTime() - 1),
          }),
        ]);
        const answer = await h.port().summarize(NOW);
        expect(answer.waiting.count).toBe(3);
        expect(answer.waiting.olderThan14Days).toBe(1);
      });

      it('leaves a closed row out of the older-than-14-days count', async () => {
        await h.seed([
          row({
            status: 'suppressed',
            verification: 'provider_completed',
            requested_at: at(40),
          }),
          row({ status: 'failed', requested_at: at(40) }),
        ]);
        expect((await h.port().summarize(NOW)).waiting.olderThan14Days).toBe(0);
      });

      it('reads the age against the caller clock and never the store clock', async () => {
        await h.seed([row({ status: 'pending', requested_at: at(10) })]);
        const later = new Date(NOW.getTime() + 5 * DAY);
        expect((await h.port().summarize(NOW)).waiting.olderThan14Days).toBe(0);
        expect((await h.port().summarize(later)).waiting.olderThan14Days).toBe(
          1,
        );
      });

      it('counts a waiting row with errors, and a row with no error_count or 0 as no error', async () => {
        await h.seed([
          row({ status: 'pending', requested_at: at(1) }),
          row({ status: 'pending', error_count: 0, requested_at: at(1) }),
          row({ status: 'pending', error_count: 1, requested_at: at(1) }),
          row({
            status: 'leased',
            lease_token: 't',
            error_count: 5,
            requested_at: at(1),
          }),
          row({ status: 'failed', error_count: 9, requested_at: at(1) }),
        ]);
        const answer = await h.port().summarize(NOW);
        expect(answer.waiting.count).toBe(4);
        expect(answer.waiting.withErrors).toBe(2);
      });

      it('splits waiting rows into asked (a vendor_job_id is stored) and not asked', async () => {
        await h.seed([
          row({
            status: 'pending',
            vendor_job_id: 'requested:2026-11-10T00:00:00.000Z',
            requested_at: at(1),
          }),
          row({
            status: 'leased',
            lease_token: 't',
            vendor_job_id: 'requested:2026-11-11T00:00:00.000Z',
            requested_at: at(1),
          }),
          row({ status: 'pending', requested_at: at(1) }),
          row({
            status: 'suppressed',
            vendor_job_id: 'requested:2026-11-09T00:00:00.000Z',
            requested_at: at(1),
          }),
        ]);
        const answer = await h.port().summarize(NOW);
        expect(answer.waiting.count).toBe(3);
        expect(answer.waiting.asked).toBe(2);
        expect(answer.waiting.notAsked).toBe(1);
      });

      it('counts a waiting row as asked when a request was sent (vendor_requests_sent above 0) even if no answer was recorded', async () => {
        await h.seed([
          row({
            status: 'pending',
            vendor_requests_sent: 1,
            requested_at: at(1),
          }),
          row({
            status: 'leased',
            lease_token: 't',
            vendor_requests_sent: 3,
            vendor_job_id: 'requested:2026-11-10T00:00:00.000Z',
            requested_at: at(1),
          }),
        ]);
        const answer = await h.port().summarize(NOW);
        expect(answer.waiting.count).toBe(2);
        expect(answer.waiting.asked).toBe(2);
        expect(answer.waiting.notAsked).toBe(0);
      });

      it.each([
        ['vendor_requests_sent is 0', { vendor_requests_sent: 0 }],
        [
          'vendor_requests_sent is a string',
          { vendor_requests_sent: '2' as unknown as number },
        ],
        ['vendor_requests_sent is missing', {}],
        ['vendor_job_id is empty', { vendor_job_id: '' }],
      ])(
        'does not count a waiting row as asked when %s',
        async (label, over) => {
          if (
            h.supportsNonConformantRows === false &&
            label === 'vendor_requests_sent is a string'
          ) {
            return;
          }
          await h.seed([
            row({ status: 'pending', requested_at: at(1), ...over }),
          ]);
          const answer = await h.port().summarize(NOW);
          expect(answer.waiting.asked).toBe(0);
          expect(answer.waiting.notAsked).toBe(1);
        },
      );

      it('counts a waiting row with no usable requested_at as without a date, and leaves it out of the oldest date and the 14-day count', async () => {
        if (h.supportsNonConformantRows === false) return;
        await h.seed([
          row({ status: 'pending', requested_at: undefined as never }),
          row({
            status: 'leased',
            lease_token: 't',
            requested_at: null as never,
          }),
          row({
            status: 'pending',
            requested_at: 'a long time ago' as unknown as Date,
          }),
          row({ status: 'pending', requested_at: at(3) }),
          row({ status: 'suppressed', requested_at: undefined as never }),
        ]);
        const answer = await h.port().summarize(NOW);
        expect(answer.waiting.count).toBe(4);
        expect(answer.waiting.withoutRequestedAt).toBe(3);
        expect(answer.waiting.olderThan14Days).toBe(0);
        expect(answer.waiting.oldestRequestedAt).toEqual(at(3));
      });

      it('answers the earliest requested_at among waiting rows only: an older closed row does not move it', async () => {
        await h.seed([
          row({ status: 'pending', requested_at: at(5) }),
          row({ status: 'leased', lease_token: 't', requested_at: at(9) }),
          row({ status: 'pending', requested_at: at(2) }),
          row({ status: 'suppressed', requested_at: at(60) }),
          row({ status: 'failed', requested_at: at(70) }),
        ]);
        expect(
          (await h.port().summarize(NOW)).waiting.oldestRequestedAt,
        ).toEqual(at(9));
      });

      it('answers a null oldest date when nothing is waiting', async () => {
        await h.seed([row({ status: 'failed', requested_at: at(60) })]);
        expect(
          (await h.port().summarize(NOW)).waiting.oldestRequestedAt,
        ).toBeNull();
      });

      it('answers numbers and at most one date, and no string taken from a row', async () => {
        const secrets = [
          'distinct-id-SECRET-1',
          'user-hash-SECRET-2',
          'last-error-SECRET-3 token=abc',
          'lease-token-SECRET-4',
          '0f8fad5b-d9cb-469f-a165-70867728950e',
          'requested:2026-11-10T00:00:00.000Z',
        ];
        await h.seed([
          row({
            distinct_id: secrets[0],
            user_id_hash: secrets[1],
            status: 'leased',
            last_error: secrets[2],
            lease_token: secrets[3],
            vendor_person_uuids: [secrets[4]],
            vendor_job_id: secrets[5],
            vendor_requests_sent: 2,
            error_count: 3,
            requested_at: at(20),
          }),
          row({
            distinct_id: 'distinct-id-SECRET-7',
            user_id_hash: 'user-hash-SECRET-8',
            status: 'suppressed',
            verification: 'provider_completed',
            last_error: 'last-error-SECRET-9',
            requested_at: at(20),
          }),
        ]);
        const answer = await h.port().summarize(NOW);
        const text = JSON.stringify(answer);
        for (const secret of [...secrets, 'SECRET', 'hash', 'token']) {
          expect(text).not.toContain(secret);
        }
        const leaves: unknown[] = [];
        const walk = (value: unknown) => {
          if (value instanceof Date || value === null) leaves.push(value);
          else if (typeof value === 'object')
            Object.values(value as object).forEach(walk);
          else leaves.push(value);
        };
        walk(answer);
        for (const leaf of leaves) {
          expect(
            typeof leaf === 'number' || leaf instanceof Date || leaf === null,
          ).toBe(true);
        }
        expect(leaves.filter((leaf) => leaf instanceof Date)).toHaveLength(1);
      });

      it('writes nothing', async () => {
        await h.seed([
          row({ status: 'pending', requested_at: at(20), error_count: 1 }),
          row({ status: 'suppressed', requested_at: at(20) }),
        ]);
        const before = await h.stored();
        await h.port().summarize(NOW);
        expect(await h.stored()).toEqual(before);
      });
    });

    describe('rearmUnchecked and countRearmable', () => {
      const REARM_AT = MS(123_456);
      const ALL_FIELDS = (over: Partial<PosthogPersonDeletionSeed> = {}) =>
        row({
          distinct_id: 'secret-member-id',
          user_id_hash: 'secret-hash',
          status: 'failed',
          attempts: 8,
          available_at: MS(-5 * 60_000),
          lease_token: 'secret-token',
          lease_expires_at: MS(-1_000),
          completed_at: MS(-2_000),
          last_error: 'secret error text',
          vendor_job_id: 'requested:2026-07-01T00:00:00.000Z',
          vendor_person_uuids: ['3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
          vendor_person_requested_at: MS(-3_000),
          vendor_requests_sent: 2,
          vendor_answers_read: 1,
          vendor_receipt: {
            persons_found: 1,
            persons_queued_for_deletion: 1,
            events_queued_for_deletion: true,
          },
          error_count: 8,
          verified_at: MS(-4_000),
          ...over,
        });
      /** Without the fields Mongoose itself touches on an update. */
      const withoutStamps = (r: Record<string, unknown>) => {
        const { updatedAt: _u, ...rest } = r;
        return rest;
      };
      const REMOVED = [
        'lease_token',
        'lease_expires_at',
        'completed_at',
        'last_error',
      ];

      /** One row of every status, and of every verification on a closed row. */
      async function seedMatrix() {
        const ids: Record<string, Types.ObjectId> = {};
        const rows: Array<[string, PosthogPersonDeletionSeed]> = [
          ['failed', row({ status: 'failed', attempts: 8 })],
          [
            'failedVerified',
            row({ status: 'failed', verification: 'provider_completed' }),
          ],
          [
            'suppressedNone',
            row({ status: 'suppressed', completed_at: MS(-1) }),
          ],
          ['completedNone', row({ status: 'completed', completed_at: MS(-1) })],
          [
            'suppressedProven',
            row({ status: 'suppressed', verification: 'provider_completed' }),
          ],
          [
            'completedProven',
            row({ status: 'completed', verification: 'provider_completed' }),
          ],
          [
            'suppressedNoPerson',
            row({ status: 'suppressed', verification: 'no_person_found' }),
          ],
          [
            'suppressedAbsent',
            row({
              status: 'suppressed',
              verification: 'person_absent_events_unverified',
            }),
          ],
          ...(h.supportsNonConformantRows !== false
            ? ([
                [
                  'suppressedUnknown',
                  row({
                    status: 'suppressed',
                    verification: 'a_label_from_later',
                  }),
                ],
              ] as Array<[string, PosthogPersonDeletionSeed]>)
            : []),
          ...(h.supportsNullVerificationDistinction !== false
            ? ([
                [
                  'suppressedNull',
                  row({ status: 'suppressed', verification: null }),
                ],
                ['failedNull', row({ status: 'failed', verification: null })],
              ] as Array<[string, PosthogPersonDeletionSeed]>)
            : []),
          ['pending', row({ status: 'pending' })],
          [
            'leasedLive',
            row({
              status: 'leased',
              lease_token: 'live',
              lease_expires_at: FAR,
            }),
          ],
          [
            'leasedExpired',
            row({
              status: 'leased',
              lease_token: 'old',
              lease_expires_at: MS(-1_000),
            }),
          ],
          ['leasedNoExpiry', row({ status: 'leased', lease_token: 'old' })],
          ...(h.supportsNonConformantRows !== false
            ? ([['otherStatus', row({ status: 'archived' })]] as Array<
                [string, PosthogPersonDeletionSeed]
              >)
            : []),
        ];
        const stored = await h.seed(rows.map(([, r]) => r));
        rows.forEach(([key], i) => {
          ids[key] = stored[i];
        });
        return ids;
      }

      it('re-arms failed rows and closed rows with no verification field, and only those, and answers counts', async () => {
        const ids = await seedMatrix();
        const before = await h.stored();

        await expect(h.port().rearmUnchecked(REARM_AT)).resolves.toEqual({
          failed: 1,
          closedUnchecked: 2,
        });

        const changed = ['failed', 'suppressedNone', 'completedNone'];
        for (const [key, id] of Object.entries(ids)) {
          const was = before.find((r) => idOf(r) === String(id))!;
          const now = await storedBy(id);
          if (changed.includes(key)) {
            expect(now.status).toBe('pending');
            expect(now.available_at).toEqual(REARM_AT);
          } else {
            expect(withoutStamps(now)).toEqual(withoutStamps(was));
          }
        }
      });

      it('pins what it does with a verification that is null, an unknown label, and a failed row that has one: nothing', async () => {
        const ids = await seedMatrix();
        await h.port().rearmUnchecked(REARM_AT);
        const keys = [
          'failedVerified',
          ...(h.supportsNullVerificationDistinction !== false
            ? ['suppressedNull', 'failedNull']
            : []),
          ...(h.supportsNonConformantRows !== false
            ? ['suppressedUnknown']
            : []),
        ];
        for (const key of keys) {
          const stored = await storedBy(ids[key]);
          expect(stored.status).not.toBe('pending');
          expect(stored.available_at).not.toEqual(REARM_AT);
        }
        if (h.supportsNullVerificationDistinction !== false) {
          expect((await storedBy(ids.suppressedNull)).verification).toBeNull();
        }
      });

      it('never touches a leased row, whatever its lease says, or a pending row', async () => {
        const ids = await seedMatrix();
        const before = await h.stored();
        await h.port().rearmUnchecked(REARM_AT);
        for (const key of [
          'pending',
          'leasedLive',
          'leasedExpired',
          'leasedNoExpiry',
        ]) {
          expect(withoutStamps(await storedBy(ids[key]))).toEqual(
            withoutStamps(before.find((r) => idOf(r) === String(ids[key]))!),
          );
        }
      });

      it.each(['failed', 'suppressed', 'completed'])(
        'a %s row: sets exactly status, available_at and error_count, removes exactly the lease, completed_at and last_error, and keeps every other field',
        async (status) => {
          const [id] = await h.seed([ALL_FIELDS({ status })]);
          const before = withoutStamps(await storedBy(id));

          await h.port().rearmUnchecked(REARM_AT);

          const expected: Record<string, unknown> = {
            ...before,
            status: 'pending',
            available_at: REARM_AT,
            error_count: 0,
          };
          for (const field of REMOVED) delete expected[field];
          // The row had no verification: this one is the fixture's, so remove it.
          expect(withoutStamps(await storedBy(id))).toEqual(expected);
          const keys = Object.keys(await storedBy(id));
          for (const field of REMOVED) expect(keys).not.toContain(field);
        },
      );

      it('keeps the old marker, the attempts and the hash the drain reads', async () => {
        const [id] = await h.seed([ALL_FIELDS()]);
        await h.port().rearmUnchecked(REARM_AT);
        expect(await storedBy(id)).toMatchObject({
          vendor_job_id: 'requested:2026-07-01T00:00:00.000Z',
          attempts: 8,
          distinct_id: 'secret-member-id',
          user_id_hash: 'secret-hash',
          vendor_requests_sent: 2,
        });
      });

      it('takes available_at from the caller, whatever the store clock says', async () => {
        const [id] = await h.seed([row({ status: 'failed' })]);
        const far = new Date(Date.UTC(2031, 0, 2, 3, 4, 5));
        await h.port().rearmUnchecked(far);
        expect((await storedBy(id)).available_at).toEqual(far);
      });

      it('a second call changes nothing and answers zeros', async () => {
        await seedMatrix();
        await h.port().rearmUnchecked(REARM_AT);
        const after = await h.stored();
        await expect(h.port().rearmUnchecked(MS(999_999))).resolves.toEqual({
          failed: 0,
          closedUnchecked: 0,
        });
        expect(await h.stored()).toEqual(after);
      });

      it('answers zeros on an empty collection', async () => {
        await expect(h.port().rearmUnchecked(REARM_AT)).resolves.toEqual({
          failed: 0,
          closedUnchecked: 0,
        });
      });

      it('a re-armed row is claimable at once, at the time it was re-armed, with its old fields', async () => {
        const [id] = await h.seed([ALL_FIELDS()]);
        await h.port().rearmUnchecked(REARM_AT);
        const claimed = await h.port().claimNext(claimAt(REARM_AT, 'tok'));
        expect(String(claimed?._id)).toBe(String(id));
        expect(claimed).toMatchObject({
          status: 'leased',
          lease_token: 'tok',
          attempts: 9,
          vendor_job_id: 'requested:2026-07-01T00:00:00.000Z',
          error_count: 0,
        });
        expect(claimed?.last_error).toBeUndefined();
      });

      it('answers only two numbers: nothing from a row', async () => {
        await h.seed([
          ALL_FIELDS(),
          ALL_FIELDS({ status: 'suppressed', distinct_id: 'secret-2' }),
        ]);
        const dry = await h.port().countRearmable();
        const done = await h.port().rearmUnchecked(REARM_AT);
        for (const answer of [dry, done]) {
          expect(Object.keys(answer).sort()).toEqual([
            'closedUnchecked',
            'failed',
          ]);
          expect(Object.values(answer).every((v) => Number.isInteger(v))).toBe(
            true,
          );
          const text = JSON.stringify(answer);
          for (const secret of ['secret', 'requested:', '3f2504e0']) {
            expect(text).not.toContain(secret);
          }
        }
      });

      it('countRearmable answers the same two counts as the re-arm, and writes nothing', async () => {
        await seedMatrix();
        const before = await h.stored();
        const dry = await h.port().countRearmable();
        expect(dry).toEqual({ failed: 1, closedUnchecked: 2 });
        expect(await h.stored()).toEqual(before);
        await expect(h.port().rearmUnchecked(REARM_AT)).resolves.toEqual(dry);
        await expect(h.port().countRearmable()).resolves.toEqual({
          failed: 0,
          closedUnchecked: 0,
        });
      });

      it('differs from summarize: its unchecked also counts an unknown label and a null verification, which are never re-armed', async () => {
        if (
          h.supportsNonConformantRows === false ||
          h.supportsNullVerificationDistinction === false
        ) {
          return;
        }
        await seedMatrix();
        const summary = await h.port().summarize(NOW);
        const dry = await h.port().countRearmable();
        // 2 with no field, plus the unknown label and the null.
        expect(summary.closed.unchecked).toBe(4);
        expect(dry.closedUnchecked).toBe(2);
        // summarize counts every failed row; the re-arm leaves one that has a verification.
        expect(summary.failed).toBe(3);
        expect(dry.failed).toBe(1);
      });

      it('throws on a store failure and never answers zeros', async () => {
        await expect(h.brokenPort().rearmUnchecked(REARM_AT)).rejects.toThrow();
        await expect(h.brokenPort().countRearmable()).rejects.toThrow();
      });
    });

    describe('a store failure', () => {
      it('throws from every method and never answers null, false, 0 or lost', async () => {
        const broken = h.brokenPort();
        const id = new Types.ObjectId();
        await expect(
          broken.enqueue({ distinctId: 'm', now: NOW }),
        ).rejects.toThrow();
        await expect(broken.suppress('m', NOW)).rejects.toThrow();
        await expect(broken.isSuppressed('m')).rejects.toThrow();
        await expect(broken.isErased('m')).rejects.toThrow();
        await expect(broken.listErasedDistinctIds(10)).rejects.toThrow();
        await expect(broken.countQueued()).rejects.toThrow();
        await expect(broken.summarize(NOW)).rejects.toThrow();
        await expect(broken.claimNext(claimAt(NOW))).rejects.toThrow();
        await expect(
          broken.recordAttempt(id, 't', { personUuids: ['u'] }),
        ).rejects.toThrow();
        await expect(
          broken.recordPersons(id, 't', { personUuids: ['u'] }),
        ).rejects.toThrow();
        await expect(
          broken.recordPersons(id, 't', { personUuids: [] }),
        ).rejects.toThrow();
        await expect(
          broken.recordRequest(id, 't', {
            vendorJobId: 'v',
            receipt: {
              persons_found: 0,
              persons_queued_for_deletion: 0,
              events_queued_for_deletion: false,
            },
          }),
        ).rejects.toThrow();
        await expect(broken.markPending(id, 't', NOW)).rejects.toThrow();
        await expect(
          broken.markRetry(id, 't', { availableAt: NOW, message: 'm' }),
        ).rejects.toThrow();
        await expect(
          broken.markDone(id, 't', {
            at: NOW,
            verification: 'no_person_found',
          }),
        ).rejects.toThrow();
      });
    });
  });
}
