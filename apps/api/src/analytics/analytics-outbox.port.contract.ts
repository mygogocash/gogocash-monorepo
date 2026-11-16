import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  AnalyticsOutboxPort,
  AnalyticsOutboxRow,
} from './analytics-outbox.port';

/**
 * The contract every `AnalyticsOutboxPort` adapter keeps (#6400 Part 8). The
 * MongoDB adapter runs it now; a Postgres adapter runs the same suite. It pins
 * what the outbox consumer did before the move: which rows one claim may take,
 * in which order, the single-row guarantee under concurrent consumers, and what
 * each write after a claim does, including the answer to a consumer that no
 * longer holds the row.
 */
export type AnalyticsOutboxSeed = {
  _id?: Types.ObjectId;
  event_name?: string;
  distinct_id?: string;
  payload?: Record<string, unknown>;
  occurred_at?: Date;
  status: string;
  attempts?: number;
  /** Left out: a stored row with no `available_at`. */
  available_at?: Date | null;
  lease_token?: string;
  lease_expires_at?: Date;
  last_error?: string;
  error_class?: string;
  createdAt: Date;
};

export interface AnalyticsOutboxContractHarness {
  port(): AnalyticsOutboxPort;
  reset(): Promise<void>;
  /** Stores the rows as given (the raw collection: `createdAt` is the test's). */
  seed(rows: AnalyticsOutboxSeed[]): Promise<Types.ObjectId[]>;
  /** Every row as stored, read outside the port. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): AnalyticsOutboxPort;
}

const NOW = new Date(Date.UTC(2026, 10, 16, 12, 0, 0));
const MS = (n: number) => new Date(NOW.getTime() + n);
const LEASE_MS = 30_000;
const claimAt = (now: Date, leaseToken: string = randomUUID()) => ({
  leaseToken,
  now,
  leaseExpiresAt: new Date(now.getTime() + LEASE_MS),
});
const T = (minute: number) => new Date(Date.UTC(2026, 10, 1, 0, minute, 0));

let counter = 0;
function row(
  overrides: Partial<AnalyticsOutboxSeed> = {},
): AnalyticsOutboxSeed {
  counter += 1;
  return {
    event_name: `contract_event_${counter}`,
    distinct_id: `contract-member-${counter}`,
    payload: { band: '1k-5k' },
    occurred_at: T(0),
    status: 'pending',
    attempts: 0,
    available_at: MS(-60_000),
    createdAt: T(counter % 50),
    ...overrides,
  };
}

const idOf = (r: unknown) => String((r as { _id: Types.ObjectId })._id);

export function describeAnalyticsOutboxPortContract(
  name: string,
  harness: () => AnalyticsOutboxContractHarness,
): void {
  describe(`AnalyticsOutboxPort contract: ${name}`, () => {
    let h: AnalyticsOutboxContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const storedBy = async (id: Types.ObjectId) =>
      (await h.stored()).find((r) => idOf(r) === String(id)) as Record<
        string,
        unknown
      >;

    describe('claimNext: which rows', () => {
      it('answers null when the collection is empty', async () => {
        await expect(h.port().claimNext(claimAt(NOW))).resolves.toBeNull();
      });

      it.each([
        ['pending and due', { status: 'pending', available_at: MS(-1) }],
        ['retryable and due', { status: 'retryable', available_at: MS(-1) }],
        [
          'leased and its lease ran out',
          { status: 'leased', lease_token: 'old', lease_expires_at: MS(-1) },
        ],
      ])('claims a row that is %s', async (_label, fields) => {
        const [id] = await h.seed([row(fields)]);
        const claimed = await h.port().claimNext(claimAt(NOW));
        expect(claimed && String(claimed._id)).toBe(String(id));
      });

      it.each([
        ['pending, not yet due', { status: 'pending', available_at: MS(1) }],
        [
          'retryable, not yet due',
          { status: 'retryable', available_at: MS(1) },
        ],
        [
          'leased and its lease still runs',
          { status: 'leased', lease_token: 'old', lease_expires_at: MS(1) },
        ],
        [
          'leased with no expiry',
          { status: 'leased', lease_token: 'old', available_at: MS(-1) },
        ],
        ['completed', { status: 'completed', available_at: MS(-1) }],
        ['quarantined', { status: 'quarantined', available_at: MS(-1) }],
        [
          'pending with no available_at',
          { status: 'pending', available_at: null },
        ],
        ['an unknown status', { status: 'weird', available_at: MS(-1) }],
        [
          'completed with an expired lease field',
          { status: 'completed', lease_expires_at: MS(-1) },
        ],
        [
          'pending with an expired lease field and a future available_at',
          { status: 'pending', available_at: MS(1), lease_expires_at: MS(-1) },
        ],
      ])('refuses a row that is %s', async (_label, fields) => {
        const [id] = await h.seed([row(fields)]);
        await expect(h.port().claimNext(claimAt(NOW))).resolves.toBeNull();
        expect((await storedBy(id)).status).toBe(fields.status);
      });

      it('takes the boundary instant: available_at equal to now is due, one millisecond later is not', async () => {
        await h.seed([
          row({ status: 'pending', available_at: MS(1) }),
          row({ status: 'retryable', available_at: MS(1) }),
        ]);
        await expect(h.port().claimNext(claimAt(NOW))).resolves.toBeNull();
        await h.reset();
        const [pending] = await h.seed([
          row({ status: 'pending', available_at: NOW }),
        ]);
        const claimed = await h.port().claimNext(claimAt(NOW));
        expect(claimed && String(claimed._id)).toBe(String(pending));
      });

      it('takes a lease at the boundary: expiry equal to now is claimable, one millisecond later is not, one before is', async () => {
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
        await h.seed([
          row({ status: 'pending', available_at: new Date('2099-01-01') }),
        ]);
        await expect(h.port().claimNext(claimAt(NOW))).resolves.toBeNull();
        await expect(
          h.port().claimNext(claimAt(new Date('2099-01-02'))),
        ).resolves.not.toBeNull();
      });

      it('a lease that ran out is claimable again and takes its attempt count on from where it was', async () => {
        const [id] = await h.seed([
          row({
            status: 'leased',
            lease_token: 'old',
            lease_expires_at: MS(-1),
            attempts: 3,
          }),
        ]);
        const claim = claimAt(NOW, 'new-token');
        const claimed = await h.port().claimNext(claim);
        expect(claimed).toMatchObject({
          status: 'leased',
          lease_token: 'new-token',
          attempts: 4,
        });
        expect((await storedBy(id)).lease_token).toBe('new-token');
        // The new lease holds: nothing else is claimable now.
        await expect(h.port().claimNext(claimAt(NOW))).resolves.toBeNull();
      });
    });

    describe('claimNext: what it sets and answers', () => {
      it('sets the status, token and expiry, adds 1 to attempts, and answers the row as it now is', async () => {
        const [id] = await h.seed([
          row({
            event_name: 'withdraw_requested',
            distinct_id: 'member-a',
            payload: { amount_band: '1k-5k' },
            occurred_at: T(7),
            attempts: 2,
            status: 'retryable',
            last_error: 'earlier',
            error_class: 'timeout',
          }),
        ]);
        const claim = claimAt(NOW, 'token-1');
        const claimed = await h.port().claimNext(claim);

        expect(claimed).toMatchObject({
          status: 'leased',
          lease_token: 'token-1',
          lease_expires_at: claim.leaseExpiresAt,
          attempts: 3,
          event_name: 'withdraw_requested',
          distinct_id: 'member-a',
          payload: { amount_band: '1k-5k' },
          occurred_at: T(7),
          // The claim does not clear the last failure.
          last_error: 'earlier',
          error_class: 'timeout',
        });
        const stored = await storedBy(id);
        expect(stored).toMatchObject({
          status: 'leased',
          lease_token: 'token-1',
          lease_expires_at: claim.leaseExpiresAt,
          attempts: 3,
        });
        expect(claimed?._id).toBeInstanceOf(Types.ObjectId);
        expect(claimed?.occurred_at).toBeInstanceOf(Date);
        expect(claimed?.lease_expires_at).toBeInstanceOf(Date);
      });

      it('answers a plain row', async () => {
        await h.seed([row()]);
        expectPlainRow(await h.port().claimNext(claimAt(NOW)));
      });

      it('keeps an empty payload as an empty object', async () => {
        await h.seed([row({ payload: {} })]);
        const claimed = await h.port().claimNext(claimAt(NOW));
        expect(claimed?.payload).toEqual({});
      });

      it('keeps a nested payload as stored', async () => {
        const payload = { a: { b: [1, { c: null }], d: {} }, e: 'x' };
        await h.seed([row({ payload })]);
        const claimed = await h.port().claimNext(claimAt(NOW));
        expect(claimed?.payload).toEqual(payload);
      });

      it('changes only the rows it claims', async () => {
        await h.seed([
          row({ status: 'pending', createdAt: T(1) }),
          row({ status: 'pending', createdAt: T(2) }),
        ]);
        await h.port().claimNext(claimAt(NOW));
        const statuses = (await h.stored())
          .map((r) => r.status as string)
          .sort();
        expect(statuses).toEqual(['leased', 'pending']);
      });
    });

    describe('claimNext: order', () => {
      it('takes the oldest createdAt first, whatever the status or available_at', async () => {
        const [newest, oldest, middle] = await h.seed([
          row({ status: 'pending', createdAt: T(30), available_at: MS(-9) }),
          row({
            status: 'retryable',
            createdAt: T(10),
            available_at: MS(-1),
          }),
          row({
            status: 'leased',
            lease_token: 'old',
            lease_expires_at: MS(-5),
            createdAt: T(20),
            available_at: MS(-99),
          }),
        ]);
        const order: string[] = [];
        for (let i = 0; i < 10; i += 1) {
          const claimed = await h.port().claimNext(claimAt(NOW));
          if (!claimed) break;
          order.push(String(claimed._id));
        }
        expect(order).toEqual([oldest, middle, newest].map(String));
      });

      it('on equal createdAt takes one of the tied rows and never a younger one', async () => {
        const [a, b] = await h.seed([
          row({ createdAt: T(5) }),
          row({ createdAt: T(5) }),
          row({ createdAt: T(6) }),
        ]);
        const first = await h.port().claimNext(claimAt(NOW));
        const second = await h.port().claimNext(claimAt(NOW));
        expect(new Set([String(first?._id), String(second?._id)])).toEqual(
          new Set([String(a), String(b)]),
        );
      });

      it('skips a due row only when it is not claimable, and takes the next oldest', async () => {
        const [, due] = await h.seed([
          row({ status: 'pending', createdAt: T(1), available_at: MS(1) }),
          row({ status: 'pending', createdAt: T(2) }),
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
                row({ createdAt: T(i), available_at: MS(-1) }),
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
                createdAt: T(i),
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
      async function claimed(overrides: Partial<AnalyticsOutboxSeed> = {}) {
        const [id] = await h.seed([row(overrides)]);
        const claim = claimAt(NOW, 'holder');
        const got = (await h.port().claimNext(claim)) as AnalyticsOutboxRow;
        return { id, claim, got };
      }

      it('markCompleted: sets completed, completed_at and delivered_at, and removes the token, expiry and last failure', async () => {
        const { id } = await claimed({
          status: 'retryable',
          last_error: 'earlier',
          error_class: 'timeout',
          attempts: 1,
        });
        const at = MS(5);
        await expect(h.port().markCompleted(id, 'holder', at)).resolves.toBe(
          'applied',
        );
        const stored = await storedBy(id);
        expect(stored).toMatchObject({
          status: 'completed',
          completed_at: at,
          delivered_at: at,
          attempts: 2,
        });
        for (const gone of [
          'lease_token',
          'lease_expires_at',
          'last_error',
          'error_class',
        ]) {
          expect(stored).not.toHaveProperty(gone);
        }
      });

      it('markQuarantined: sets quarantined, the message and the class, and removes the token and expiry', async () => {
        const { id } = await claimed();
        await expect(
          h.port().markQuarantined(id, 'holder', {
            message: 'HTTP 400',
            errorClass: 'client_error',
          }),
        ).resolves.toBe('applied');
        const stored = await storedBy(id);
        expect(stored).toMatchObject({
          status: 'quarantined',
          last_error: 'HTTP 400',
          error_class: 'client_error',
        });
        expect(stored).not.toHaveProperty('lease_token');
        expect(stored).not.toHaveProperty('lease_expires_at');
        expect(stored).not.toHaveProperty('completed_at');
      });

      it('markRetryable: sets retryable, the new available_at, the message and the class, and removes the token and expiry', async () => {
        const { id } = await claimed();
        const availableAt = MS(60_000);
        await expect(
          h.port().markRetryable(id, 'holder', {
            availableAt,
            message: 'HTTP 429',
            errorClass: 'rate_limited',
          }),
        ).resolves.toBe('applied');
        const stored = await storedBy(id);
        expect(stored).toMatchObject({
          status: 'retryable',
          available_at: availableAt,
          last_error: 'HTTP 429',
          error_class: 'rate_limited',
          attempts: 1,
        });
        expect(stored).not.toHaveProperty('lease_token');
        expect(stored).not.toHaveProperty('lease_expires_at');
        // Not claimable before its available_at, claimable at it.
        await expect(
          h.port().claimNext(claimAt(MS(59_999))),
        ).resolves.toBeNull();
        await expect(
          h.port().claimNext(claimAt(MS(60_000))),
        ).resolves.not.toBeNull();
      });

      it.each([
        [
          'markCompleted',
          (p: AnalyticsOutboxPort, id: Types.ObjectId) =>
            p.markCompleted(id, 'not-the-holder', MS(5)),
        ],
        [
          'markQuarantined',
          (p: AnalyticsOutboxPort, id: Types.ObjectId) =>
            p.markQuarantined(id, 'not-the-holder', {
              message: 'm',
              errorClass: 'unknown',
            }),
        ],
        [
          'markRetryable',
          (p: AnalyticsOutboxPort, id: Types.ObjectId) =>
            p.markRetryable(id, 'not-the-holder', {
              availableAt: MS(9),
              message: 'm',
              errorClass: 'unknown',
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

      it('a consumer whose lease ran out and was taken over cannot mark the row; the new holder can', async () => {
        const { id } = await claimed();
        // The first lease ends, and a second consumer takes the row.
        const second = claimAt(MS(LEASE_MS + 1), 'second');
        const taken = await h.port().claimNext(second);
        expect(String(taken?._id)).toBe(String(id));
        expect(taken?.attempts).toBe(2);

        await expect(
          h.port().markCompleted(id, 'holder', MS(LEASE_MS + 2)),
        ).resolves.toBe('lost');
        expect((await storedBy(id)).status).toBe('leased');
        expect((await storedBy(id)).lease_token).toBe('second');

        await expect(
          h.port().markCompleted(id, 'second', MS(LEASE_MS + 3)),
        ).resolves.toBe('applied');
        expect((await storedBy(id)).status).toBe('completed');
      });

      it('a lease that ran out but was not taken over can still be marked by its holder', async () => {
        const { id } = await claimed();
        await expect(
          h.port().markCompleted(id, 'holder', MS(LEASE_MS * 10)),
        ).resolves.toBe('applied');
      });

      it('answers lost for a row id that does not exist, and a second write with the same token', async () => {
        const { id } = await claimed();
        await expect(
          h.port().markCompleted(new Types.ObjectId(), 'holder', MS(1)),
        ).resolves.toBe('lost');
        await expect(h.port().markCompleted(id, 'holder', MS(1))).resolves.toBe(
          'applied',
        );
        await expect(h.port().markCompleted(id, 'holder', MS(2))).resolves.toBe(
          'lost',
        );
      });

      it('writes only the row it names', async () => {
        const [a, b] = await h.seed([
          row({ createdAt: T(1) }),
          row({ createdAt: T(2) }),
        ]);
        await h.port().claimNext(claimAt(NOW, 'one'));
        await h.port().claimNext(claimAt(NOW, 'two'));
        await h.port().markCompleted(a, 'one', MS(1));
        expect((await storedBy(b)).status).toBe('leased');
      });
    });

    describe('a store failure', () => {
      it('throws from every method and never answers null or lost', async () => {
        const broken = h.brokenPort();
        const id = new Types.ObjectId();
        await expect(broken.claimNext(claimAt(NOW))).rejects.toThrow();
        await expect(broken.markCompleted(id, 't', NOW)).rejects.toThrow();
        await expect(
          broken.markQuarantined(id, 't', { message: 'm', errorClass: 'e' }),
        ).rejects.toThrow();
        await expect(
          broken.markRetryable(id, 't', {
            availableAt: NOW,
            message: 'm',
            errorClass: 'e',
          }),
        ).rejects.toThrow();
      });
    });
  });
}
