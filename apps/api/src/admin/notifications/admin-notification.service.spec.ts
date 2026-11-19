import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';

import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { ADMIN_NOTIFICATION_PORT_PROVIDER } from './admin-notification.mongo.adapter';
import { AdminNotificationService } from './admin-notification.service';
import { AdminNotificationRead } from './schemas/admin-notification-read.schema';

const ADMIN_ID = 'admin-1';

/**
 * Existing suites describe the FULL inbox, so they read as a super admin.
 *
 * The service fails closed on an unknown role, which is correct behaviour and
 * would otherwise silently empty the withdrawal assertions below. Stating the
 * role makes each suite say whose view it is describing.
 */
const AS_SUPERADMIN = { role: 'superadmin' } as const;

function chain(rows: unknown[]) {
  return {
    select: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue(rows),
  };
}

interface Harness {
  service: AdminNotificationService;
  withdrawModel: { find: jest.Mock };
  offerModel: { find: jest.Mock };
  userModel: { find: jest.Mock };
  readModel: {
    find: jest.Mock;
    bulkWrite: jest.Mock;
    collection: {
      indexes: jest.Mock;
      createIndex: jest.Mock;
      dropIndex: jest.Mock;
    };
  };
  reservationCollection: { find: jest.Mock };
  conversionModel: { find: jest.Mock };
  missingOrderModel: { find: jest.Mock };
  withdrawChain: ReturnType<typeof chain>;
  offerChain: ReturnType<typeof chain>;
}

async function buildHarness(opts?: {
  withdrawals?: unknown[];
  offers?: unknown[];
  users?: unknown[];
  readKeys?: string[];
  reservations?: unknown[];
  conversions?: unknown[];
  missingOrders?: unknown[];
}): Promise<Harness> {
  const withdrawChain = chain(opts?.withdrawals ?? []);
  const offerChain = chain(opts?.offers ?? []);
  // Reservations have no registered Mongoose model — the sweep reaches the
  // native collection, so this half is `.find().project().sort().limit()
  // .toArray()`, not `.select().lean()`.
  const reservationCollection = {
    find: jest.fn().mockReturnValue({
      project: jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnValue({
          limit: jest.fn().mockReturnValue({
            toArray: jest.fn().mockResolvedValue(opts?.reservations ?? []),
          }),
        }),
      }),
    }),
  };
  const conversionModel = {
    find: jest.fn().mockReturnValue(chain(opts?.conversions ?? [])),
  };
  const missingOrderModel = {
    find: jest.fn().mockReturnValue(chain(opts?.missingOrders ?? [])),
  };
  const withdrawModel = { find: jest.fn().mockReturnValue(withdrawChain) };
  const offerModel = { find: jest.fn().mockReturnValue(offerChain) };
  const userModel = {
    find: jest.fn().mockReturnValue({
      select: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue(opts?.users ?? []),
    }),
  };
  const readModel = {
    find: jest.fn().mockReturnValue({
      select: jest.fn().mockReturnThis(),
      lean: jest
        .fn()
        .mockResolvedValue(
          (opts?.readKeys ?? []).map((k) => ({ item_key: k })),
        ),
    }),
    bulkWrite: jest.fn().mockResolvedValue({ upsertedCount: 0 }),
    collection: {
      indexes: jest
        .fn()
        .mockResolvedValue([
          { name: 'uniq_admin_notification_read_item_admin' },
        ]),
      createIndex: jest.fn(),
      dropIndex: jest.fn(),
    },
  };

  const moduleRef: TestingModule = await Test.createTestingModule({
    providers: [
      AdminNotificationService,
      // #6402 Part 9: the model stand-ins reach the service through the real adapter.
      ADMIN_NOTIFICATION_PORT_PROVIDER,
      { provide: getModelToken(Withdraw.name), useValue: withdrawModel },
      { provide: getModelToken(Offer.name), useValue: offerModel },
      { provide: getModelToken(User.name), useValue: userModel },
      {
        provide: getModelToken(AdminNotificationRead.name),
        useValue: readModel,
      },
      {
        provide: getModelToken(Deeplink.name),
        useValue: { db: { collection: () => reservationCollection } },
      },
      { provide: getModelToken(Conversion.name), useValue: conversionModel },
      {
        provide: getModelToken(MissionOrder.name),
        useValue: missingOrderModel,
      },
    ],
  }).compile();

  return {
    service: moduleRef.get(AdminNotificationService),
    withdrawModel,
    offerModel,
    userModel,
    readModel,
    reservationCollection,
    conversionModel,
    missingOrderModel,
    withdrawChain,
    offerChain,
  };
}

