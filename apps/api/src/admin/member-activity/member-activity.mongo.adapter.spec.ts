import { Types } from 'mongoose';

import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { MongoMemberActivityAdapter } from './member-activity.mongo.adapter';
import { MemberActivityService } from './member-activity.service';
import { MongoMemberMessagesAdapter } from './member-messages.mongo.adapter';
import { MEMBER_MESSAGES_MAX_TIME_MS } from './member-messages.port';
import { MemberMessagesService } from './member-messages.service';
import {
  fakeMemberActivityStore,
  type FakeMemberActivityModel,
  type FakeMemberActivityStore,
} from './testing/fake-member-activity-store';

/**
 * #6402 Part 7: what the two adapters send, read off the in-memory models in
 * CI (the recorded specs pin the same commands byte for byte on a real
 * replica set): each read's model method, its arguments and the query methods
 * chained on it, and what happens when a read cannot even be built. The
 * filters' meaning is the shared contract's.
 */
const MEMBER = new Types.ObjectId('a70100000000000000000001');
const MEMBER_HEX = MEMBER.toHexString();
const MCB_HEX = 'a70900000000000000000001';

const activityOn = (store: FakeMemberActivityStore) =>
  new MongoMemberActivityAdapter(
    store.users as never,
    store.myCashback as never,
    store.withdraws as never,
    store.conversions as never,
    store.adjustments as never,
    store.points as never,
    store.feeRates as never,
  );

/** The method and chained query methods of each call, in order. */
const shapes = (model: FakeMemberActivityModel) =>
  model.calls.map((call) => [call.method, call.args.length, ...call.chain]);

const ask = (
  type: Parameters<MongoMemberActivityAdapter['countEvents']>[0]['type'],
) => ({
  type,
  memberId: MEMBER_HEX,
  search: '',
  countrySet: 'all' as const,
});

describe('MongoMemberActivityAdapter and MongoMemberMessagesAdapter: the calls they send (#6402 Part 7)', () => {
  it('reads a MyCashback account by an ObjectId of its id, its id alone, lean', async () => {
    const store = fakeMemberActivityStore();
    await activityOn(store).findMyCashbackAccount(MCB_HEX);
    expect(shapes(store.myCashback)).toEqual([
      ['findById', 1, ['select', '_id'], ['lean', true], ['exec', true]],
    ]);
    const [id] = store.myCashback.calls[0].args as [Types.ObjectId];
    expect(id).toBeInstanceOf(Types.ObjectId);
    expect(id.toHexString()).toBe(MCB_HEX);
  });

  it('reads the fee rate with findOne and no argument at all, lean', async () => {
    const store = fakeMemberActivityStore();
    await activityOn(store).firstFeeRate();
    expect(shapes(store.feeRates)).toEqual([
      ['findOne', 0, ['lean', true], ['exec', true]],
    ]);
  });

  it.each([
    [
      'withdrawal_approved',
      'withdraws',
      'status amount_total amount_net currency createdAt updatedAt approved_at paid_at returned_at',
      { approved_at: -1, _id: -1 },
    ],
    [
      'wallet_debit',
      'adjustments',
      'type amount currency reason createdAt partner_reversal.kind partner_reversal.subject',
      { createdAt: -1, _id: -1 },
    ],
    [
      'points_removed',
      'points',
      'type point action createdAt',
      { createdAt: -1, _id: -1 },
    ],
    ['invite_joined', 'users', 'createdAt', { createdAt: -1, _id: -1 }],
  ] as const)(
    'reads %s with one find, its fields, its time then id newest first, the limit, lean; and counts with one argument',
    async (type, collection, fields, sort) => {
      const store = fakeMemberActivityStore();
      const adapter = activityOn(store);
      await adapter.eventRows(ask(type), 7, null);
      await adapter.countEvents(ask(type));
      expect(shapes(store[collection])).toEqual([
        [
          'find',
          1,
          ['select', fields],
          ['sort', sort],
          ['limit', 7],
          ['lean', true],
          ['exec', true],
        ],
        ['countDocuments', 1, ['exec', true]],
      ]);
      expect(Object.keys(store[collection].calls[1].args[0] as object)).toEqual(
        Object.keys(store[collection].calls[0].args[0] as object),
      );
    },
  );

  it('reads purchases with one aggregate and no options, its stages in order', async () => {
    const store = fakeMemberActivityStore();
    const adapter = activityOn(store);
    await adapter.eventRows(ask('cashback_tracked'), 5, {
      system: 10,
      max_cap: 400,
    });
    await adapter.eventRows(ask('cashback_tracked'), 5, null);
    await adapter.countEvents(ask('cashback_tracked'));
    expect(shapes(store.conversions)).toEqual([
      ['aggregate', 1, ['exec', true]],
      ['aggregate', 1, ['exec', true]],
      ['countDocuments', 1, ['exec', true]],
    ]);
    const [withFee, withoutFee] = store.conversions.calls
      .slice(0, 2)
      .map((call) =>
        (call.args[0] as object[]).map((stage) => Object.keys(stage)[0]),
      );
    expect(withFee).toEqual([
      '$match',
      '$sort',
      '$limit',
      '$lookup',
      '$unwind',
      '$addFields',
      '$addFields',
      '$project',
    ]);
    expect(withoutFee).toEqual(['$match', '$sort', '$limit', '$project']);
  });

  it('reads a page of messages with every bound and a time limit, and counts with the same time limit', async () => {
    const store = fakeMemberActivityStore();
    const adapter = new MongoMemberMessagesAdapter(store.deliveries as never);
    await adapter.messageRows({
      memberId: MEMBER_HEX,
      channel: null,
      page: 3,
      limit: 4,
    });
    await adapter.countMessages({ memberId: MEMBER_HEX, channel: 'push' });
    expect(MEMBER_MESSAGES_MAX_TIME_MS).toBe(5_000);
    expect(shapes(store.deliveries)).toEqual([
      [
        'find',
        1,
        [
          'select',
          'event_key channel status provider_error_kind provider_message_id provider_outcome sent_at createdAt',
        ],
        ['sort', { createdAt: -1, _id: -1 }],
        ['skip', 8],
        ['limit', 4],
        ['maxTimeMS', 5_000],
        ['lean', true],
        ['exec', true],
      ],
      ['countDocuments', 1, ['maxTimeMS', 5_000], ['exec', true]],
    ]);
    expect(Object.keys(store.deliveries.calls[0].args[0] as object)).toEqual([
      'user_id',
      'channel',
    ]);
  });
});

