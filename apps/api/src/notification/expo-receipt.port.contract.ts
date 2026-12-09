import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { ExpoReceiptPort, ExpoReceiptRow } from './expo-receipt.port';

/**
 * The contract every `ExpoReceiptPort` adapter keeps (#6400 Part 12). The
 * MongoDB adapter runs it now; a Postgres adapter runs the same suite. It pins
 * what the Expo receipt reconciler did before the move: which rows one claim
 * may take (a `pending` row is one of them), in which order, the single-row
 * guarantee under concurrent consumers, what each write after a claim does,
 * including the answer to a consumer that no longer holds the row, and the
 * unordered bulk upsert that stores a send's tickets. Every id here is
 * synthetic; no row holds a push token (the collection never does).
 */
export type ExpoReceiptSeed = {
  receipt_id?: string;
  device_id?: Types.ObjectId;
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

export interface ExpoReceiptContractCapabilities {
  /** PG `0047` declares `available_at timestamptz NOT NULL`. */
  supportsNullAvailableAt?: boolean;
  /** PG `0047` enforces `expo_push_receipts_status_check` enum constraint. */
  supportsUnknownStatus?: boolean;
}

export interface ExpoReceiptContractHarness {
  port(): ExpoReceiptPort;
  reset(): Promise<void>;
  /** Stores the rows as given (the raw collection: every field is the test's). */
  seed(rows: ExpoReceiptSeed[]): Promise<Types.ObjectId[]>;
  /** Every row as stored, read outside the port. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** A receipt id the store refuses to write (for the "a refused ticket" case). */
  refusedReceiptId: string;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): ExpoReceiptPort;
  capabilities?: ExpoReceiptContractCapabilities;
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
function row(overrides: Partial<ExpoReceiptSeed> = {}): ExpoReceiptSeed {
  counter += 1;
  return {
    receipt_id: `contract-receipt-${counter}-${randomUUID()}`,
    status: 'retryable',
    attempts: 1,
    available_at: MS(-60_000),
    createdAt: T(counter % 50),
    ...overrides,
  };
}

const idOf = (r: unknown) => String((r as { _id: Types.ObjectId })._id);

export function describeExpoReceiptPortContract(
  name: string,
  harness: () => ExpoReceiptContractHarness,
): void {
  describe(`ExpoReceiptPort contract: ${name}`, () => {
    let h: ExpoReceiptContractHarness;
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
        ['pending, not yet due', { status: 'pending', available_at: MS(1) }],
        [
          'retryable, not yet due',
          { status: 'retryable', available_at: MS(1) },
        ],
        [
          'pending with no available_at',
          { status: 'pending', available_at: null },
        ],
        [
          'pending with an expired lease field and a future available_at',
          { status: 'pending', available_at: MS(1), lease_expires_at: MS(-1) },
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
        if (
          fields.status === 'weird' &&
          h.capabilities?.supportsUnknownStatus === false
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
        const deviceId = new Types.ObjectId();
        const [id] = await h.seed([
          row({
            receipt_id: 'receipt-claimed-1',
            device_id: deviceId,
            attempts: 2,
            status: 'retryable',
            error_class: 'receipt_unavailable',
          }),
        ]);
        const claim = claimAt(NOW, 'token-1');
        const claimed = await h.port().claimNext(claim);

        expect(claimed).toMatchObject({
          receipt_id: 'receipt-claimed-1',
          device_id: deviceId,
          status: 'leased',
          lease_token: 'token-1',
          lease_expires_at: claim.leaseExpiresAt,
          attempts: 3,
          // The claim does not clear the last failure.
          error_class: 'receipt_unavailable',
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

      it('a pending row is claimed like a retryable one: leased, its attempts 0 become 1', async () => {
        const [id] = await h.seed([
          row({ status: 'pending', attempts: 0, available_at: MS(-1) }),
        ]);
        const claimed = await h.port().claimNext(claimAt(NOW, 'p'));
        expect(claimed).toMatchObject({ status: 'leased', attempts: 1 });
        expect(await storedBy(id)).toMatchObject({
          status: 'leased',
          lease_token: 'p',
          attempts: 1,
        });
      });

      it('answers a plain row', async () => {
        await h.seed([row()]);
        expectPlainRow(await h.port().claimNext(claimAt(NOW)));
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
                row({
                  // Both statuses a claim takes by due date, mixed.
                  status: i % 2 === 0 ? 'pending' : 'retryable',
                  available_at: MS(-1 - i),
                  attempts: 1,
                }),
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
      async function claimed(overrides: Partial<ExpoReceiptSeed> = {}) {
        const [id] = await h.seed([row(overrides)]);
        const claim = claimAt(NOW, 'holder');
        const got = (await h.port().claimNext(claim)) as ExpoReceiptRow;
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

      it('markRetryable always writes the class it is given, an empty one as an empty string', async () => {
        const { id } = await claimed({ error_class: 'receipt_unavailable' });
        await h
          .port()
          .markRetryable(id, 'holder', { availableAt: MS(9), errorClass: '' });
        expect((await storedBy(id)).error_class).toBe('');
      });

      it('releaseUnspent: hands the row back as retryable, gives the attempt back, keeps available_at and the class, removes the token and expiry', async () => {
        const { id } = await claimed({
          attempts: 4,
          available_at: MS(-777),
          error_class: 'receipt_retryable',
        });
        expect(await storedBy(id)).toMatchObject({ attempts: 5 });
        await expect(h.port().releaseUnspent(id, 'holder')).resolves.toBe(
          'applied',
        );
        const stored = await storedBy(id);
        expect(stored).toMatchObject({
          status: 'retryable',
          attempts: 4,
          available_at: MS(-777),
          error_class: 'receipt_retryable',
        });
        expect(stored).not.toHaveProperty('lease_token');
        expect(stored).not.toHaveProperty('lease_expires_at');
        expect(stored).not.toHaveProperty('completed_at');
        // It is claimable again at once, and takes the attempt back up.
        await expect(
          h.port().claimNext(claimAt(NOW, 'again')),
        ).resolves.toMatchObject({ attempts: 5, lease_token: 'again' });
      });

      it('releaseUnspent with a token the row does not hold, or for an unknown id, changes nothing and answers lost', async () => {
        const { id } = await claimed();
        const before = await storedBy(id);
        await expect(
          h.port().releaseUnspent(id, 'not-the-holder'),
        ).resolves.toBe('lost');
        await expect(
          h.port().releaseUnspent(new Types.ObjectId(), 'holder'),
        ).resolves.toBe('lost');
        expect(await storedBy(id)).toEqual(before);
        await expect(h.port().releaseUnspent(id, 'holder')).resolves.toBe(
          'applied',
        );
        await expect(h.port().releaseUnspent(id, 'holder')).resolves.toBe(
          'lost',
        );
        expect((await storedBy(id)).attempts).toBe(1);
      });

      it.each([
        [
          'markCompleted',
          (p: ExpoReceiptPort, id: Types.ObjectId) =>
            p.markCompleted(id, 'not-the-holder', { at: MS(5) }),
        ],
        [
          'markQuarantined',
          (p: ExpoReceiptPort, id: Types.ObjectId) =>
            p.markQuarantined(id, 'not-the-holder', {
              at: MS(5),
              errorClass: 'x',
            }),
        ],
        [
          'markRetryable',
          (p: ExpoReceiptPort, id: Types.ObjectId) =>
            p.markRetryable(id, 'not-the-holder', {
              availableAt: MS(9),
              errorClass: 'x',
            }),
        ],
        [
          'releaseUnspent',
          (p: ExpoReceiptPort, id: Types.ObjectId) =>
            p.releaseUnspent(id, 'not-the-holder'),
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

    describe('ensureIndexes', () => {
      it('resolves, and again when the indexes already exist', async () => {
        await expect(h.port().ensureIndexes()).resolves.toBeUndefined();
        await expect(h.port().ensureIndexes()).resolves.toBeUndefined();
      });
    });

    describe('recordTickets', () => {
      const AVAILABLE = MS(15 * 60_000);

      it('stores each ticket as a pending row with 0 attempts and the shared available_at, and nothing else', async () => {
        const d1 = new Types.ObjectId();
        const d2 = new Types.ObjectId();
        await h.port().recordTickets(
          [
            { receiptId: 'ticket-1', deviceId: d1 },
            { receiptId: 'ticket-2', deviceId: d2 },
          ],
          AVAILABLE,
        );
        const rows = await h.stored();
        expect(rows).toHaveLength(2);
        const one = rows.find((r) => r.receipt_id === 'ticket-1');
        expect(one).toMatchObject({
          receipt_id: 'ticket-1',
          device_id: d1,
          status: 'pending',
          attempts: 0,
          available_at: AVAILABLE,
        });
        expect(rows.find((r) => r.receipt_id === 'ticket-2')).toMatchObject({
          device_id: d2,
          status: 'pending',
          attempts: 0,
          available_at: AVAILABLE,
        });
        for (const stored of rows) {
          expect(stored).not.toHaveProperty('lease_token');
          expect(stored).not.toHaveProperty('lease_expires_at');
          expect(stored).not.toHaveProperty('completed_at');
          expect(stored).not.toHaveProperty('error_class');
        }
      });

      it('a stored ticket is claimable at its available_at and not a millisecond before', async () => {
        await h
          .port()
          .recordTickets(
            [{ receiptId: 'ticket-due', deviceId: new Types.ObjectId() }],
            AVAILABLE,
          );
        await expect(
          h.port().claimNext(claimAt(new Date(AVAILABLE.getTime() - 1))),
        ).resolves.toBeNull();
        await expect(
          h.port().claimNext(claimAt(AVAILABLE)),
        ).resolves.toMatchObject({
          receipt_id: 'ticket-due',
          status: 'leased',
          attempts: 1,
        });
      });

      it('a receipt id already stored changes nothing: the row keeps its status, attempts, device and dates', async () => {
        const device = new Types.ObjectId();
        const [id] = await h.seed([
          row({
            receipt_id: 'ticket-known',
            device_id: device,
            status: 'completed',
            attempts: 3,
            available_at: MS(-5),
            completed_at: MS(-4),
            error_class: 'DeviceNotRegistered',
          }),
        ]);
        // `updatedAt` is left out: the store's timestamps may touch it (the
        // MongoDB adapter's bulk upsert bumps it on a row it matches).
        const { updatedAt: _was, ...before } = await storedBy(id);
        await h
          .port()
          .recordTickets(
            [{ receiptId: 'ticket-known', deviceId: new Types.ObjectId() }],
            AVAILABLE,
          );
        expect(await h.stored()).toHaveLength(1);
        const { updatedAt: _now, ...after } = await storedBy(id);
        expect(after).toEqual(before);
      });

      it('one receipt id twice in one call stores one row', async () => {
        await h.port().recordTickets(
          [
            { receiptId: 'ticket-twice', deviceId: new Types.ObjectId() },
            { receiptId: 'ticket-twice', deviceId: new Types.ObjectId() },
          ],
          AVAILABLE,
        );
        expect(await h.stored()).toHaveLength(1);
      });

      it('is unordered: a refused ticket in the middle rejects the call, and the tickets around it are still stored', async () => {
        const before = new Types.ObjectId();
        const after = new Types.ObjectId();
        await expect(
          h.port().recordTickets(
            [
              { receiptId: 'ticket-first', deviceId: before },
              {
                receiptId: h.refusedReceiptId,
                deviceId: new Types.ObjectId(),
              },
              { receiptId: 'ticket-last', deviceId: after },
            ],
            AVAILABLE,
          ),
        ).rejects.toThrow();
        const ids = (await h.stored()).map((r) => r.receipt_id).sort();
        expect(ids).toEqual(['ticket-first', 'ticket-last']);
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
        await expect(broken.releaseUnspent(id, 't')).rejects.toThrow();
        await expect(broken.deleteCompletedUpTo(NOW)).rejects.toThrow();
        await expect(broken.ensureIndexes()).rejects.toThrow();
        await expect(
          broken.recordTickets([{ receiptId: 'r', deviceId: id }], NOW),
        ).rejects.toThrow();
      });
    });
  });
}