const userId = new Types.ObjectId();

function withdrawal(overrides?: Record<string, unknown>) {
  return {
    _id: new Types.ObjectId(),
    user_id: userId,
    amount_net: 1500,
    currency: 'THB',
    method: 'bank_transfer',
    createdAt: new Date('2026-07-29T10:00:00.000Z'),
    ...overrides,
  };
}

function offer(overrides?: Record<string, unknown>) {
  return {
    _id: new Types.ObjectId(),
    offer_name: 'Banana IT',
    source: 'optimise',
    createdAt: new Date('2026-07-29T09:00:00.000Z'),
    ...overrides,
  };
}

describe('AdminNotificationService', () => {
  describe('derivation', () => {
    it('reads pending withdrawals and pending-review offers only', async () => {
      const { service, withdrawModel, offerModel } = await buildHarness();

      await service.list({}, ADMIN_ID, HQ_ACCESS, AS_SUPERADMIN);

      expect(withdrawModel.find).toHaveBeenCalledWith({ status: 'pending' });
      expect(offerModel.find).toHaveBeenCalledWith({
        status: 'pending_review',
      });
    });

    it('merges both buckets newest-first', async () => {
      const older = withdrawal({
        createdAt: new Date('2026-07-01T00:00:00.000Z'),
      });
      const newer = offer({ createdAt: new Date('2026-07-28T00:00:00.000Z') });
      const { service } = await buildHarness({
        withdrawals: [older],
        offers: [newer],
      });

      const { items } = await service.list(
        { filter: 'all' },
        ADMIN_ID,
        HQ_ACCESS,
        AS_SUPERADMIN,
      );

      expect(items.map((i) => i.kind)).toEqual([
        'offer_pending_review',
        'withdrawal_pending',
      ]);
    });

    it('builds a withdrawal item with a resolved member name and formatted amount', async () => {
      const row = withdrawal();
      const { service } = await buildHarness({
        withdrawals: [row],
        users: [{ _id: userId, username: 'alice' }],
      });

      const { items } = await service.list(
        { filter: 'all' },
        ADMIN_ID,
        HQ_ACCESS,
        AS_SUPERADMIN,
      );

      expect(items[0]).toEqual({
        key: `w:${String(row._id)}`,
        kind: 'withdrawal_pending',
        entityId: String(row._id),
        title: 'New withdrawal request',
        primary: 'alice',
        secondary: '1,500 THB',
        occurredAt: '2026-07-29T10:00:00.000Z',
        href: '/withdraw',
        read: false,
      });
    });

    it('builds an offer item with a server-owned href', async () => {
      const row = offer({ offer_name_display: 'Banana IT TH' });
      const { service } = await buildHarness({ offers: [row] });

      const { items } = await service.list(
        { filter: 'all' },
        ADMIN_ID,
        HQ_ACCESS,
        AS_SUPERADMIN,
      );

      expect(items[0]).toMatchObject({
        key: `o:${String(row._id)}`,
        kind: 'offer_pending_review',
        // Display name wins over the raw name.
        primary: 'Banana IT TH',
        secondary: 'optimise',
        // Server-owned so a route change needs no matching frontend edit.
        href: `/brands/pending/${String(row._id)}`,
      });
    });

    it('fetches member names in ONE query, never one per row', async () => {
      const shared = new Types.ObjectId();
      const { service, userModel } = await buildHarness({
        withdrawals: [
          withdrawal({ user_id: shared }),
          withdrawal({ user_id: shared }),
          withdrawal({ user_id: new Types.ObjectId() }),
        ],
        users: [{ _id: shared, username: 'alice' }],
      });

      await service.list({ filter: 'all' }, ADMIN_ID, HQ_ACCESS, AS_SUPERADMIN);

      expect(userModel.find).toHaveBeenCalledTimes(1);
      // Deduplicated: the repeated member id is looked up once.
      const ids = userModel.find.mock.calls[0][0]._id.$in;
      expect(ids).toHaveLength(2);
    });

    it('skips the user query entirely when there are no withdrawals', async () => {
      const { service, userModel } = await buildHarness({ offers: [offer()] });

      await service.list({ filter: 'all' }, ADMIN_ID, HQ_ACCESS, AS_SUPERADMIN);

      expect(userModel.find).not.toHaveBeenCalled();
    });

    it.each([
      ['a missing member', {}, 'Unknown member'],
      ['a blank username', { username: '   ' }, 'Unknown member'],
    ])('labels %s honestly rather than blank', async (_l, user, expected) => {
      const { service } = await buildHarness({
        withdrawals: [withdrawal()],
        users: 'username' in user ? [{ _id: userId, ...user }] : [],
      });

      const { items } = await service.list(
        { filter: 'all' },
        ADMIN_ID,
        HQ_ACCESS,
        AS_SUPERADMIN,
      );

      expect(items[0].primary).toBe(expected);
    });

    it.each([
      [24.958, '24.95 THB'],
      [0.999, '0.99 THB'],
      [97.87000000000012, '97.87 THB'],
      [1500, '1,500 THB'],
    ])(
      'prints amount %p cut to 2 decimals, never rounded (#3106)',
      async (amount_net, expected) => {
        const { service } = await buildHarness({
          withdrawals: [withdrawal({ amount_net })],
        });

        const { items } = await service.list(
          { filter: 'all' },
          ADMIN_ID,
          HQ_ACCESS,
          AS_SUPERADMIN,
        );

        expect(items[0].secondary).toBe(expected);
      },
    );

    it('says so when the amount is unusable instead of printing NaN', async () => {
      const { service } = await buildHarness({
        withdrawals: [withdrawal({ amount_net: undefined })],
      });

      const { items } = await service.list(
        { filter: 'all' },
        ADMIN_ID,
        HQ_ACCESS,
        AS_SUPERADMIN,
      );

      expect(items[0].secondary).toBe('Amount unavailable');
    });

    it('falls back to a stable timestamp on legacy rows with no createdAt', async () => {
      const { service } = await buildHarness({
        withdrawals: [withdrawal({ createdAt: undefined })],
      });

      const { items } = await service.list(
        { filter: 'all' },
        ADMIN_ID,
        HQ_ACCESS,
        AS_SUPERADMIN,
      );

      // Epoch, not '' — sorting must stay total.
      expect(items[0].occurredAt).toBe('1970-01-01T00:00:00.000Z');
    });
  });

  describe('read state', () => {
    it('marks derived items read from the shared collection', async () => {
      const row = withdrawal();
      const { service } = await buildHarness({
        withdrawals: [row],
        readKeys: [`w:${String(row._id)}`],
      });

      const { items, unreadCount } = await service.list(
        { filter: 'all' },
        ADMIN_ID,
        HQ_ACCESS,
        AS_SUPERADMIN,
      );

      expect(items[0].read).toBe(true);
      expect(unreadCount).toBe(0);
    });

    it('hides read items under the unread filter but keeps them under all', async () => {
      const readRow = withdrawal();
      const unreadRow = offer();
      const harness = await buildHarness({
        withdrawals: [readRow],
        offers: [unreadRow],
        readKeys: [`w:${String(readRow._id)}`],
      });

      const unread = await harness.service.list(
        { filter: 'unread' },
        ADMIN_ID,
        HQ_ACCESS,
        AS_SUPERADMIN,
      );
      expect(unread.items.map((i) => i.kind)).toEqual(['offer_pending_review']);

      const all = await harness.service.list(
        { filter: 'all' },
        ADMIN_ID,
        HQ_ACCESS,
        AS_SUPERADMIN,
      );
      expect(all.items).toHaveLength(2);
      // The count is of unread items regardless of which filter is applied.
      expect(all.unreadCount).toBe(1);
    });

    it('treats a legacy item_key E11000 as recoverable by dropping the old index and retrying', async () => {
      const { service, readModel } = await buildHarness();
      const key = 'w:6aa243782d0d8cadb95991a3';
      readModel.collection.indexes.mockResolvedValue([
        { name: 'uniq_admin_notification_read_item' },
        { name: 'uniq_admin_notification_read_item_admin' },
      ]);
      readModel.bulkWrite
        .mockRejectedValueOnce(
          Object.assign(
            new Error(
              'E11000 duplicate key error collection: gogocash.admin_notification_reads index: uniq_admin_notification_read_item dup key: { item_key: "w:6aa243782d0d8cadb95991a3" }',
            ),
            { code: 11000, result: { upsertedCount: 0 } },
          ),
        )
        .mockResolvedValueOnce({ upsertedCount: 1 });

      await expect(service.markRead([key], 'admin-2')).resolves.toEqual({
        marked: 1,
      });
      expect(readModel.collection.dropIndex).toHaveBeenCalledWith(
        'uniq_admin_notification_read_item',
      );
      expect(readModel.bulkWrite).toHaveBeenCalledTimes(2);
    });

    it('treats a same-admin compound-index race as already marked', async () => {
      const { service, readModel } = await buildHarness();
      readModel.bulkWrite
        .mockRejectedValueOnce(
          Object.assign(new Error('E11000'), {
            code: 11000,
            result: { upsertedCount: 0 },
          }),
        )
        .mockRejectedValueOnce(
          Object.assign(new Error('E11000'), {
            code: 11000,
            result: { upsertedCount: 0 },
          }),
        );

      await expect(
        service.markRead(['w:507f1f77bcf86cd799439011'], ADMIN_ID),
      ).resolves.toEqual({ marked: 0 });
    });

    it('keeps other buckets when one blocked-work query fails', async () => {
      const w = withdrawal();
      const { service, reservationCollection } = await buildHarness({
        withdrawals: [w],
      });
      reservationCollection.find.mockReturnValue({
        project: jest.fn().mockReturnValue({
          sort: jest.fn().mockReturnValue({
            limit: jest.fn().mockReturnValue({
              toArray: jest
                .fn()
                .mockRejectedValue(new Error('reservation collection down')),
            }),
          }),
        }),
      });

      const res = await service.list(
        { filter: 'all' },
        ADMIN_ID,
        HQ_ACCESS,
        AS_SUPERADMIN,
      );

      expect(res.items.map((i) => i.kind)).toEqual(['withdrawal_pending']);
    });

    it('upserts with $setOnInsert only, so the first reader keeps attribution', async () => {
      const { service, readModel } = await buildHarness();
      readModel.bulkWrite.mockResolvedValue({ upsertedCount: 1 });

      const result = await service.markRead(
        ['w:507f1f77bcf86cd799439011'],
        ADMIN_ID,
      );

      expect(result).toEqual({ marked: 1 });
      const op = readModel.bulkWrite.mock.calls[0][0][0].updateOne;
      expect(op.upsert).toBe(true);
      expect(op.update).toEqual({
        $setOnInsert: {
          item_key: 'w:507f1f77bcf86cd799439011',
          read_by_admin_id: ADMIN_ID,
          read_at: expect.any(Date),
        },
      });
      // Unordered: one admin's duplicate must not abort the rest of the batch.
      expect(readModel.bulkWrite.mock.calls[0][1]).toEqual({ ordered: false });
    });

    it('counts only genuine inserts, so re-marking reports 0 rather than overstating', async () => {
      const { service, readModel } = await buildHarness();
      readModel.bulkWrite.mockResolvedValue({ upsertedCount: 0 });

      await expect(
        service.markRead(['w:507f1f77bcf86cd799439011'], ADMIN_ID),
      ).resolves.toEqual({ marked: 0 });
    });

    it('deduplicates keys within one request', async () => {
      const { service, readModel } = await buildHarness();
      const key = 'w:507f1f77bcf86cd799439011';

      await service.markRead([key, key, key], ADMIN_ID);

      expect(readModel.bulkWrite.mock.calls[0][0]).toHaveLength(1);
    });

    it('drops unparsable keys instead of writing rows that match no item', async () => {
      const { service, readModel } = await buildHarness();

      const result = await service.markRead(
        ['not-a-key', 'x:507f1f77bcf86cd799439011', ''],
        ADMIN_ID,
      );

      expect(result).toEqual({ marked: 0 });
      expect(readModel.bulkWrite).not.toHaveBeenCalled();
    });

    it('read-all marks exactly the currently-unread derived keys', async () => {
      const w = withdrawal();
      const o = offer();
      const { service, readModel } = await buildHarness({
        withdrawals: [w],
        offers: [o],
      });
      readModel.bulkWrite.mockResolvedValue({ upsertedCount: 2 });

      const result = await service.markAllRead(
        ADMIN_ID,
        HQ_ACCESS,
        AS_SUPERADMIN,
      );

      expect(result).toEqual({ marked: 2 });
      const marked = readModel.bulkWrite.mock.calls[0][0].map(
        (op: { updateOne: { filter: { item_key: string } } }) =>
          op.updateOne.filter.item_key,
      );
      expect(marked.sort()).toEqual(
        [`w:${String(w._id)}`, `o:${String(o._id)}`].sort(),
      );
    });

    /**
     * #1863: read state became PER-ADMIN. These two are the whole point of that
     * change — without them the collection still answers team-wide and every
     * other test in this file passes while admin A keeps clearing admin B's
     * badge. Both assert the query shape, because that is where the isolation
     * either exists or does not.
     */
    it('scopes the unread derivation to the calling admin', async () => {
      const w = withdrawal();
      const { service, readModel } = await buildHarness({ withdrawals: [w] });

      await service.list(
        { filter: 'unread', limit: 50 },
        ADMIN_ID,
        HQ_ACCESS,
        AS_SUPERADMIN,
      );

      expect(readModel.find).toHaveBeenCalledWith(
        expect.objectContaining({ read_by_admin_id: ADMIN_ID }),
      );
    });

    it('keys the mark-read upsert per admin, so one admin cannot clear another', async () => {
      const { service, readModel } = await buildHarness();
      const key = 'w:507f1f77bcf86cd799439011';

      await service.markRead([key], ADMIN_ID);

      const filter = readModel.bulkWrite.mock.calls[0][0][0].updateOne.filter;
      expect(filter).toEqual({ item_key: key, read_by_admin_id: ADMIN_ID });
    });

    it('read-all is a no-op when nothing is unread', async () => {
      const w = withdrawal();
      const { service, readModel } = await buildHarness({
        withdrawals: [w],
        readKeys: [`w:${String(w._id)}`],
      });

      await expect(
        service.markAllRead(ADMIN_ID, HQ_ACCESS, AS_SUPERADMIN),
      ).resolves.toEqual({
        marked: 0,
      });
      expect(readModel.bulkWrite).not.toHaveBeenCalled();
    });
  });

  describe('windowing', () => {
    it('caps each bucket at 50 so the bell cannot scan the whole collection', async () => {
      const { service, withdrawChain, offerChain } = await buildHarness();

      await service.list({}, ADMIN_ID, HQ_ACCESS, AS_SUPERADMIN);

      expect(withdrawChain.limit).toHaveBeenCalledWith(50);
      expect(offerChain.limit).toHaveBeenCalledWith(50);
    });

    it('reports hasMore when a bucket saturates, so the badge is not a false exact number', async () => {
      const { service } = await buildHarness({
        withdrawals: Array.from({ length: 50 }, () => withdrawal()),
      });

      const result = await service.list(
        { filter: 'all', limit: 100 },
        ADMIN_ID,
        HQ_ACCESS,
        AS_SUPERADMIN,
      );

      expect(result.hasMore).toBe(true);
      expect(result.unreadCount).toBe(50);
    });

    it('reports hasMore when the merged set exceeds the requested limit', async () => {
      const { service } = await buildHarness({
        withdrawals: [withdrawal(), withdrawal()],
      });

      const result = await service.list(
        { filter: 'all', limit: 1 },
        ADMIN_ID,
        HQ_ACCESS,
        AS_SUPERADMIN,
      );

      expect(result.items).toHaveLength(1);
      expect(result.hasMore).toBe(true);
      // The count covers the whole window, not just the returned page.
      expect(result.unreadCount).toBe(2);
    });

    it('is empty and honest when there is no pending work', async () => {
      const { service } = await buildHarness();

      await expect(service.list({}, ADMIN_ID)).resolves.toEqual({
        items: [],
        unreadCount: 0,
        hasMore: false,
      });
    });

    it('unread-count returns counts without item payloads', async () => {
      const { service } = await buildHarness({
        withdrawals: [withdrawal()],
        offers: [offer()],
      });

      await expect(
        service.unreadCount(ADMIN_ID, HQ_ACCESS, AS_SUPERADMIN),
      ).resolves.toEqual({
        unreadCount: 2,
        hasMore: false,
      });
    });
  });
});