describe('a read that cannot even be built (#6402 Part 7)', () => {
  const services = (store: FakeMemberActivityStore) => {
    const messages = new MemberMessagesService(
      new MongoMemberMessagesAdapter(store.deliveries as never),
    );
    const users = {
      findActivityMemberById: async (id: string) =>
        id === MEMBER_HEX ? { _id: MEMBER_HEX, market: 'TH' } : null,
      findActivityMemberByMyCashbackId: async () => null,
    };
    const timeline = new MemberActivityService(
      activityOn(store),
      {
        activityEventsForMember: async () => ({ rows: [], total: 0 }),
      } as never,
      {} as never,
      messages,
      users as never,
    );
    return { timeline, messages };
  };

  it('throws at once from the messages page read, so the count is never sent, and the page rejects', async () => {
    const store = fakeMemberActivityStore();
    store.deliveries.throwAtBuild = 'find';
    const adapter = new MongoMemberMessagesAdapter(store.deliveries as never);
    let outcome = 'returned';
    let returned: unknown;
    try {
      returned = adapter.messageRows({
        memberId: MEMBER_HEX,
        channel: null,
        page: 1,
        limit: 5,
      });
    } catch (error) {
      outcome = String(error);
    }
    // A read that returned a promise instead must not crash the worker.
    await Promise.resolve(returned).catch(() => undefined);
    expect(outcome).toBe('Error: NotificationDelivery.find could not be built');
    await expect(
      services(store).messages.pageForMember(MEMBER, {}),
    ).rejects.toThrow('NotificationDelivery.find could not be built');
    expect(store.deliveries.calls.map((call) => call.method)).toEqual([]);
  });

  it('rejects the messages page when its count cannot be built, after the page read was sent', async () => {
    const store = fakeMemberActivityStore();
    store.deliveries.throwAtBuild = 'countDocuments';
    await expect(
      services(store).messages.pageForMember(MEMBER, {}),
    ).rejects.toThrow('NotificationDelivery.countDocuments could not be built');
    expect(store.deliveries.calls.map((call) => call.method)).toEqual(['find']);
  });

  it.each([
    ['feeRates', 'findOne'],
    ['conversions', 'aggregate'],
    ['conversions', 'countDocuments'],
    ['withdraws', 'find'],
    ['withdraws', 'countDocuments'],
    ['adjustments', 'find'],
    ['points', 'countDocuments'],
    ['users', 'find'],
    ['users', 'countDocuments'],
  ] as const)(
    'rejects the timeline when %s.%s cannot be built, never answering an empty page',
    async (collection, method) => {
      const store = fakeMemberActivityStore();
      store[collection].throwAtBuild = method;
      await expect(
        services(store).timeline.list(MEMBER_HEX, {}, HQ_ACCESS),
      ).rejects.toThrow(`could not be built`);
    },
  );

  it("rejects the read (it does not throw at once) and still sends the count, as the service's own async read did", async () => {
    const store = fakeMemberActivityStore();
    store.withdraws.throwAtBuild = 'find';
    const adapter = activityOn(store);
    const rows = adapter.eventRows(ask('withdrawal_paid'), 5, null);
    const count = adapter.countEvents(ask('withdrawal_paid'));
    await expect(rows).rejects.toThrow('Withdraw.find could not be built');
    await expect(count).resolves.toBe(0);
    expect(store.withdraws.calls.map((call) => call.method)).toEqual([
      'countDocuments',
    ]);
  });

  it('rejects the timeline when the MyCashback account read cannot be built', async () => {
    const store = fakeMemberActivityStore();
    store.myCashback.throwAtBuild = 'findById';
    await expect(
      services(store).timeline.list(MCB_HEX, {}, HQ_ACCESS),
    ).rejects.toThrow('UserMyCashback.findById could not be built');
  });
});
