import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import type {
  NotificationDeliveryInsert,
  NotificationDeliveryPort,
  NotificationDeliveryRow,
} from './notification-delivery.port';

/**
 * The contract every `NotificationDeliveryPort` adapter keeps (#6557
 * measurement). The MongoDB adapter runs it now; a Postgres adapter runs the
 * same suite.
 */
export interface NotificationDeliveryContractHarness {
  port(): NotificationDeliveryPort;
  reset(): Promise<void>;
  /** Every stored row, read outside the port, without `_id`, `__v` and the timestamps. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** A row stored outside the port, with a `createdAt` that decides its place in a list. */
  store(
    fields: Partial<NotificationDeliveryRow> & { createdAt: Date },
  ): Promise<void>;
  brokenPort(): NotificationDeliveryPort;
}

const T0 = new Date('2026-11-01T10:00:00.000Z');

export function describeNotificationDeliveryPortContract(
  name: string,
  harness: () => NotificationDeliveryContractHarness,
): void {
  describe(`NotificationDeliveryPort contract: ${name}`, () => {
    let h: NotificationDeliveryContractHarness;
    const user = new Types.ObjectId();
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const row = (
      key: string,
      over: Partial<NotificationDeliveryInsert> = {},
    ): NotificationDeliveryInsert => ({
      user_id: user,
      event_key: 'withdraw.paid',
      channel: 'email',
      idempotency_key: key,
      ...over,
    });

    it('adds a row, status claimed unless it says otherwise, and a second row with the same key is a duplicate that changes nothing', async () => {
      const port = h.port();
      await expect(port.insert(row('k1'))).resolves.toBe('inserted');
      await expect(
        port.insert(row('k1', { channel: 'push', status: 'sent' })),
      ).resolves.toBe('duplicate');
      expect(await h.stored()).toEqual([
        expect.objectContaining({
          user_id: user,
          event_key: 'withdraw.paid',
          channel: 'email',
          idempotency_key: 'k1',
          status: 'claimed',
        }),
      ]);
    });

    it('lets only one of many concurrent inserts of a key through', async () => {
      const port = h.port();
      const results = await Promise.all(
        Array.from({ length: 8 }, () => port.insert(row('race'))),
      );
      expect(results.filter((r) => r === 'inserted')).toHaveLength(1);
      expect(results.filter((r) => r === 'duplicate')).toHaveLength(7);
      expect(await h.stored()).toHaveLength(1);
    });

    it('keeps the in-app row fields: status, time and the vars the member reads later', async () => {
      await h.port().insert(
        row('k2', {
          channel: 'in_app',
          status: 'sent',
          sent_at: T0,
          vars: { amount: '10.00', currency: 'THB' },
        }),
      );
      expect(await h.stored()).toEqual([
        expect.objectContaining({
          status: 'sent',
          sent_at: T0,
          vars: { amount: '10.00', currency: 'THB' },
        }),
      ]);
    });

    it('keeps a skipped row with its reason', async () => {
      await h.port().insert(
        row('k3:undeliverable', {
          status: 'skipped',
          skip_reason: 'undeliverable',
          undeliverable_reason: 'hard_bounce' as never,
        }),
      );
      expect(await h.stored()).toEqual([
        expect.objectContaining({
          status: 'skipped',
          skip_reason: 'undeliverable',
          undeliverable_reason: 'hard_bounce',
        }),
      ]);
    });

    it('sets only the settle fields on the row of the key, and no other row', async () => {
      const port = h.port();
      await port.insert(row('a'));
      await port.insert(row('b'));
      await port.settleByKey('a', {
        status: 'sent',
        provider_message_id: 'msg-1',
        sent_at: T0,
      });
      await port.settleByKey('nothing', { status: 'failed' });
      const stored = await h.stored();
      expect(stored.find((r) => r.idempotency_key === 'a')).toEqual(
        expect.objectContaining({
          status: 'sent',
          provider_message_id: 'msg-1',
          sent_at: T0,
        }),
      );
      expect(stored.find((r) => r.idempotency_key === 'b')?.status).toBe(
        'claimed',
      );
      await port.settleByKey('b', {
        status: 'failed',
        provider_error_kind: 'network' as never,
      });
      expect((await h.stored()).find((r) => r.idempotency_key === 'b')).toEqual(
        expect.objectContaining({
          status: 'failed',
          provider_error_kind: 'network',
        }),
      );
    });

    it('counts and lists a member rows on one channel, newest first, skipping failed rows and other members', async () => {
      const other = new Types.ObjectId();
      const at = (n: number) => new Date(T0.getTime() + n * 1_000);
      await h.store({
        ...row('r1'),
        channel: 'in_app',
        status: 'sent',
        createdAt: at(1),
      });
      await h.store({
        ...row('r2'),
        channel: 'in_app',
        status: 'sent',
        createdAt: at(3),
      });
      await h.store({
        ...row('r3'),
        channel: 'in_app',
        status: 'sent',
        createdAt: at(2),
      });
      await h.store({
        ...row('r4'),
        channel: 'in_app',
        status: 'failed',
        createdAt: at(4),
      });
      await h.store({
        ...row('r5'),
        channel: 'email',
        status: 'sent',
        createdAt: at(5),
      });
      await h.store({
        ...row('r6'),
        user_id: other,
        channel: 'in_app',
        status: 'sent',
        createdAt: at(6),
      });
      const port = h.port();
      await expect(port.countVisible(user, 'in_app')).resolves.toBe(3);
      const page1 = await port.listVisible(user, 'in_app', 0, 2);
      expectPlainRow(page1);
      expect(page1.map((r) => r.idempotency_key)).toEqual(['r2', 'r3']);
      const page2 = await port.listVisible(user, 'in_app', 2, 2);
      expect(page2.map((r) => r.idempotency_key)).toEqual(['r1']);
      await expect(
        port.listVisible(new Types.ObjectId(), 'in_app', 0, 10),
      ).resolves.toEqual([]);
      await expect(
        port.countVisible(new Types.ObjectId(), 'in_app'),
      ).resolves.toBe(0);
    });

    it('throws from every method when the database fails, never zero, an empty list or a duplicate', async () => {
      const port = h.brokenPort();
      await expect(port.insert(row('k'))).rejects.toThrow();
      await expect(
        port.settleByKey('k', { status: 'failed' }),
      ).rejects.toThrow();
      await expect(port.countVisible(user, 'in_app')).rejects.toThrow();
      await expect(port.listVisible(user, 'in_app', 0, 1)).rejects.toThrow();
    });
  });
}
