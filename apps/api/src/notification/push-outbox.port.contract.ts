import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { PushOutboxPort, PushOutboxRow } from './push-outbox.port';

/**
 * The contract every `PushOutboxPort` adapter keeps (#6400 Parts 10 and 13). The
 * MongoDB adapter runs it now; a Postgres adapter runs the same suite. It pins
 * what the push outbox consumer did before the move: which rows one claim may
 * take (a `pending` row is not one of them), in which order, the single-row
 * guarantee under concurrent consumers, and what each write after a claim
 * does, including the answer to a consumer that no longer holds the row. Every
 * token here is synthetic; no row holds a push token (the outbox never does).
 */
export type PushOutboxSeed = {
  user_id?: Types.ObjectId;
  device_id?: Types.ObjectId;
  transport?: string;
  idempotency_key?: string;
  payload?: Record<string, unknown>;
  locale?: string;
  status: string;
  attempts?: number;
  /** Left out: a stored row with no `available_at`. */
  available_at?: Date | null;
  lease_token?: string;
  lease_expires_at?: Date;
  completed_at?: Date;
  error_class?: string;
  createdAt?: Date;
};

export interface PushOutboxContractCapabilities {
  /** PG `0045` does not store `__v`. */
  storesMongooseVersion?: boolean;
  /** PG `0045` declares `available_at timestamptz NOT NULL`. */
  supportsNullAvailableAt?: boolean;
}

