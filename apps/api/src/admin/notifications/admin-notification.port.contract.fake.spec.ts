import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';
import { inspect } from 'node:util';

import { AFFILIATE_MINT_RESERVATION_COLLECTION } from 'src/involve/schemas/affiliate-mint-reservation.schema';

import {
  ADMIN_NOTIFICATION_READ_NEW_INDEX,
  ADMIN_NOTIFICATION_READ_OLD_INDEX,
} from './admin-notification-read-index';
import { MongoAdminNotificationAdapter } from './admin-notification.mongo.adapter';
import { describeAdminNotificationPortContract } from './admin-notification.port.contract';
import {
  fakeAdminNotificationStores,
  type FakeNotificationStores,
} from './testing/fake-admin-notification-store';

/**
 * #6402 Part 9: the port contract on the real adapter over an in-memory store,
 * so CI (which skips the replica-set spec) runs it too. The store compares
 * values as MongoDB does and casts nothing (see the fake's header). The tests
 * after the contract pin, in CI, what the recordings pin on a real server:
 * the exact calls each method sends, the repair of the legacy unique index,
 * and that no method logs.
 */

type AdapterArgs = ConstructorParameters<typeof MongoAdminNotificationAdapter>;
const adapterOver = (stores: FakeNotificationStores) =>
  new MongoAdminNotificationAdapter(
    ...(stores.models as unknown as AdapterArgs),
  );

const stores = fakeAdminNotificationStores();
const brokenStores = fakeAdminNotificationStores({ broken: true });

describeAdminNotificationPortContract('in-memory fake', () => ({
  port: () => adapterOver(stores),
  reset: async () => {
    stores.reset();
  },
  store: async (kind, ...rows) => {
    stores.insert(kind, rows);
  },
  storedReads: async () =>
    stores.rows('reads').map((row) => ({
      item_key: row.item_key,
      read_by_admin_id: row.read_by_admin_id,
      read_at: row.read_at,
    })),
  brokenPort: () => adapterOver(brokenStores),
}));

const KEY_1 = 'w:6402a1000000000000000001';
const KEY_2 = 'o:6402b2000000000000000002';
const T0 = new Date('2026-11-14T00:00:00.000Z');
const T1 = new Date('2026-11-15T05:00:00.000Z');
const markOf = (itemKey: string, admin: string, readAt: Date) => ({
  _id: new Types.ObjectId(),
  item_key: itemKey,
  read_by_admin_id: admin,
  read_at: readAt,
});
const readModelOf = (s: FakeNotificationStores) =>
  s.models[3] as {
    bulkWrite: (...args: unknown[]) => Promise<unknown>;
    collection: {
      indexes: () => Promise<unknown>;
      createIndex: (...args: unknown[]) => Promise<unknown>;
    };
  };