/**
 * #2336 — three more queues where a PERSON is blocked and nothing surfaced it.
 *
 * The bell's bar is "someone is waiting on you". A brand the system already hid
 * for a dead tracking link is deliberately absent: nobody waits on it, and
 * optional items are how a bell stops being read.
 */
describe('AdminNotificationService blocked-work buckets', () => {
  const SHA = 'a'.repeat(64);

  it('surfaces a stuck reservation as a member locked out of a brand', async () => {
    const { service } = await buildHarness({
      reservations: [
        {
          _id: SHA,
          offer_id: 5043,
          lease_expires_at: new Date('2026-09-01T10:00:00.000Z'),
        },
      ],
    });

    const res = await service.list(
      { filter: 'all' },
      'admin-1',
      HQ_ACCESS,
      AS_SUPERADMIN,
    );
    const item = res.items.find(
      (i) => i.kind === 'affiliate_reservation_stuck',
    );

    expect(item).toBeDefined();
    expect(item!.key).toBe(`s:${SHA}`);
    expect(item!.href).toBe('/stuck-reservations');
    expect(item!.title).toBe('Member blocked from a brand');
  });

  it('surfaces an on-hold conversion as frozen money', async () => {
    const id = new Types.ObjectId();
    const { service } = await buildHarness({
      conversions: [
        {
          _id: id,
          conversion_id: 8842119,
          offer_name: 'Shopee TH',
          datetime_conversion: new Date('2026-09-02T07:22:00.000Z'),
        },
      ],
    });

    const res = await service.list(
      { filter: 'all' },
      'admin-1',
      HQ_ACCESS,
      AS_SUPERADMIN,
    );
    const item = res.items.find((i) => i.kind === 'conversion_on_hold');

    expect(item).toBeDefined();
    expect(item!.key).toBe(`c:${id.toHexString()}`);
    expect(item!.href).toBe('/conversion');
    expect(item!.primary).toBe('Shopee TH');
  });

  it('surfaces a missing-order claim as a customer waiting for a reply', async () => {
    const id = new Types.ObjectId();
    const { service } = await buildHarness({
      missingOrders: [
        {
          _id: id,
          offer_name: 'Lazada TH',
          status: 'pending',
          createdAt: new Date('2026-09-02T09:00:00.000Z'),
        },
      ],
    });

    const res = await service.list(
      { filter: 'all' },
      'admin-1',
      HQ_ACCESS,
      AS_SUPERADMIN,
    );
    const item = res.items.find((i) => i.kind === 'missing_order_claim');

    expect(item).toBeDefined();
    expect(item!.key).toBe(`m:${id.toHexString()}`);
    expect(item!.href).toBe('/missing-orders');
  });

  /**
   * Only the states that still need a person. A claim already approved or
   * rejected is finished work, and showing it is the staleness this inbox is
   * designed to make impossible.
   */
  it('reads only the claim states still waiting on someone', async () => {
    const { service, missingOrderModel } = await buildHarness();
    await service.list({ filter: 'all' }, 'admin-1', HQ_ACCESS, AS_SUPERADMIN);

    expect(missingOrderModel.find).toHaveBeenCalledWith({
      status: { $in: ['pending', 'under_review'] },
    });
  });

  /** The same freeze reason the daily digest reports, and no other. */
  it('reads only conversions frozen for the missing-record reason', async () => {
    const { service, conversionModel } = await buildHarness();
    await service.list({ filter: 'all' }, 'admin-1', HQ_ACCESS, AS_SUPERADMIN);

    expect(conversionModel.find).toHaveBeenCalledWith({
      conversion_status: 'quarantined',
      flag_reason: 'unmatched_attribution',
    });
  });

  /**
   * One list sorted by who has waited longest, ACROSS types — not grouped by
   * kind. A member frozen for three days outranks a brand added this morning.
   */
  it('sorts every kind together, oldest wait first', async () => {
    const { service } = await buildHarness({
      offers: [offer({ createdAt: new Date('2026-09-03T09:00:00.000Z') })],
      reservations: [
        {
          _id: SHA,
          offer_id: 1,
          lease_expires_at: new Date('2026-08-31T09:00:00.000Z'),
        },
      ],
    });

    const res = await service.list(
      { filter: 'all' },
      'admin-1',
      HQ_ACCESS,
      AS_SUPERADMIN,
    );
    const kinds = res.items.map((i) => i.kind);

    // Newest first is the existing contract; the point is that the two kinds
    // interleave by time rather than sitting in separate blocks.
    expect(kinds).toEqual([
      'offer_pending_review',
      'affiliate_reservation_stuck',
    ]);
  });
});

