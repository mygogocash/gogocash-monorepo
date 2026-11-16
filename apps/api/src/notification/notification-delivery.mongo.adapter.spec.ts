import { Types } from 'mongoose';

import {
  MongoNotificationDeliveryAdapter,
  NOTIFICATION_DELIVERY_PORT_PROVIDER,
} from './notification-delivery.mongo.adapter';
import { NotificationDeliveryPort } from './notification-delivery.port';

/**
 * #6400 Part 4: what the delivery adapter sends, call for call, checked in CI
 * with no database. The real-MongoDB contract is
 * `notification-delivery.port.contract.mongo.spec.ts`.
 */
const USER = new Types.ObjectId();
const FILTER = { user_id: USER, channel: 'in_app', status: { $ne: 'failed' } };

function findChain(rows: unknown) {
  const calls: string[] = [];
  const chain = {
    sort: jest.fn(() => (calls.push('sort'), chain)),
    skip: jest.fn(() => (calls.push('skip'), chain)),
    limit: jest.fn(() => (calls.push('limit'), chain)),
    lean: jest.fn(() => (calls.push('lean'), Promise.resolve(rows))),
  };
  return { chain, calls };
}

describe('MongoNotificationDeliveryAdapter queries', () => {
  it('countVisible: countDocuments of the member, the channel and every status but failed, and the count as it came', async () => {
    const model = { countDocuments: jest.fn(async () => 7) };

    const answer = await new MongoNotificationDeliveryAdapter(
      model as never,
    ).countVisible(USER, 'in_app');

    expect(model.countDocuments).toHaveBeenCalledTimes(1);
    expect(model.countDocuments).toHaveBeenCalledWith(FILTER);
    expect(answer).toBe(7);
  });

  it('findVisiblePage: find on the same filter, sort createdAt -1, skip, limit, lean, in that order, and the rows as they came', async () => {
    const rows = [{ _id: new Types.ObjectId() }];
    const { chain, calls } = findChain(rows);
    const model = { find: jest.fn(() => chain) };

    const answer = await new MongoNotificationDeliveryAdapter(
      model as never,
    ).findVisiblePage(USER, 'in_app', { skip: 40, limit: 20 });

    expect(model.find).toHaveBeenCalledWith(FILTER);
    expect(chain.sort).toHaveBeenCalledWith({ createdAt: -1 });
    expect(chain.skip).toHaveBeenCalledWith(40);
    expect(chain.limit).toHaveBeenCalledWith(20);
    expect(calls).toEqual(['sort', 'skip', 'limit', 'lean']);
    expect(answer).toBe(rows);
  });

  it('adds no projection and no tie-breaker: sort is exactly createdAt', async () => {
    const { chain } = findChain([]);
    const model = { find: jest.fn(() => chain) };

    await new MongoNotificationDeliveryAdapter(model as never).findVisiblePage(
      USER,
      'in_app',
      { skip: 0, limit: 1 },
    );

    expect(Object.keys(chain)).not.toContain('select');
    expect(chain.sort.mock.calls).toEqual([[{ createdAt: -1 }]]);
  });

  it('lets a store failure out of both methods', async () => {
    const failure = new Error('store down');
    const model = {
      countDocuments: jest.fn(async () => {
        throw failure;
      }),
      find: jest.fn(() => ({
        sort: () => ({
          skip: () => ({
            limit: () => ({ lean: () => Promise.reject(failure) }),
          }),
        }),
      })),
    };
    const adapter = new MongoNotificationDeliveryAdapter(model as never);

    await expect(adapter.countVisible(USER, 'in_app')).rejects.toBe(failure);
    await expect(
      adapter.findVisiblePage(USER, 'in_app', { skip: 0, limit: 1 }),
    ).rejects.toBe(failure);
  });

  it('is provided as the port', () => {
    expect(NOTIFICATION_DELIVERY_PORT_PROVIDER).toEqual({
      provide: NotificationDeliveryPort,
      useClass: MongoNotificationDeliveryAdapter,
    });
  });
});
