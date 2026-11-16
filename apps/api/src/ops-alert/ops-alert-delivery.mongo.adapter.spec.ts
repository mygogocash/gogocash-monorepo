import {
  MongoOpsAlertDeliveryAdapter,
  OPS_ALERT_DELIVERY_PORT_PROVIDER,
} from './ops-alert-delivery.mongo.adapter';
import { OpsAlertDeliveryPort } from './ops-alert-delivery.port';

/**
 * #6400 Part 6: what the adapter sends for the 30-day count reads, checked
 * with no database: the pipeline stage for stage, the option, and the index
 * listing.
 */
const FROM = new Date('2026-10-16T17:00:00.000Z');
const TO = new Date('2026-11-15T05:00:00.000Z');
const QUERY = {
  keys: ['withdrawal.paid', 'security.new_sign_in'],
  channels: ['email', 'push'],
  from: FROM,
  to: TO,
};
const PIPELINE = [
  {
    $match: {
      event_key: { $in: ['withdrawal.paid', 'security.new_sign_in'] },
      channel: { $in: ['email', 'push'] },
      createdAt: { $gte: FROM, $lt: TO },
    },
  },
  {
    $group: {
      _id: {
        event_key: '$event_key',
        channel: '$channel',
        status: '$status',
        kind: '$provider_error_kind',
      },
      count: { $sum: 1 },
      last_sent_at: { $max: '$sent_at' },
    },
  },
];
const GROUPS = [
  {
    _id: { event_key: 'withdrawal.paid', channel: 'email', status: 'sent' },
    count: 2,
  },
];

function aggregateModel(rows: unknown) {
  const option = jest.fn().mockResolvedValue(rows);
  return { model: { aggregate: jest.fn(() => ({ option })) }, option };
}

describe('MongoOpsAlertDeliveryAdapter count reads', () => {
  it('outcomeCountsByAlert: aggregate of exactly the match and group stages, with the maxTimeMS, and the groups as they came', async () => {
    const { model, option } = aggregateModel(GROUPS);

    const answer = await new MongoOpsAlertDeliveryAdapter(
      model as never,
    ).outcomeCountsByAlert(QUERY, {
      maxTimeMS: 10_000,
    });

    expect(model.aggregate).toHaveBeenCalledTimes(1);
    expect(model.aggregate).toHaveBeenCalledWith(PIPELINE);
    expect(option).toHaveBeenCalledWith({ maxTimeMS: 10_000 });
    expect(answer).toBe(GROUPS);
  });

  it('outcomeCountsByAlert: an empty answer is an empty array, a failure throws', async () => {
    const none = aggregateModel([]);
    await expect(
      new MongoOpsAlertDeliveryAdapter(
        none.model as never,
      ).outcomeCountsByAlert(QUERY, { maxTimeMS: 1 }),
    ).resolves.toEqual([]);

    const down = {
      aggregate: jest.fn(() => ({
        option: jest.fn().mockRejectedValue(new Error('socket')),
      })),
    };
    await expect(
      new MongoOpsAlertDeliveryAdapter(down as never).outcomeCountsByAlert(
        QUERY,
        { maxTimeMS: 1 },
      ),
    ).rejects.toThrow('socket');
  });

  it('countIndexReady: lists the collection indexes and answers whether the count index is among them', async () => {
    const indexes = jest
      .fn()
      .mockResolvedValueOnce([
        { name: '_id_', key: { _id: 1 } },
        {
          name: 'event_key_1_createdAt_-1',
          key: { event_key: 1, createdAt: -1 },
        },
      ])
      .mockResolvedValueOnce([{ name: '_id_', key: { _id: 1 } }])
      .mockRejectedValueOnce(Object.assign(new Error('ns'), { code: 26 }))
      .mockRejectedValueOnce(new Error('socket'));
    const port = new MongoOpsAlertDeliveryAdapter({
      collection: { indexes },
    } as never);

    await expect(port.countIndexReady()).resolves.toBe(true);
    await expect(port.countIndexReady()).resolves.toBe(false);
    await expect(port.countIndexReady()).resolves.toBe(false);
    await expect(port.countIndexReady()).rejects.toThrow('socket');
  });
});

describe('MongoOpsAlertDeliveryAdapter provider', () => {
  it('binds the port to this adapter', () => {
    expect(OPS_ALERT_DELIVERY_PORT_PROVIDER).toEqual({
      provide: OpsAlertDeliveryPort,
      useClass: MongoOpsAlertDeliveryAdapter,
    });
  });
});