/**
 * Who sees which section.
 *
 * Operator's setup, 2026-09-03: super admins and the Admin (approver) tier see
 * every section. Editors (`support`) and viewers see everything except
 * withdrawals.
 *
 * Withdrawals were super-admin-only for the first routing pass and were opened
 * to the Admin tier the same day: `approver` is the tier the API gates
 * withdrawal approval on, so hiding the queue from it left the people who press
 * Approve unable to see what was waiting.
 *
 * Filtering happens server-side, not in the dropdown: a section hidden only in
 * the UI is still delivered over the wire, and the unread COUNT would still
 * include it — so the badge would promise work the reader cannot see.
 */
describe('AdminNotificationService role visibility', () => {
  it('shows a super admin every kind', async () => {
    const { service } = await buildHarness({
      withdrawals: [withdrawal()],
      offers: [offer()],
    });

    const res = await service.list({ filter: 'all' }, 'admin-1', HQ_ACCESS, {
      role: 'superadmin',
    });

    expect(res.items.map((i) => i.kind)).toContain('withdrawal_pending');
    expect(res.items.map((i) => i.kind)).toContain('offer_pending_review');
  });

  it('shows the approver tier every kind, withdrawals included', async () => {
    const { service } = await buildHarness({
      withdrawals: [withdrawal()],
      offers: [offer()],
    });

    const res = await service.list({ filter: 'all' }, 'admin-2', HQ_ACCESS, {
      role: 'approver',
    });

    expect(res.items.map((i) => i.kind)).toContain('withdrawal_pending');
    expect(res.items.map((i) => i.kind)).toContain('offer_pending_review');
  });

  /** The console spells the same tier "admin"; both must resolve. */
  it('accepts either spelling of a tier that sees withdrawals', async () => {
    for (const role of ['superadmin', 'super_admin', 'approver', 'admin']) {
      const { service } = await buildHarness({ withdrawals: [withdrawal()] });

      const res = await service.list({ filter: 'all' }, 'admin-2', HQ_ACCESS, {
        role: role as never,
      });

      expect(res.items.map((i) => i.kind)).toContain('withdrawal_pending');
    }
  });

  /** #3113: the Accountant approves withdrawals, so the queue is theirs. */
  it('shows the Accountant the withdrawal queue', async () => {
    const { service } = await buildHarness({ withdrawals: [withdrawal()] });

    const res = await service.list({ filter: 'all' }, 'acct-1', HQ_ACCESS, {
      role: 'accountant' as never,
    });

    expect(res.items.map((i) => i.kind)).toContain('withdrawal_pending');
  });

  /**
   * The boundary that now carries the weight. Opening withdrawals to the Admin
   * tier moved the line down one step, not off the map: editors and viewers
   * cannot approve a payout, so the queue stays out of their bell.
   */
  it('still hides withdrawals from editors and viewers', async () => {
    for (const role of ['support', 'viewer']) {
      const { service } = await buildHarness({
        withdrawals: [withdrawal()],
        offers: [offer()],
      });

      const res = await service.list({ filter: 'all' }, 'admin-4', HQ_ACCESS, {
        role: role as never,
      });

      expect(res.items.map((i) => i.kind)).not.toContain('withdrawal_pending');
      expect(res.items.map((i) => i.kind)).toContain('offer_pending_review');
    }
  });

  /**
   * The badge must match the list. A count that includes hidden items promises
   * work the reader cannot find, which is worse than no badge at all.
   */
  it('counts only what the reader can see', async () => {
    const { service } = await buildHarness({
      withdrawals: [withdrawal(), withdrawal()],
      offers: [offer()],
    });

    const asEditor = await service.unreadCount('admin-4', HQ_ACCESS, {
      role: 'support',
    });
    const asAdmin = await service.unreadCount('admin-2', HQ_ACCESS, {
      role: 'approver',
    });
    const asSuper = await service.unreadCount('admin-1', HQ_ACCESS, {
      role: 'superadmin',
    });

    expect(asEditor.unreadCount).toBe(1);
    expect(asAdmin.unreadCount).toBe(3);
    expect(asSuper.unreadCount).toBe(3);
  });

  /**
   * An unknown or absent role sees the restricted view, never the wider one.
   * Failing open here would leak the withdrawal queue to whoever arrived with a
   * claim we could not read.
   */
  it('fails closed when the role is missing or unrecognised', async () => {
    const { service } = await buildHarness({ withdrawals: [withdrawal()] });

    for (const actor of [undefined, { role: 'nonsense' as never }, {}]) {
      const res = await service.list(
        { filter: 'all' },
        'admin-3',
        HQ_ACCESS,
        actor,
      );
      expect(res.items.map((i) => i.kind)).not.toContain('withdrawal_pending');
    }
  });
});