describe('MongoAdminNotificationAdapter over the fake store (#6402 Part 9)', () => {
  beforeEach(() => {
    stores.reset();
    jest.restoreAllMocks();
  });

  it('sends the reads the service always sent: filter, projection, sort, limit, lean', async () => {
    const port = adapterOver(stores);
    await port.pendingWithdrawals('all', 50);
    await port.pendingWithdrawals(['TH'], 50);
    await port.pendingReviewOffers('all', 50);
    await port.pendingReviewOffers(['VN'], 50);
    await port.stuckReservations(50);
    await port.onHoldConversions(50);
    await port.openMissingOrderClaims(50);
    await port.memberNames(['6402e5000000000000000001']);
    await port.readItemKeys([KEY_1, KEY_2], 'admin-me');

    const WITHDRAW_SELECT = {
      _id: 1,
      user_id: 1,
      amount_net: 1,
      currency: 1,
      method: 1,
      createdAt: 1,
    };
    const OFFER_SELECT = {
      _id: 1,
      offer_name: 1,
      offer_name_display: 1,
      partner_display_name: 1,
      source: 1,
      createdAt: 1,
    };
    expect(stores.calls).toEqual([
      {
        model: 'Withdraw',
        method: 'find',
        filter: { status: 'pending' },
        select: WITHDRAW_SELECT,
        sort: { createdAt: -1 },
        limit: 50,
        lean: true,
      },
      {
        model: 'Withdraw',
        method: 'find',
        filter: { status: 'pending', market: { $in: ['TH', null] } },
        select: WITHDRAW_SELECT,
        sort: { createdAt: -1 },
        limit: 50,
        lean: true,
      },
      {
        model: 'Offer',
        method: 'find',
        filter: { status: 'pending_review' },
        select: OFFER_SELECT,
        sort: { createdAt: -1 },
        limit: 50,
        lean: true,
      },
      {
        model: 'Offer',
        method: 'find',
        filter: {
          status: 'pending_review',
          $or: [
            { is_global: true },
            { countries_iso: { $in: ['VN', 'INTERNATIONAL', 'GLOBAL'] } },
          ],
        },
        select: OFFER_SELECT,
        sort: { createdAt: -1 },
        limit: 50,
        lean: true,
      },
      {
        model: AFFILIATE_MINT_RESERVATION_COLLECTION,
        method: 'collection.find',
        filter: { status: 'provider_started' },
        select: { _id: 1, offer_id: 1, lease_expires_at: 1 },
        sort: { lease_expires_at: 1 },
        limit: 50,
      },
      {
        model: 'Conversion',
        method: 'find',
        filter: {
          conversion_status: 'quarantined',
          flag_reason: 'unmatched_attribution',
        },
        select: {
          _id: 1,
          conversion_id: 1,
          offer_name: 1,
          datetime_conversion: 1,
        },
        sort: { datetime_conversion: -1 },
        limit: 50,
        lean: true,
      },
      {
        model: 'MissionOrder',
        method: 'find',
        filter: { status: { $in: ['pending', 'under_review'] } },
        select: { _id: 1, offer_name: 1, status: 1, createdAt: 1 },
        sort: { createdAt: -1 },
        limit: 50,
        lean: true,
      },
      {
        model: 'User',
        method: 'find',
        filter: {
          _id: { $in: [new Types.ObjectId('6402e5000000000000000001')] },
        },
        select: { _id: 1, username: 1 },
        lean: true,
      },
      {
        model: 'AdminNotificationRead',
        method: 'find',
        filter: {
          item_key: { $in: [KEY_1, KEY_2] },
          read_by_admin_id: 'admin-me',
        },
        select: { item_key: 1 },
        lean: true,
      },
    ]);
    // The member read names each member as an ObjectId, never as text.
    const memberFilter = stores.calls[7].filter as {
      _id: { $in: unknown[] };
    };
    expect(memberFilter._id.$in[0]).toBeInstanceOf(Types.ObjectId);
  });

  it('sends one unordered upsert per key, $setOnInsert only, keyed on the item and the admin', async () => {
    await adapterOver(stores).markRead([KEY_1, KEY_2], 'admin-me', T1);
    expect(stores.calls).toEqual([
      {
        model: 'AdminNotificationRead',
        method: 'bulkWrite',
        ops: [KEY_1, KEY_2].map((item_key) => ({
          updateOne: {
            filter: { item_key, read_by_admin_id: 'admin-me' },
            update: {
              $setOnInsert: {
                item_key,
                read_by_admin_id: 'admin-me',
                read_at: T1,
              },
            },
            upsert: true,
          },
        })),
        options: { ordered: false },
      },
    ]);
  });

  describe('the legacy item-only unique index', () => {
    beforeEach(async () => {
      stores.insert('reads', [markOf(KEY_1, 'admin-other', T0)]);
      await readModelOf(stores).collection.createIndex(
        { item_key: 1 },
        { name: ADMIN_NOTIFICATION_READ_OLD_INDEX, unique: true },
      );
    });

    it("repairs it on a second admin's mark, writes again with the same upserts, and counts both writes' marks", async () => {
      await expect(
        adapterOver(stores).markRead([KEY_1, KEY_2], 'admin-me', T1),
      ).resolves.toEqual({ outcome: 'marked', inserted: 2 });
      expect(stores.indexNames()).toEqual(
        ['_id_', ADMIN_NOTIFICATION_READ_NEW_INDEX].sort(),
      );
      const writes = stores.calls.filter((c) => c.method === 'bulkWrite');
      expect(writes).toHaveLength(2);
      expect(writes[1]).toEqual(writes[0]);
    });

    it('answers index_repair_failed with the failure itself when the repair fails, and writes no more', async () => {
      const failure = { reason: 'not an Error' };
      jest
        .spyOn(readModelOf(stores).collection, 'indexes')
        .mockRejectedValueOnce(failure);
      const result = await adapterOver(stores).markRead(
        [KEY_1, KEY_2],
        'admin-me',
        T1,
      );
      expect(result).toEqual({
        outcome: 'index_repair_failed',
        inserted: 1,
        failure,
      });
      expect(
        result.outcome === 'index_repair_failed' ? result.failure : null,
      ).toBe(failure);
      expect(stores.calls.filter((c) => c.method === 'bulkWrite')).toHaveLength(
        1,
      );
    });

    it('answers index_repair_failed even when the repair throws undefined', async () => {
      jest
        .spyOn(readModelOf(stores).collection, 'indexes')
        .mockRejectedValueOnce(undefined);
      await expect(
        adapterOver(stores).markRead([KEY_1], 'admin-me', T1),
      ).resolves.toEqual({
        outcome: 'index_repair_failed',
        inserted: 0,
        failure: undefined,
      });
    });
  });

  it('counts a duplicate on the write after the repair as no new mark, not as a failure', async () => {
    stores.insert('reads', [markOf(KEY_1, 'admin-other', T0)]);
    // A unique index on the item alone that the repair does not know.
    await readModelOf(stores).collection.createIndex(
      { item_key: 1 },
      { name: 'uniq_unrelated_item_key', unique: true },
    );
    await expect(
      adapterOver(stores).markRead([KEY_1, KEY_2], 'admin-me', T1),
    ).resolves.toEqual({ outcome: 'marked', inserted: 1 });
    expect(stores.calls.filter((c) => c.method === 'bulkWrite')).toHaveLength(
      2,
    );
  });

  it('lets a write error that is not a duplicate key escape as the same object, and repairs nothing', async () => {
    const refusal = Object.assign(new Error('Document failed validation'), {
      code: 121,
      writeErrors: [{ code: 121 }],
    });
    jest.spyOn(readModelOf(stores), 'bulkWrite').mockRejectedValueOnce(refusal);
    const indexes = jest.spyOn(readModelOf(stores).collection, 'indexes');
    await expect(
      adapterOver(stores).markRead([KEY_1], 'admin-me', T1),
    ).rejects.toBe(refusal);
    expect(indexes).not.toHaveBeenCalled();
  });

  it('lets a non-duplicate error on the write after a repair escape as the same object', async () => {
    const duplicate = Object.assign(new Error('E11000'), {
      code: 11000,
      result: { upsertedCount: 0 },
    });
    const refusal = new Error('store down on the retry');
    jest
      .spyOn(readModelOf(stores), 'bulkWrite')
      .mockRejectedValueOnce(duplicate)
      .mockRejectedValueOnce(refusal);
    await expect(
      adapterOver(stores).markRead([KEY_1], 'admin-me', T1),
    ).rejects.toBe(refusal);
  });

  it('never logs, on any path, at any level', async () => {
    const levels = [
      'log',
      'error',
      'warn',
      'debug',
      'verbose',
      'fatal',
    ] as const;
    const spies = [
      ...levels.map((level) =>
        jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
      ),
      ...levels.map((level) =>
        jest.spyOn(Logger, level).mockImplementation(() => undefined),
      ),
      ...(['log', 'error', 'warn', 'info', 'debug', 'trace'] as const).map(
        (method) =>
          jest.spyOn(console, method).mockImplementation(() => undefined),
      ),
    ];
    const port = adapterOver(stores);
    const broken = adapterOver(brokenStores);
    stores.insert('reads', [markOf(KEY_1, 'admin-other', T0)]);
    const settle = (promise: Promise<unknown>) =>
      promise.then(
        () => undefined,
        () => undefined,
      );

    await port.pendingWithdrawals(['TH'], 50);
    await port.pendingReviewOffers(['TH'], 50);
    await port.stuckReservations(50);
    await port.onHoldConversions(50);
    await port.openMissingOrderClaims(50);
    await port.memberNames(['6402e5000000000000000001']);
    await settle(port.memberNames(['not-an-id']));
    await port.readItemKeys([KEY_1], 'admin-me');
    await port.ensureReadIndex();
    await port.markRead([KEY_1, KEY_2], 'admin-me', T1);
    // The repair path, then the failed repair.
    await readModelOf(stores).collection.createIndex(
      { item_key: 1 },
      { name: ADMIN_NOTIFICATION_READ_OLD_INDEX, unique: true },
    );
    await port.markRead([KEY_1], 'admin-third', T1);
    await readModelOf(stores).collection.createIndex(
      { item_key: 1 },
      { name: ADMIN_NOTIFICATION_READ_OLD_INDEX, unique: true },
    );
    jest
      .spyOn(readModelOf(stores).collection, 'indexes')
      .mockRejectedValueOnce(new Error('index list down'));
    await port.markRead([KEY_1], 'admin-fourth', T1);
    for (const call of [
      broken.pendingWithdrawals('all', 50),
      broken.pendingReviewOffers('all', 50),
      broken.stuckReservations(50),
      broken.onHoldConversions(50),
      broken.openMissingOrderClaims(50),
      broken.memberNames(['6402e5000000000000000001']),
      broken.readItemKeys([KEY_1], 'admin-me'),
      broken.markRead([KEY_1], 'admin-me', T1),
      broken.ensureReadIndex(),
    ]) {
      await settle(call);
    }

    const logged = spies.flatMap((spy) => spy.mock.calls);
    expect(inspect(logged, { depth: 10 })).toBe('[]');
  });
});
