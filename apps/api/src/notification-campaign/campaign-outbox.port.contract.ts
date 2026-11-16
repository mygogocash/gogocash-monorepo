import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  CampaignOutboxPort,
  CampaignOutboxRow,
} from './campaign-outbox.port';

/**
 * The contract every `CampaignOutboxPort` adapter keeps (#6400 Part 15). The
 * MongoDB adapter runs it now; a Postgres adapter runs the same suite. It pins
 * what the campaign outbox consumer did before the move: which rows one claim
 * may take, in which order, the single-row guarantee under concurrent
 * consumers, and what each write after a claim does, including the answer to a
 * consumer that no longer holds the row. Every token here is synthetic.
 */
export type CampaignOutboxSeed = {
  campaign_id?: Types.ObjectId;
  send_token?: string;
  batch_number?: number;
  cursor_after?: string;
  idempotency_key?: string;
  status: string;
  attempts?: number;
  /** Left out (null): a stored row with no `available_at`. */
  available_at?: Date | null;
  lease_token?: string;
  lease_expires_at?: Date;
  completed_at?: Date;
  /** Left out: a stored row with no `dispatched`. */
  dispatched?: number;
  error_class?: string;
  createdAt?: Date;
};

export interface CampaignOutboxContractHarness {
  port(): CampaignOutboxPort;
  reset(): Promise<void>;
  /** Stores the rows as given (the raw collection: every field is the test's). */
  seed(rows: CampaignOutboxSeed[]): Promise<Types.ObjectId[]>;
  /** Every row as stored, read outside the port. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): CampaignOutboxPort;
}

const NOW = new Date(Date.UTC(2026, 10, 16, 12, 0, 0));
const MS = (n: number) => new Date(NOW.getTime() + n);
const LEASE_MS = 120_000;
const claimAt = (now: Date, leaseToken: string = randomUUID()) => ({
  leaseToken,
  now,
  leaseExpiresAt: new Date(now.getTime() + LEASE_MS),
});
const T = (minute: number) => new Date(Date.UTC(2026, 10, 1, 0, minute, 0));

let counter = 0;
function row(overrides: Partial<CampaignOutboxSeed> = {}): CampaignOutboxSeed {
  counter += 1;
  return {
    send_token: 'send-1',
    batch_number: 1,
    status: 'retryable',
    attempts: 0,
    available_at: MS(-60_000),
    dispatched: 0,
    createdAt: T(counter % 50),
    ...overrides,
  };
}

const idOf = (r: unknown) => String((r as { _id: Types.ObjectId })._id);

export function describeCampaignOutboxPortContract(
  name: string,
  harness: () => CampaignOutboxContractHarness,
): void {
  describe(`CampaignOutboxPort contract: ${name}`, () => {
    let h: CampaignOutboxContractHarness;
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
          'pending and due (not a status of this collection)',
          { status: 'pending', available_at: MS(-1) },
        ],
        [
          'leased and its lease still runs',
          { status: 'leased', lease_token: 'old', lease_expires_at: MS(1) },
        ],
        [
          'leased with no expiry (not claimable: the lease comparison needs an expiry)',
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
          'quarantined with an expired lease field',
          { status: 'quarantined', lease_expires_at: MS(-1) },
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

      it('a now in the past does not take a row that is due or whose lease ends later than that now, though both are long past by the store clock', async () => {
        const past = new Date('2020-01-01T00:00:00.000Z');
        const later = new Date('2020-01-01T00:00:01.000Z');
        await h.seed([
          row({ status: 'retryable', available_at: later }),
          row({
            status: 'leased',
            lease_token: 'old',
            lease_expires_at: later,
            available_at: new Date('2019-01-01T00:00:00.000Z'),
          }),
        ]);
        await expect(h.port().claimNext(claimAt(past))).resolves.toBeNull();
        await expect(
          h.port().claimNext(claimAt(later)),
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
      it('sets the status, token and expiry, adds exactly 1 to attempts and leaves every other field alone', async () => {
        const campaignId = new Types.ObjectId();
        const [id] = await h.seed([
          row({
            campaign_id: campaignId,
            send_token: 'send-9',
            batch_number: 4,
            cursor_after: 'abc123',
            idempotency_key: 'campaign:send-9:abc123',
            status: 'retryable',
            attempts: 2,
            available_at: MS(-10),
            dispatched: 7,
            error_class: 'earlier',
          }),
        ]);
        const before = await storedBy(id);
        const claim = claimAt(NOW, 'token-1');
        const claimed = await h.port().claimNext(claim);
        const after = await storedBy(id);

        expect(claimed).toMatchObject({
          campaign_id: campaignId,
          send_token: 'send-9',
          batch_number: 4,
          cursor_after: 'abc123',
          status: 'leased',
          lease_token: 'token-1',
          lease_expires_at: claim.leaseExpiresAt,
          attempts: 3,
          available_at: MS(-10),
          dispatched: 7,
          error_class: 'earlier',
        });
        expect(after).toMatchObject({
          status: 'leased',
          lease_token: 'token-1',
          lease_expires_at: claim.leaseExpiresAt,
          attempts: 3,
        });
        // Nothing else changed. `updatedAt` is the driver's timestamp bump.
        expect(after.updatedAt).toBeInstanceOf(Date);
        const changed = [
          'status',
          'lease_token',
          'lease_expires_at',
          'attempts',
          'updatedAt',
        ];
        const keep = (r: Record<string, unknown>) =>
          Object.fromEntries(
            Object.entries(r).filter(([key]) => !changed.includes(key)),
          );
        expect(keep(after)).toEqual(keep(before));
      });

      it('answers the row as it is stored, plain, with ids and dates as the store keeps them', async () => {
        const [id] = await h.seed([
          row({
            campaign_id: new Types.ObjectId(),
            cursor_after: 'cafe01',
            idempotency_key: 'k:1',
            attempts: 1,
            dispatched: 5,
            error_class: 'earlier',
          }),
        ]);
        const claimed = await h.port().claimNext(claimAt(NOW, 'tok'));
        expectPlainRow(claimed);
        expect(claimed).toEqual(await storedBy(id));
        expect(claimed?._id).toBeInstanceOf(Types.ObjectId);
        expect(claimed?.campaign_id).toBeInstanceOf(Types.ObjectId);
        expect(claimed?.available_at).toBeInstanceOf(Date);
        expect(claimed?.lease_expires_at).toBeInstanceOf(Date);
        expect(typeof claimed?.send_token).toBe('string');
        expect(typeof claimed?.batch_number).toBe('number');
        expect(typeof claimed?.attempts).toBe('number');
      });

      it('a first batch has no cursor_after in the answer, and a row stored without dispatched answers 0', async () => {
        await h.seed([row({ dispatched: undefined })]);
        const claimed = await h.port().claimNext(claimAt(NOW));
        expect(claimed).not.toHaveProperty('cursor_after');
        expect(claimed?.dispatched).toBe(0);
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

      it('on equal available_at takes one of the tied rows and never a younger one (no order is promised among the tied)', async () => {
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
      /**
       * Each consumer claims until it gets nothing and answers what it got. All
       * consumers wait on one gate and are released in the same tick, so their
       * claims overlap on the server.
       */
      async function drain(
        consumers: number,
      ): Promise<Array<{ token: string; ids: string[] }>> {
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        const running = Array.from({ length: consumers }, async () => {
          await gate;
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
        });
        release();
        return Promise.all(running);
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
                row({ available_at: MS(-1 - i), attempts: 0 }),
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

      it('ten consumers at once over 20 rows whose lease ran out: each row is reclaimed exactly once', async () => {
        for (let round = 0; round < rounds; round += 1) {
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
          const results = await drain(10);
          const all = results.flatMap((r) => r.ids);
          expect(all).toHaveLength(20);
          expect(new Set(all)).toEqual(new Set(ids.map(String)));
          const holder = new Map<string, string>();
          for (const r of results)
            for (const id of r.ids) holder.set(id, r.token);
          for (const stored of await h.stored()) {
            expect(stored.attempts).toBe(2);
            expect(stored.lease_token).toBe(holder.get(idOf(stored)));
          }
        }
      });
    });

    describe('the writes after a claim', () => {
      async function claimed(overrides: Partial<CampaignOutboxSeed> = {}) {
        const [id] = await h.seed([row(overrides)]);
        const claim = claimAt(NOW, 'holder');
        const got = (await h.port().claimNext(claim)) as CampaignOutboxRow;
        return { id, claim, got };
      }

      /** Every field of the row, but the ones a write is allowed to change. */
      const without = (r: Record<string, unknown>, ...keys: string[]) => {
        const copy = { ...r };
        for (const key of [...keys, 'updatedAt']) delete copy[key];
        return copy;
      };

      it('complete: sets completed, completed_at and dispatched, and removes the token and expiry', async () => {
        const { id } = await claimed({ error_class: 'earlier' });
        const before = await storedBy(id);
        const at = MS(5);
        await expect(
          h.port().complete(id, 'holder', { at, dispatched: 37 }),
        ).resolves.toBe('applied');
        const stored = await storedBy(id);
        expect(stored).toMatchObject({
          status: 'completed',
          completed_at: at,
          dispatched: 37,
          attempts: 1,
          error_class: 'earlier',
        });
        expect(stored).not.toHaveProperty('lease_token');
        expect(stored).not.toHaveProperty('lease_expires_at');
        expect(without(stored, 'status', 'completed_at', 'dispatched')).toEqual(
          without(
            before,
            'status',
            'lease_token',
            'lease_expires_at',
            'completed_at',
            'dispatched',
          ),
        );
      });

      it('complete: stores a dispatched count of 0', async () => {
        const { id } = await claimed({ dispatched: 9 });
        await h.port().complete(id, 'holder', { at: MS(5), dispatched: 0 });
        expect((await storedBy(id)).dispatched).toBe(0);
      });

      it('parkUntil: sets retryable and the new available_at, lowers attempts by exactly 1 and removes the token and expiry', async () => {
        const { id } = await claimed({ attempts: 1 });
        const before = await storedBy(id);
        expect(before.attempts).toBe(2);
        const availableAt = MS(60_000);
        await expect(
          h.port().parkUntil(id, 'holder', availableAt),
        ).resolves.toBe('applied');
        const stored = await storedBy(id);
        expect(stored).toMatchObject({
          status: 'retryable',
          available_at: availableAt,
          attempts: 1,
        });
        expect(stored).not.toHaveProperty('lease_token');
        expect(stored).not.toHaveProperty('lease_expires_at');
        expect(stored).not.toHaveProperty('completed_at');
        expect(without(stored, 'status', 'available_at', 'attempts')).toEqual(
          without(
            before,
            'status',
            'available_at',
            'attempts',
            'lease_token',
            'lease_expires_at',
          ),
        );
        // Not claimable before its available_at, claimable at it, and the
        // claim that follows takes the attempt count back to where it was.
        await expect(
          h.port().claimNext(claimAt(MS(59_999))),
        ).resolves.toBeNull();
        await expect(
          h.port().claimNext(claimAt(MS(60_000))),
        ).resolves.toMatchObject({ attempts: 2 });
      });

      it.each([
        ['completed', 'campaign_cancelled'],
        ['completed', 'drained'],
        ['quarantined', 'attempts_exhausted'],
        ['quarantined', 'no_copy'],
      ] as const)(
        'settle %s with the class %s: sets the status, completed_at and the class, and removes the token and expiry',
        async (status, errorClass) => {
          const { id } = await claimed();
          const before = await storedBy(id);
          const at = MS(7);
          await expect(
            h.port().settle(id, 'holder', status, { at, errorClass }),
          ).resolves.toBe('applied');
          const stored = await storedBy(id);
          expect(stored).toMatchObject({
            status,
            completed_at: at,
            error_class: errorClass,
            attempts: 1,
          });
          expect(stored).not.toHaveProperty('lease_token');
          expect(stored).not.toHaveProperty('lease_expires_at');
          expect(
            without(stored, 'status', 'completed_at', 'error_class'),
          ).toEqual(
            without(
              before,
              'status',
              'lease_token',
              'lease_expires_at',
              'completed_at',
              'error_class',
            ),
          );
        },
      );

      it.each(['completed', 'quarantined'] as const)(
        'settle %s with no class sets none, and an earlier class stays as it was',
        async (status) => {
          const first = await claimed();
          await h.port().settle(first.id, 'holder', status, { at: MS(7) });
          expect(await storedBy(first.id)).not.toHaveProperty('error_class');

          await h.reset();
          const second = await claimed({ error_class: 'earlier' });
          await h.port().settle(second.id, 'holder', status, { at: MS(7) });
          expect((await storedBy(second.id)).error_class).toBe('earlier');

          await h.reset();
          const third = await claimed({ error_class: 'earlier' });
          await h
            .port()
            .settle(third.id, 'holder', status, { at: MS(7), errorClass: '' });
          expect((await storedBy(third.id)).error_class).toBe('earlier');
        },
      );

      const lostCases: Array<
        [
          string,
          (
            p: CampaignOutboxPort,
            id: Types.ObjectId,
            token: string,
          ) => Promise<string>,
        ]
      > = [
        [
          'complete',
          (p, id, token) => p.complete(id, token, { at: MS(5), dispatched: 3 }),
        ],
        ['parkUntil', (p, id, token) => p.parkUntil(id, token, MS(9))],
        [
          'settle completed',
          (p, id, token) =>
            p.settle(id, token, 'completed', { at: MS(5), errorClass: 'x' }),
        ],
        [
          'settle quarantined',
          (p, id, token) =>
            p.settle(id, token, 'quarantined', { at: MS(5), errorClass: 'x' }),
        ],
      ];

      it.each(lostCases)(
        '%s with a token the row does not hold changes nothing and answers lost',
        async (_name, write) => {
          const { id } = await claimed();
          const before = await h.stored();
          await expect(write(h.port(), id, 'not-the-holder')).resolves.toBe(
            'lost',
          );
          expect(await h.stored()).toEqual(before);
        },
      );

      it.each(lostCases)(
        '%s with the token of an earlier claim, after the row was reclaimed, changes nothing and answers lost',
        async (_name, write) => {
          const { id } = await claimed();
          // The first lease ends, and a second consumer takes the row.
          const taken = await h
            .port()
            .claimNext(claimAt(MS(LEASE_MS + 1), 'second'));
          expect(String(taken?._id)).toBe(String(id));
          expect(taken?.attempts).toBe(2);
          const before = await h.stored();

          await expect(write(h.port(), id, 'holder')).resolves.toBe('lost');
          expect(await h.stored()).toEqual(before);
          expect((await storedBy(id)).lease_token).toBe('second');
        },
      );

      it.each(lostCases)(
        '%s for an id that does not exist changes nothing and answers lost',
        async (_name, write) => {
          await claimed();
          const before = await h.stored();
          await expect(
            write(h.port(), new Types.ObjectId(), 'holder'),
          ).resolves.toBe('lost');
          expect(await h.stored()).toEqual(before);
        },
      );

      it.each(lostCases)(
        '%s for a missing id (undefined or null) changes nothing, not even the row that holds the token, and answers lost',
        async (_name, write) => {
          await claimed();
          const before = await h.stored();
          for (const missing of [undefined, null]) {
            await expect(
              write(h.port(), missing as never, 'holder'),
            ).resolves.toBe('lost');
          }
          expect(await h.stored()).toEqual(before);
        },
      );

      it('a consumer whose lease ran out and was taken over cannot write; the new holder can', async () => {
        const { id } = await claimed();
        const taken = await h
          .port()
          .claimNext(claimAt(MS(LEASE_MS + 1), 'second'));
        expect(String(taken?._id)).toBe(String(id));

        await expect(
          h
            .port()
            .complete(id, 'holder', { at: MS(LEASE_MS + 2), dispatched: 1 }),
        ).resolves.toBe('lost');
        expect((await storedBy(id)).status).toBe('leased');
        expect((await storedBy(id)).lease_token).toBe('second');

        await expect(
          h
            .port()
            .complete(id, 'second', { at: MS(LEASE_MS + 3), dispatched: 1 }),
        ).resolves.toBe('applied');
        expect((await storedBy(id)).status).toBe('completed');
      });

      it('a lease that ran out but was not taken over can still be written by its holder', async () => {
        const { id } = await claimed();
        await expect(
          h
            .port()
            .complete(id, 'holder', { at: MS(LEASE_MS * 10), dispatched: 1 }),
        ).resolves.toBe('applied');
      });

      it('a second write with the same token after the first applied answers lost', async () => {
        const { id } = await claimed();
        await expect(
          h.port().complete(id, 'holder', { at: MS(1), dispatched: 2 }),
        ).resolves.toBe('applied');
        await expect(
          h.port().complete(id, 'holder', { at: MS(2), dispatched: 9 }),
        ).resolves.toBe('lost');
        expect(await storedBy(id)).toMatchObject({
          completed_at: MS(1),
          dispatched: 2,
        });
      });

      it('writes only the row it names', async () => {
        const [a, b] = await h.seed([
          row({ available_at: MS(-2) }),
          row({ available_at: MS(-1) }),
        ]);
        await h.port().claimNext(claimAt(NOW, 'one'));
        await h.port().claimNext(claimAt(NOW, 'two'));
        await h.port().complete(a, 'one', { at: MS(1), dispatched: 1 });
        expect((await storedBy(b)).status).toBe('leased');
      });
    });

    describe('pruneCompleted', () => {
      it('deletes completed rows at or before the cutoff and answers how many', async () => {
        const cutoff = MS(-1_000);
        const [old, equal, later] = await h.seed([
          row({ status: 'completed', completed_at: MS(-2_000) }),
          row({ status: 'completed', completed_at: cutoff }),
          row({ status: 'completed', completed_at: MS(-999) }),
        ]);
        await expect(h.port().pruneCompleted(cutoff)).resolves.toBe(2);
        const left = (await h.stored()).map(idOf);
        expect(left).toEqual([String(later)]);
        expect(left).not.toContain(String(old));
        expect(left).not.toContain(String(equal));
      });

      it('never deletes a quarantined row, of any age, nor a retryable, leased or other row, nor a completed row with no completed_at', async () => {
        const ids = await h.seed([
          row({ status: 'quarantined', completed_at: MS(-9_000_000_000) }),
          row({ status: 'quarantined', completed_at: MS(-1) }),
          row({ status: 'retryable', completed_at: MS(-9_000) }),
          row({
            status: 'leased',
            lease_expires_at: MS(10),
            completed_at: MS(-9_000),
          }),
          row({ status: 'weird', completed_at: MS(-9_000) }),
          row({ status: 'completed' }),
        ]);
        await expect(h.port().pruneCompleted(NOW)).resolves.toBe(0);
        expect((await h.stored()).map(idOf).sort()).toEqual(
          ids.map(String).sort(),
        );
      });

      it('deletes the completed rows beside rows it keeps, and answers only what it deleted', async () => {
        const [, kept] = await h.seed([
          row({ status: 'completed', completed_at: MS(-5_000) }),
          row({ status: 'quarantined', completed_at: MS(-5_000) }),
        ]);
        await expect(h.port().pruneCompleted(NOW)).resolves.toBe(1);
        expect((await h.stored()).map(idOf)).toEqual([String(kept)]);
      });

      it('answers 0 on an empty collection, and 0 when nothing matches', async () => {
        await expect(h.port().pruneCompleted(NOW)).resolves.toBe(0);
        await h.seed([row({ status: 'completed', completed_at: MS(1) })]);
        await expect(h.port().pruneCompleted(NOW)).resolves.toBe(0);
        expect(await h.stored()).toHaveLength(1);
      });
    });

    describe('a store failure', () => {
      it('throws from every method and never answers null, lost or 0', async () => {
        const broken = h.brokenPort();
        const id = new Types.ObjectId();
        await expect(broken.claimNext(claimAt(NOW))).rejects.toThrow();
        await expect(
          broken.complete(id, 't', { at: NOW, dispatched: 1 }),
        ).rejects.toThrow();
        await expect(broken.parkUntil(id, 't', NOW)).rejects.toThrow();
        await expect(
          broken.settle(id, 't', 'completed', { at: NOW, errorClass: 'e' }),
        ).rejects.toThrow();
        await expect(
          broken.settle(id, 't', 'quarantined', { at: NOW }),
        ).rejects.toThrow();
        await expect(broken.pruneCompleted(NOW)).rejects.toThrow();
      });
    });
  });
}