export interface PushOutboxContractHarness {
  port(): PushOutboxPort;
  reset(): Promise<void>;
  /** Stores the rows as given (the raw collection: every field is the test's). */
  seed(rows: PushOutboxSeed[]): Promise<Types.ObjectId[]>;
  /** Every row as stored, read outside the port. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): PushOutboxPort;
  capabilities?: PushOutboxContractCapabilities;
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
function row(overrides: Partial<PushOutboxSeed> = {}): PushOutboxSeed {
  counter += 1;
  return {
    payload: { title: 'Paid', body: 'Your withdrawal was paid.' },
    locale: 'th',
    status: 'retryable',
    attempts: 1,
    available_at: MS(-60_000),
    createdAt: T(counter % 50),
    ...overrides,
  };
}

const idOf = (r: unknown) => String((r as { _id: Types.ObjectId })._id);

export function describePushOutboxPortContract(
  name: string,
  harness: () => PushOutboxContractHarness,
): void {
  describe(`PushOutboxPort contract: ${name}`, () => {
    let h: PushOutboxContractHarness;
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
        ['retryable and due', { status: 'retryable', available_at: MS(-1) }],
        [
          'leased and its lease ran out',
          { status: 'leased', lease_token: 'old', lease_expires_at: MS(-1) },
        ],
        [
          'leased and its lease ran out, though available_at is in the future',
          {
            status: 'leased',
            lease_token: 'old',
            lease_expires_at: MS(-1),
            available_at: MS(99_999),
          },
        ],
      ])('claims a row that is %s', async (_label, fields) => {
        const [id] = await h.seed([row(fields)]);
        const claimed = await h.port().claimNext(claimAt(NOW));
        expect(claimed && String(claimed._id)).toBe(String(id));
      });

      it.each([
        [
          'retryable, not yet due',
          { status: 'retryable', available_at: MS(1) },
        ],
        [
          'pending and due (not a status the consumer claims)',
          { status: 'pending', available_at: MS(-1) },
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
          'retryable with no available_at',
          { status: 'retryable', available_at: null },
        ],
        ['an unknown status', { status: 'weird', available_at: MS(-1) }],
        [
          'completed with an expired lease field',
          { status: 'completed', lease_expires_at: MS(-1) },
        ],
        [
          'retryable with an expired lease field and a future available_at',
          {
            status: 'retryable',
            available_at: MS(1),
            lease_expires_at: MS(-1),
          },
        ],
      ])('refuses a row that is %s', async (_label, fields) => {
        if (
          'available_at' in fields &&
          fields.available_at === null &&
          h.capabilities?.supportsNullAvailableAt === false
        ) {
          return;
        }
        const [id] = await h.seed([row(fields)]);
        await expect(h.port().claimNext(claimAt(NOW))).resolves.toBeNull();
        expect((await storedBy(id)).status).toBe(fields.status);
      });

      it('takes the boundary instant: available_at equal to now is due, one millisecond later is not', async () => {
        await h.seed([row({ status: 'retryable', available_at: MS(1) })]);
        await expect(h.port().claimNext(claimAt(NOW))).resolves.toBeNull();
        await h.reset();
        const [equal] = await h.seed([
          row({ status: 'retryable', available_at: NOW }),
        ]);
        expect(String((await h.port().claimNext(claimAt(NOW)))?._id)).toBe(
          String(equal),
        );
        await h.reset();
        const [before] = await h.seed([
          row({ status: 'retryable', available_at: MS(-1) }),
        ]);
        expect(String((await h.port().claimNext(claimAt(NOW)))?._id)).toBe(
          String(before),
        );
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
          row({
            status: 'retryable',
            available_at: new Date('2099-01-01'),
          }),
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
        const userId = new Types.ObjectId();
        const deviceId = new Types.ObjectId();
        const [id] = await h.seed([
          row({
            user_id: userId,
            device_id: deviceId,
            transport: 'web',
            idempotency_key: 'event:push:occ-1:device-1',
            payload: { title: 'T', body: 'B', path: '/wallet' },
            locale: 'vi',
            attempts: 2,
            status: 'retryable',
            error_class: 'rate_limited',
          }),
        ]);
        const claim = claimAt(NOW, 'token-1');
        const claimed = await h.port().claimNext(claim);

        expect(claimed).toMatchObject({
          user_id: userId,
          device_id: deviceId,
          transport: 'web',
          idempotency_key: 'event:push:occ-1:device-1',
          payload: { title: 'T', body: 'B', path: '/wallet' },
          locale: 'vi',
          status: 'leased',
          lease_token: 'token-1',
          lease_expires_at: claim.leaseExpiresAt,
          attempts: 3,
          // The claim does not clear the last failure.
          error_class: 'rate_limited',
        });
        expect(await storedBy(id)).toMatchObject({
          status: 'leased',
          lease_token: 'token-1',
          lease_expires_at: claim.leaseExpiresAt,
          attempts: 3,
        });
        expect(claimed?._id).toBeInstanceOf(Types.ObjectId);
        expect(claimed?.device_id).toBeInstanceOf(Types.ObjectId);
        expect(claimed?.available_at).toBeInstanceOf(Date);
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
        const payload = {
          title: 'T',
          body: 'B',
          data: { a: 'x', empty: '' },
          extra: { b: [1, { c: null }], d: {} },
        };
        await h.seed([row({ payload })]);
        const claimed = await h.port().claimNext(claimAt(NOW));
        expect(claimed?.payload).toEqual(payload);
      });

      it('changes only the rows it claims', async () => {
        await h.seed([
          row({ status: 'retryable', available_at: MS(-2) }),
          row({ status: 'retryable', available_at: MS(-1) }),
        ]);
        await h.port().claimNext(claimAt(NOW));
        const statuses = (await h.stored())
          .map((r) => r.status as string)
          .sort();
        expect(statuses).toEqual(['leased', 'retryable']);
      });
    });

    describe('claimNext: order', () => {
      it('takes the oldest available_at first, whatever the status or createdAt, a lapsed lease by the available_at it kept', async () => {
        const [newest, oldest, middle] = await h.seed([
          row({
            status: 'retryable',
            createdAt: T(1),
            available_at: MS(-1),
          }),
          row({
            status: 'retryable',
            createdAt: T(30),
            available_at: MS(-9_000),
          }),
          row({
            status: 'leased',
            lease_token: 'old',
            lease_expires_at: MS(-5),
            createdAt: T(20),
            available_at: MS(-5_000),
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

      it('on equal available_at takes one of the tied rows and never a younger one', async () => {
        const [a, b] = await h.seed([
          row({ available_at: MS(-500) }),
          row({ available_at: MS(-500) }),
          row({ available_at: MS(-100) }),
        ]);
        const first = await h.port().claimNext(claimAt(NOW));
        const second = await h.port().claimNext(claimAt(NOW));
        expect(new Set([String(first?._id), String(second?._id)])).toEqual(
          new Set([String(a), String(b)]),
        );
      });

      it('skips an older row that is not claimable, and takes the next oldest', async () => {
        const [, due] = await h.seed([
          row({ status: 'retryable', available_at: MS(1) }),
          row({ status: 'retryable', available_at: MS(-1) }),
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
                row({ available_at: MS(-1 - i), attempts: 1 }),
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
              expect(stored.attempts).toBe(2);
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
          expect(stored.attempts).toBe(2);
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
                available_at: MS(-1 - i),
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
      async function claimed(overrides: Partial<PushOutboxSeed> = {}) {
        const [id] = await h.seed([row(overrides)]);
        const claim = claimAt(NOW, 'holder');
        const got = (await h.port().claimNext(claim)) as PushOutboxRow;
        return { id, claim, got };
      }

      it('markCompleted: sets completed and completed_at, and removes the token and expiry', async () => {
        const { id } = await claimed({ attempts: 1 });
        const at = MS(5);
        await expect(
          h.port().markCompleted(id, 'holder', { at }),
        ).resolves.toBe('applied');
        const stored = await storedBy(id);
        expect(stored).toMatchObject({
          status: 'completed',
          completed_at: at,
          attempts: 2,
        });
        expect(stored).not.toHaveProperty('lease_token');
        expect(stored).not.toHaveProperty('lease_expires_at');
        expect(stored).not.toHaveProperty('error_class');
      });

      it('markCompleted: sets the error class when given one', async () => {
        const { id } = await claimed();
        await h.port().markCompleted(id, 'holder', {
          at: MS(5),
          errorClass: 'device_pruned',
        });
        expect(await storedBy(id)).toMatchObject({
          status: 'completed',
          error_class: 'device_pruned',
        });
      });

      it.each([
        ['no class', undefined],
        ['an empty class', ''],
      ])(
        'markCompleted with %s leaves the earlier error class as it was',
        async (_label, errorClass) => {
          const { id } = await claimed({ error_class: 'rate_limited' });
          await h.port().markCompleted(id, 'holder', { at: MS(5), errorClass });
          expect((await storedBy(id)).error_class).toBe('rate_limited');
        },
      );

      it('markQuarantined: sets quarantined, completed_at and the class, and removes the token and expiry', async () => {
        const { id } = await claimed();
        const at = MS(7);
        await expect(
          h
            .port()
            .markQuarantined(id, 'holder', { at, errorClass: 'MessageTooBig' }),
        ).resolves.toBe('applied');
        const stored = await storedBy(id);
        expect(stored).toMatchObject({
          status: 'quarantined',
          completed_at: at,
          error_class: 'MessageTooBig',
        });
        expect(stored).not.toHaveProperty('lease_token');
        expect(stored).not.toHaveProperty('lease_expires_at');
      });

      it('markQuarantined with no class leaves the earlier class as it was', async () => {
        const { id } = await claimed({ error_class: 'http_500' });
        await h.port().markQuarantined(id, 'holder', { at: MS(7) });
        expect(await storedBy(id)).toMatchObject({
          status: 'quarantined',
          error_class: 'http_500',
        });
      });

      it('markRetryable: sets retryable, the new available_at and the class, and removes the token and expiry', async () => {
        const { id } = await claimed();
        const availableAt = MS(60_000);
        await expect(
          h.port().markRetryable(id, 'holder', {
            availableAt,
            errorClass: 'http_503',
          }),
        ).resolves.toBe('applied');
        const stored = await storedBy(id);
        expect(stored).toMatchObject({
          status: 'retryable',
          available_at: availableAt,
          error_class: 'http_503',
          attempts: 2,
        });
        expect(stored).not.toHaveProperty('lease_token');
        expect(stored).not.toHaveProperty('lease_expires_at');
        expect(stored).not.toHaveProperty('completed_at');
        // Not claimable before its available_at, claimable at it.
        await expect(
          h.port().claimNext(claimAt(MS(59_999))),
        ).resolves.toBeNull();
        await expect(
          h.port().claimNext(claimAt(MS(60_000))),
        ).resolves.not.toBeNull();
      });

      it('markRetryable with no class leaves the earlier class as it was', async () => {
        const { id } = await claimed({ error_class: 'rate_limited' });
        await h.port().markRetryable(id, 'holder', { availableAt: MS(9) });
        expect((await storedBy(id)).error_class).toBe('rate_limited');
      });

      it.each([
        [
          'markCompleted',
          (p: PushOutboxPort, id: Types.ObjectId) =>
            p.markCompleted(id, 'not-the-holder', { at: MS(5) }),
        ],
        [
          'markQuarantined',
          (p: PushOutboxPort, id: Types.ObjectId) =>
            p.markQuarantined(id, 'not-the-holder', {
              at: MS(5),
              errorClass: 'x',
            }),
        ],
        [
          'markRetryable',
          (p: PushOutboxPort, id: Types.ObjectId) =>
            p.markRetryable(id, 'not-the-holder', {
              availableAt: MS(9),
              errorClass: 'x',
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
        expect(taken?.attempts).toBe(3);

        await expect(
          h.port().markCompleted(id, 'holder', { at: MS(LEASE_MS + 2) }),
        ).resolves.toBe('lost');
        expect((await storedBy(id)).status).toBe('leased');
        expect((await storedBy(id)).lease_token).toBe('second');

        await expect(
          h.port().markCompleted(id, 'second', { at: MS(LEASE_MS + 3) }),
        ).resolves.toBe('applied');
        expect((await storedBy(id)).status).toBe('completed');
      });

      it('a lease that ran out but was not taken over can still be marked by its holder', async () => {
        const { id } = await claimed();
        await expect(
          h.port().markCompleted(id, 'holder', { at: MS(LEASE_MS * 10) }),
        ).resolves.toBe('applied');
      });

      it('answers lost for a row id that does not exist, and a second write with the same token', async () => {
        const { id } = await claimed();
        await expect(
          h.port().markCompleted(new Types.ObjectId(), 'holder', { at: MS(1) }),
        ).resolves.toBe('lost');
        await expect(
          h.port().markCompleted(id, 'holder', { at: MS(1) }),
        ).resolves.toBe('applied');
        await expect(
          h.port().markCompleted(id, 'holder', { at: MS(2) }),
        ).resolves.toBe('lost');
      });

      it('writes only the row it names', async () => {
        const [a, b] = await h.seed([
          row({ available_at: MS(-2) }),
          row({ available_at: MS(-1) }),
        ]);
        await h.port().claimNext(claimAt(NOW, 'one'));
        await h.port().claimNext(claimAt(NOW, 'two'));
        await h.port().markCompleted(a, 'one', { at: MS(1) });
        expect((await storedBy(b)).status).toBe('leased');
      });
    });

    describe('deleteCompletedUpTo', () => {
      it('deletes completed rows at or before the cutoff and answers how many', async () => {
        const cutoff = MS(-1_000);
        const [old, equal, later] = await h.seed([
          row({ status: 'completed', completed_at: MS(-2_000) }),
          row({ status: 'completed', completed_at: cutoff }),
          row({ status: 'completed', completed_at: MS(-999) }),
        ]);
        await expect(h.port().deleteCompletedUpTo(cutoff)).resolves.toBe(2);
        const left = (await h.stored()).map(idOf);
        expect(left).toEqual([String(later)]);
        expect(left).not.toContain(String(old));
        expect(left).not.toContain(String(equal));
      });

      it('never deletes a quarantined, retryable or leased row, or a completed row with no completed_at', async () => {
        const ids = await h.seed([
          row({ status: 'quarantined', completed_at: MS(-9_000) }),
          row({ status: 'retryable', completed_at: MS(-9_000) }),
          row({
            status: 'leased',
            lease_expires_at: MS(10),
            completed_at: MS(-9_000),
          }),
          row({ status: 'completed' }),
        ]);
        await expect(h.port().deleteCompletedUpTo(NOW)).resolves.toBe(0);
        expect((await h.stored()).map(idOf).sort()).toEqual(
          ids.map(String).sort(),
        );
      });

      it('answers 0 on an empty collection', async () => {
        await expect(h.port().deleteCompletedUpTo(NOW)).resolves.toBe(0);
      });
    });

    describe('ensureIndexes (#6400 Part 13)', () => {
      it('resolves, and again when the indexes already exist', async () => {
        await expect(h.port().ensureIndexes()).resolves.toBeUndefined();
        await expect(h.port().ensureIndexes()).resolves.toBeUndefined();
      });
    });

    describe('enqueueRetry (#6400 Part 13)', () => {
      const retry = (overrides: Record<string, unknown> = {}) => ({
        userId: new Types.ObjectId(),
        deviceId: new Types.ObjectId(),
        transport: 'expo',
        idempotencyKey: `withdrawal.paid:push:${randomUUID()}:device`,
        payload: { title: 'Paid', body: 'Your withdrawal was paid.' },
        locale: 'th',
        availableAt: MS(30_000),
        errorClass: 'rate_limited',
        ...overrides,
      });

      it('stores one retryable row with attempts 1, the due time, the copy and the failure bucket, and answers queued', async () => {
        const input = retry();
        await expect(h.port().enqueueRetry(input)).resolves.toBe('queued');
        const [stored, ...rest] = await h.stored();
        expect(rest).toEqual([]);
        expect(stored).toMatchObject({
          user_id: input.userId,
          device_id: input.deviceId,
          transport: 'expo',
          idempotency_key: input.idempotencyKey,
          payload: { title: 'Paid', body: 'Your withdrawal was paid.' },
          locale: 'th',
          status: 'retryable',
          attempts: 1,
          available_at: MS(30_000),
          error_class: 'rate_limited',
          ...(h.capabilities?.storesMongooseVersion === false
            ? {}
            : { __v: 0 }),
        });
        expect(stored.createdAt).toBeInstanceOf(Date);
        expect(stored.updatedAt).toBeInstanceOf(Date);
        for (const absent of [
          'lease_token',
          'lease_expires_at',
          'completed_at',
        ]) {
          expect(stored).not.toHaveProperty(absent);
        }
      });

      it('leaves error_class out when none (or an empty one) is given', async () => {
        await h.port().enqueueRetry(retry({ errorClass: undefined }));
        await h.port().enqueueRetry(retry({ errorClass: '' }));
        const rows = await h.stored();
        expect(rows).toHaveLength(2);
        for (const stored of rows) {
          expect(stored).not.toHaveProperty('error_class');
          expect(stored.status).toBe('retryable');
        }
      });

      it('answers duplicate for a key that has a row, and leaves that row exactly as it was', async () => {
        const first = retry();
        await expect(h.port().enqueueRetry(first)).resolves.toBe('queued');
        const before = await h.stored();
        await expect(
          h.port().enqueueRetry(
            retry({
              idempotencyKey: first.idempotencyKey,
              payload: { title: 'Another', body: 'Other copy.' },
              availableAt: MS(99_000),
              errorClass: 'http_503',
            }),
          ),
        ).resolves.toBe('duplicate');
        expect(await h.stored()).toEqual(before);
      });

      it('a duplicate is answered even after the first row was claimed, completed or quarantined', async () => {
        const first = retry({ availableAt: MS(-1) });
        await h.port().enqueueRetry(first);
        const claimed = await h.port().claimNext(claimAt(NOW, 'held'));
        await h.port().markCompleted(claimed!._id, 'held', { at: MS(5) });
        await expect(h.port().enqueueRetry(first)).resolves.toBe('duplicate');
        expect(await h.stored()).toHaveLength(1);
      });

      it('two different keys for one device are two rows', async () => {
        const deviceId = new Types.ObjectId();
        await expect(h.port().enqueueRetry(retry({ deviceId }))).resolves.toBe(
          'queued',
        );
        await expect(h.port().enqueueRetry(retry({ deviceId }))).resolves.toBe(
          'queued',
        );
        expect(await h.stored()).toHaveLength(2);
      });

      it('two enqueues of one key at the same moment end with one row, one answering queued and one duplicate', async () => {
        for (let round = 0; round < 10; round += 1) {
          await h.reset();
          const input = retry();
          const answers = await Promise.all([
            h.port().enqueueRetry(input),
            h.port().enqueueRetry(input),
          ]);
          expect([...answers].sort()).toEqual(['duplicate', 'queued']);
          expect(await h.stored()).toHaveLength(1);
        }
      });

      it('a row enqueued this way is claimable by claimNext exactly when due, not before', async () => {
        const input = retry({ availableAt: MS(30_000) });
        await h.port().enqueueRetry(input);
        await expect(
          h.port().claimNext(claimAt(MS(29_999))),
        ).resolves.toBeNull();
        const claimed = await h.port().claimNext(claimAt(MS(30_000), 'tok'));
        expect(claimed).toMatchObject({
          idempotency_key: input.idempotencyKey,
          status: 'leased',
          lease_token: 'tok',
          attempts: 2,
        });
        expectPlainRow(claimed);
      });
    });

    describe('completeForDevices (#6400 Part 13)', () => {
      const PRUNED_AT = MS(7_000);

      it('ends the retryable and leased rows of the named devices, and only those', async () => {
        const gone = new Types.ObjectId();
        const goneToo = new Types.ObjectId();
        const kept = new Types.ObjectId();
        const [retryable, leased, other, completed, quarantined, keptRow] =
          await h.seed([
            row({ device_id: gone, status: 'retryable' }),
            row({
              device_id: goneToo,
              status: 'leased',
              lease_token: 'held',
              lease_expires_at: MS(10_000),
            }),
            row({ device_id: goneToo, status: 'retryable', attempts: 3 }),
            row({
              device_id: gone,
              status: 'completed',
              completed_at: MS(-5),
              error_class: 'earlier',
            }),
            row({
              device_id: gone,
              status: 'quarantined',
              completed_at: MS(-6),
              error_class: 'quarantine',
            }),
            row({ device_id: kept, status: 'retryable' }),
          ]);
        const before = await h.stored();

        await expect(
          h.port().completeForDevices([gone, goneToo], PRUNED_AT),
        ).resolves.toBe(3);

        for (const id of [retryable, leased, other]) {
          const after = await storedBy(id);
          expect(after).toMatchObject({
            status: 'completed',
            completed_at: PRUNED_AT,
            error_class: 'device_pruned',
          });
          expect(after).not.toHaveProperty('lease_token');
          expect(after).not.toHaveProperty('lease_expires_at');
        }
        expect((await storedBy(other)).attempts).toBe(3);
        for (const id of [completed, quarantined, keptRow]) {
          const was = before.find((r) => idOf(r) === String(id));
          const now = await storedBy(id);
          expect(now.status).toBe(was!.status);
          expect(now.completed_at).toEqual(was!.completed_at);
          expect(now.error_class).toEqual(was!.error_class);
        }
        await expect(
          h.port().completeForDevices([gone, goneToo], PRUNED_AT),
        ).resolves.toBe(0);
      });

      it('an empty list, or a missing one, changes nothing', async () => {
        await h.seed([
          row({ status: 'retryable' }),
          row({
            status: 'leased',
            lease_token: 'held',
            lease_expires_at: MS(10_000),
          }),
        ]);
        const before = await h.stored();
        await expect(h.port().completeForDevices([], NOW)).resolves.toBe(0);
        for (const missing of [undefined, null, [undefined], [null]]) {
          const outcome = await h
            .port()
            .completeForDevices(missing as never, NOW)
            .then(
              (count) => count,
              () => 'refused' as const,
            );
          expect(['refused', 0]).toContain(outcome);
        }
        expect(await h.stored()).toEqual(before);
      });
    });

    describe('a store failure', () => {
      it('throws from every method and never answers null, lost or 0', async () => {
        const broken = h.brokenPort();
        const id = new Types.ObjectId();
        await expect(broken.claimNext(claimAt(NOW))).rejects.toThrow();
        await expect(
          broken.markCompleted(id, 't', { at: NOW }),
        ).rejects.toThrow();
        await expect(
          broken.markQuarantined(id, 't', { at: NOW, errorClass: 'e' }),
        ).rejects.toThrow();
        await expect(
          broken.markRetryable(id, 't', { availableAt: NOW, errorClass: 'e' }),
        ).rejects.toThrow();
        await expect(broken.deleteCompletedUpTo(NOW)).rejects.toThrow();
        await expect(broken.ensureIndexes()).rejects.toThrow();
        await expect(
          broken.enqueueRetry({
            userId: id,
            deviceId: id,
            transport: 'expo',
            idempotencyKey: 'k',
            payload: { title: 't' },
            locale: 'en',
            availableAt: NOW,
          }),
        ).rejects.toThrow();
        await expect(broken.completeForDevices([id], NOW)).rejects.toThrow();
      });
    });
  });
}
