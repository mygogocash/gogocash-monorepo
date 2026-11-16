import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import {
  describeCountIndexReady,
  describeOutcomeCounts,
  type CountIndexHarness,
  type OutcomeCountsHarness,
} from './email-outcome-counts.contract-cases';
import type { NotificationDeliveryPort } from './notification-delivery.port';

/**
 * The contract every `NotificationDeliveryPort` adapter keeps (#6400 Part 4).
 * The MongoDB adapter runs it now; a later adapter runs the same suite. It
 * pins what the Activity read did before the move, including the order of
 * rows with equal `createdAt`, which no code chose but the store. Part 6 adds
 * the 30-day count reads of the admin email counts.
 */
export type NotificationDeliverySeed = {
  user_id: Types.ObjectId;
  event_key: string;
  channel: string;
  idempotency_key: string;
  status: 'claimed' | 'sent' | 'failed' | 'skipped';
  sent_at?: Date;
  vars?: Record<string, string>;
  /** Left out: a legacy row with no `createdAt`. */
  createdAt?: Date;
};

export interface NotificationDeliveryContractHarness {
  port(): NotificationDeliveryPort;
  reset(): Promise<void>;
  /** Stores the rows one after another, in the order given. */
  seed(rows: NotificationDeliverySeed[]): Promise<void>;
  /** A port whose database fails every read. */
  brokenPort(): NotificationDeliveryPort;
  /** The count reads, on ports over a store that holds the count index. */
  countReads(): OutcomeCountsHarness;
  /** `countIndexReady`, on ports over stores set up each way. */
  countIndex(): CountIndexHarness;
}

const MEMBER = new Types.ObjectId('639900000000000000000001');
const OTHER = new Types.ObjectId('639900000000000000000002');
const CHANNEL = 'in_app';
const T = (day: number) => new Date(Date.UTC(2026, 10, day, 10, 0, 0));

let counter = 0;
function row(
  overrides: Partial<NotificationDeliverySeed> = {},
): NotificationDeliverySeed {
  counter += 1;
  return {
    user_id: MEMBER,
    event_key: 'contract.event.first',
    channel: CHANNEL,
    idempotency_key: `contract-${counter}`,
    status: 'sent',
    createdAt: T(1),
    ...overrides,
  };
}

const keyOf = (r: unknown) =>
  (r as { idempotency_key: string }).idempotency_key;

