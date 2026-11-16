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
 * It pins today's behaviour, weaknesses included. The one that matters: the
 * claim never reads `lease_expires_at`, so a row held on a running lease is
 * claimed again by the next caller. The cases that show it say so by name; a
 * fix is its own change and flips them.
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
          'leased, due, and its lease ran out',
          { status: 'leased', lease_token: 'old', lease_expires_at: MS(-1) },
        ],
        [
          'leased, due, with no expiry stored',
          { status: 'leased', lease_token: 'old' },
        ],
      ])('claims a row that is %s', async (_label, fields) => {
        const [id] = await h.seed([row(fields)]);
        const claimed = await h.port().claimNext(claimAt(NOW));
        expect(claimed && String(claimed._id)).toBe(String(id));
      });

      it('claims a leased row whose lease still runs (today lease_expires_at is never read)', async () => {
        const [id] = await h.seed([
          row({
            status: 'leased',
            lease_token: 'old',
            lease_expires_at: MS(30_000),
            available_at: MS(-1),
          }),
        ]);
        const claimed = await h.port().claimNext(claimAt(NOW, 'new'));
        expect(claimed && String(claimed._id)).toBe(String(id));
        expect((await storedBy(id)).lease_token).toBe('new');
      });

      it.each([
        ['pending, not yet due', { status: 'pending', available_at: MS(1) }],
        [
          'leased, not yet due, whatever its lease',
          {
            status: 'leased',
            lease_token: 'old',
            lease_expires_at: MS(-1),
            available_at: MS(1),
          },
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
      ])('refuses a row that is %s', async (_label, fields) => {
        const [id] = await h.seed([row(fields)]);
        await expect(h.port().claimNext(claimAt(NOW))).resolves.toBeNull();
        expect((await storedBy(id)).status).toBe(fields.status);
      });

      it.each(['pending', 'leased'])(
        'takes the boundary instant for a %s row: available_at equal to now is due, one millisecond later is not, one before is',
        async (status) => {
          const stale = {
            status,
            ...(status === 'leased' ? { lease_token: 'old' } : {}),
          };
          await h.seed([row({ ...stale, available_at: MS(1) })]);
          await expect(h.port().claimNext(claimAt(NOW))).resolves.toBeNull();
          await h.reset();
          const [equal] = await h.seed([row({ ...stale, available_at: NOW })]);
          expect(String((await h.port().claimNext(claimAt(NOW)))?._id)).toBe(
            String(equal),
          );
          await h.reset();
          const [before] = await h.seed([
            row({ ...stale, available_at: MS(-1) }),
          ]);
          expect(String((await h.port().claimNext(claimAt(NOW)))?._id)).toBe(
            String(before),
          );
        },
      );

      it('judges eligibility by the now the caller passes, not the store clock', async () => {
        await h.seed([row({ available_at: new Date('2099-01-01') })]);
        await expect(h.port().claimNext(claimAt(NOW))).resolves.toBeNull();
        await expect(
          h.port().claimNext(claimAt(new Date('2099-01-02'))),
        ).resolves.not.toBeNull();
      });

      it('a row held on a running lease is claimed again by the next caller, and the first holder then loses it (pinned: no lease check)', async () => {
        const [id] = await h.seed([row()]);
        const first = await h.port().claimNext(claimAt(NOW, 'first'));
        const second = await h.port().claimNext(claimAt(MS(1), 'second'));
        expect(first?.attempts).toBe(1);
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

      it('answers a plain row', async () => {
        await h.seed([row()]);
        expectPlainRow(await h.port().claimNext(claimAt(NOW)));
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
      /**
       * `count` claims fired at once, each with its own token. Pinned: the claim
       * never reads `lease_expires_at`, so the callers do not spread over the
       * due rows. Every one of them gets the oldest row, and the increment is
       * still one atomic step per claim: the attempt counts the callers saw are
       * 1..count with no repeat, and the token left is the last claimer's.
       */
      async function fireClaims(count: number) {
        return Promise.all(
          Array.from({ length: count }, () => {
            const claim = claimAt(NOW);
            return h
              .port()
              .claimNext(claim)
              .then((claimed) => ({ claimed, token: claim.leaseToken }));
          }),
        );
      }

      const rounds = 12;

      it.each([
        [2, 24],
        [10, 40],
      ])(
        '%i consumers at once over %i due rows all get the oldest row, and the attempt count is exact, over many rounds (pinned: no lease check)',
        async (consumers, rows) => {
          for (let round = 0; round < rounds; round += 1) {
            await h.reset();
            const ids = await h.seed(
              Array.from({ length: rows }, (_, i) =>
                row({ requested_at: T(i), available_at: MS(-1) }),
              ),
            );

            const claims = await fireClaims(consumers);

            expect(claims.every((c) => c.claimed !== null)).toBe(true);
            expect(new Set(claims.map((c) => String(c.claimed?._id)))).toEqual(
              new Set([String(ids[0])]),
            );
            const attempts = claims
              .map((c) => (c.claimed as PosthogPersonDeletionRow).attempts)
              .sort((x, y) => x - y);
            expect(attempts).toEqual(claims.map((_, i) => i + 1));
            const last = claims.find(
              (c) =>
                (c.claimed as PosthogPersonDeletionRow).attempts === consumers,
            );
            for (const stored of await h.stored()) {
              if (idOf(stored) === String(ids[0])) {
                expect(stored.attempts).toBe(consumers);
                expect(stored.lease_token).toBe(last?.token);
              } else {
                expect(stored.attempts).toBe(0);
                expect(stored.status).toBe('pending');
              }
            }
          }
        },
      );

      it('ten consumers at once over one due row: the attempt count is exact and exactly one token is left on the row', async () => {
        for (let round = 0; round < rounds; round += 1) {
          await h.reset();
          const [id] = await h.seed([row()]);
          const claims = await fireClaims(10);
          const winners = claims.filter((c) => c.claimed !== null);
          // Pinned: how many callers get the row is not one.
          expect(winners).toHaveLength(10);
          const attempts = winners
            .map((w) => (w.claimed as PosthogPersonDeletionRow).attempts)
            .sort((x, y) => x - y);
          expect(attempts).toEqual(winners.map((_, i) => i + 1));
          const stored = await storedBy(id);
          expect(stored.attempts).toBe(10);
          const last = winners.find(
            (w) => (w.claimed as PosthogPersonDeletionRow).attempts === 10,
          );
          expect(stored.lease_token).toBe(last?.token);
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

      it('rows whose lease ran out are claimed the same way: the oldest first, the count carried on', async () => {
        const ids = await h.seed(
          Array.from({ length: 5 }, (_, i) =>
            row({
              status: 'leased',
              lease_token: 'old',
              lease_expires_at: MS(-1),
              attempts: 1,
              requested_at: T(i),
            }),
          ),
        );
        const claims = await fireClaims(10);
        expect(new Set(claims.map((c) => String(c.claimed?._id)))).toEqual(
          new Set([String(ids[0])]),
        );
        expect((await storedBy(ids[0])).attempts).toBe(11);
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

      it('recordVendorJob: sets vendor_job_id and nothing else, with no token', async () => {
        const { id } = await claimed({ last_error: 'earlier' });
        const before = await storedBy(id);
        await expect(
          h.port().recordVendorJob(id, 'requested:2026-11-16T12:00:00.000Z'),
        ).resolves.toBe('applied');
        expect(await storedBy(id)).toEqual({
          ...before,
          vendor_job_id: 'requested:2026-11-16T12:00:00.000Z',
          updatedAt: expect.any(Date),
        });
      });

      it('recordVendorJob: writes for a caller that lost its lease (it matches on the id alone), and answers missing for an unknown id', async () => {
        const { id } = await claimed();
        await h.port().claimNext(claimAt(MS(1), 'second'));
        await expect(h.port().recordVendorJob(id, 'requested:x')).resolves.toBe(
          'applied',
        );
        expect((await storedBy(id)).vendor_job_id).toBe('requested:x');
        await expect(
          h.port().recordVendorJob(new Types.ObjectId(), 'requested:y'),
        ).resolves.toBe('missing');
      });

      it('markPending: sets pending and the new available_at, removes the token, expiry and last failure, keeps attempts', async () => {
        const { id } = await claimed({
          last_error: 'earlier',
          attempts: 1,
          vendor_job_id: 'requested:x',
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
          vendor_job_id: 'requested:x',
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

      it('markRetry: sets pending, the new available_at and the message, and removes the token and expiry', async () => {
        const { id } = await claimed();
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
        });
        expect(stored).not.toHaveProperty('lease_token');
        expect(stored).not.toHaveProperty('lease_expires_at');
      });

      it('markFailed: sets failed and the message, removes the token and expiry, and the row is never claimed again', async () => {
        const { id } = await claimed({ attempts: 7 });
        await expect(
          h.port().markFailed(id, 'holder', 'HTTP 500 again'),
        ).resolves.toBe('applied');
        const stored = await storedBy(id);
        expect(stored).toMatchObject({
          status: 'failed',
          last_error: 'HTTP 500 again',
          attempts: 8,
        });
        expect(stored).not.toHaveProperty('lease_token');
        expect(stored).not.toHaveProperty('lease_expires_at');
        expect(stored).not.toHaveProperty('completed_at');
        await expect(
          h.port().claimNext(claimAt(new Date('2099-01-01'))),
        ).resolves.toBeNull();
        await expect(
          h.port().isSuppressed(String(stored.distinct_id)),
        ).resolves.toBe(false);
      });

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
          'markFailed',
          (p: PosthogPersonDeletionPort, id: Types.ObjectId) =>
            p.markFailed(id, 'not-the-holder', 'm'),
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
        const taken = await h
          .port()
          .claimNext(claimAt(MS(LEASE_MS + 1), 'second'));
        expect(String(taken?._id)).toBe(String(id));
        expect(taken?.attempts).toBe(2);

        await expect(h.port().markFailed(id, 'holder', 'late')).resolves.toBe(
          'lost',
        );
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

    describe('a store failure', () => {
      it('throws from every method and never answers null, false, 0 or lost', async () => {
        const broken = h.brokenPort();
        const id = new Types.ObjectId();
        await expect(
          broken.enqueue({ distinctId: 'm', now: NOW }),
        ).rejects.toThrow();
        await expect(broken.suppress('m', NOW)).rejects.toThrow();
        await expect(broken.isSuppressed('m')).rejects.toThrow();
        await expect(broken.countQueued()).rejects.toThrow();
        await expect(broken.claimNext(claimAt(NOW))).rejects.toThrow();
        await expect(broken.recordVendorJob(id, 'v')).rejects.toThrow();
        await expect(broken.markPending(id, 't', NOW)).rejects.toThrow();
        await expect(
          broken.markRetry(id, 't', { availableAt: NOW, message: 'm' }),
        ).rejects.toThrow();
        await expect(broken.markFailed(id, 't', 'm')).rejects.toThrow();
      });
    });
  });
}