export function describeNotificationDeliveryPortContract(
  name: string,
  harness: () => NotificationDeliveryContractHarness,
): void {
  describe(`NotificationDeliveryPort contract: ${name}`, () => {
    let h: NotificationDeliveryContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const pageKeys = async (skip: number, limit: number) =>
      (await h.port().findVisiblePage(MEMBER, CHANNEL, { skip, limit })).map(
        keyOf,
      );

    it('answers 0 and an empty page for a member with no rows', async () => {
      await expect(h.port().countVisible(MEMBER, CHANNEL)).resolves.toBe(0);
      await expect(
        h.port().findVisiblePage(MEMBER, CHANNEL, { skip: 0, limit: 20 }),
      ).resolves.toEqual([]);
    });

    it('counts every status but failed, and the page holds the same rows', async () => {
      await h.seed([
        row({ idempotency_key: 'sent', status: 'sent', createdAt: T(1) }),
        row({ idempotency_key: 'claimed', status: 'claimed', createdAt: T(2) }),
        row({ idempotency_key: 'skipped', status: 'skipped', createdAt: T(3) }),
        row({ idempotency_key: 'failed', status: 'failed', createdAt: T(4) }),
      ]);
      await expect(h.port().countVisible(MEMBER, CHANNEL)).resolves.toBe(3);
      const page = await h
        .port()
        .findVisiblePage(MEMBER, CHANNEL, { skip: 0, limit: 20 });
      expect(page.map(keyOf)).toEqual(['skipped', 'claimed', 'sent']);
    });

    it('reads only that member and that channel', async () => {
      await h.seed([
        row({ idempotency_key: 'mine', createdAt: T(1) }),
        row({ idempotency_key: 'email', channel: 'email', createdAt: T(2) }),
        row({ idempotency_key: 'theirs', user_id: OTHER, createdAt: T(3) }),
      ]);
      await expect(h.port().countVisible(MEMBER, CHANNEL)).resolves.toBe(1);
      await expect(h.port().countVisible(OTHER, CHANNEL)).resolves.toBe(1);
      await expect(h.port().countVisible(MEMBER, 'email')).resolves.toBe(1);
      expect(await pageKeys(0, 20)).toEqual(['mine']);
    });

    it('sorts newest first by createdAt', async () => {
      await h.seed([
        row({ idempotency_key: 'old', createdAt: T(1) }),
        row({ idempotency_key: 'new', createdAt: T(9) }),
        row({ idempotency_key: 'mid', createdAt: T(5) }),
      ]);
      expect(await pageKeys(0, 20)).toEqual(['new', 'mid', 'old']);
    });

    it('breaks a tie in the order the rows were stored, and keeps that order across page boundaries (no tie-breaker is added)', async () => {
      await h.seed([
        row({ idempotency_key: 'tie-a', createdAt: T(5) }),
        row({ idempotency_key: 'tie-b', createdAt: T(5) }),
        row({ idempotency_key: 'tie-c', createdAt: T(5) }),
        row({ idempotency_key: 'newer', createdAt: T(6) }),
      ]);
      expect(await pageKeys(0, 20)).toEqual([
        'newer',
        'tie-a',
        'tie-b',
        'tie-c',
      ]);
      // The same tie, cut at every boundary: each row appears exactly once.
      expect([...(await pageKeys(0, 2)), ...(await pageKeys(2, 2))]).toEqual([
        'newer',
        'tie-a',
        'tie-b',
        'tie-c',
      ]);
      expect(await pageKeys(1, 1)).toEqual(['tie-a']);
    });

    it('puts a row with no createdAt last', async () => {
      await h.seed([
        row({ idempotency_key: 'undated', createdAt: undefined }),
        row({ idempotency_key: 'dated', createdAt: T(2) }),
      ]);
      expect(await pageKeys(0, 20)).toEqual(['dated', 'undated']);
    });

    it('pages at the boundaries: full pages, a last partial page, and an empty page past the end, all agreeing with the count', async () => {
      await h.seed(
        Array.from({ length: 5 }, (_, i) =>
          row({ idempotency_key: `p${i}`, createdAt: T(i + 1) }),
        ),
      );
      const count = await h.port().countVisible(MEMBER, CHANNEL);
      expect(count).toBe(5);
      expect(await pageKeys(0, 2)).toEqual(['p4', 'p3']);
      expect(await pageKeys(2, 2)).toEqual(['p2', 'p1']);
      expect(await pageKeys(4, 2)).toEqual(['p0']);
      expect(await pageKeys(6, 2)).toEqual([]);
      expect(await pageKeys(5, 2)).toEqual([]);
      expect(await pageKeys(0, 5)).toHaveLength(5);
      expect(await pageKeys(0, 1)).toEqual(['p4']);
      expect(await pageKeys(0, 50)).toHaveLength(count);
    });

    it('returns plain rows holding the fields the Activity read maps, as stored', async () => {
      await h.seed([
        row({
          idempotency_key: 'full',
          event_key: 'contract.event.second',
          createdAt: T(3),
          sent_at: T(4),
          vars: { amount: '12.50', currency: 'USDT', method: 'bank' },
        }),
        row({ idempotency_key: 'legacy', createdAt: T(2) }),
      ]);
      const page = await h
        .port()
        .findVisiblePage(MEMBER, CHANNEL, { skip: 0, limit: 20 });
      expectPlainRow(page);
      expect(page).toHaveLength(2);
      const [full, legacy] = page;
      expect(full._id).toBeInstanceOf(Types.ObjectId);
      expect(full.event_key).toBe('contract.event.second');
      expect(full.createdAt).toEqual(T(3));
      expect(full.sent_at).toEqual(T(4));
      expect(full.vars).toEqual({
        amount: '12.50',
        currency: 'USDT',
        method: 'bank',
      });
      expectPlainRow(full.vars);
      expect(legacy.vars ?? undefined).toBeUndefined();
      expect(legacy.sent_at ?? undefined).toBeUndefined();
    });

    it('throws from both methods when the database fails, never 0 or an empty page', async () => {
      const port = h.brokenPort();
      await expect(port.countVisible(MEMBER, CHANNEL)).rejects.toThrow();
      await expect(
        port.findVisiblePage(MEMBER, CHANNEL, { skip: 0, limit: 20 }),
      ).rejects.toThrow();
    });

    describeOutcomeCounts('NotificationDeliveryPort', () => h.countReads(), {
      first: 'withdrawal.paid',
      second: 'security.new_sign_in',
    });
    describeCountIndexReady('NotificationDeliveryPort', () => h.countIndex());
  });
}
