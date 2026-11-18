import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  TRACKING_TEST_ORDERS_MAX_LIMIT,
  TrackingTestOrdersService,
  toTrackingTestOrderView,
} from './tracking-test-orders.service';
import { MongoTrackingTestOrdersAdapter } from './tracking-test-orders.mongo.adapter';

const ACTOR = { id: 'admin-1', label: 'ops' };
const NOW = new Date('2026-10-29T03:00:00.000Z');

function harness(rows: Record<string, unknown>[] = []) {
  const calls: Record<string, unknown> = {};
  const chain = {
    sort: (s: unknown) => ((calls.sort = s), chain),
    limit: (n: number) => ((calls.limit = n), chain),
    maxTimeMS: (ms: number) => ((calls.maxTimeMS = ms), chain),
    lean: () => chain,
    exec: async () => rows,
  };
  const model = {
    find: jest.fn((filter: unknown) => ((calls.filter = filter), chain)),
    create: jest.fn(async (doc: Record<string, unknown>) => ({
      toObject: () => ({ _id: new Types.ObjectId(), ...doc }),
    })),
    findOneAndUpdate: jest.fn(),
  };
  return {
    calls,
    model,
    service: new TrackingTestOrdersService(
      new MongoTrackingTestOrdersAdapter(model as never),
    ),
  };
}

describe('TrackingTestOrdersService (#3133 B4)', () => {
  it('lists newest first, capped and time-limited', async () => {
    const { service, calls } = harness();
    await service.list(500);
    expect(calls).toMatchObject({
      filter: {},
      sort: { tested_at: -1, _id: -1 },
      limit: TRACKING_TEST_ORDERS_MAX_LIMIT,
      maxTimeMS: 3_000,
    });
    await service.list(undefined);
    expect(calls.limit).toBe(100);
    await service.list(25);
    expect(calls.limit).toBe(25);
  });

  it('reads the default cap of 100 for a zero or negative limit, since MongoDB reads limit 0 as no limit', async () => {
    const { service, calls } = harness();
    for (const limit of [0, -5]) {
      await service.list(limit);
      expect(calls.limit).toBe(100);
    }
  });

  it('records a test purchase with who recorded it, trimmed, waiting by default', async () => {
    const { service, model } = harness();
    const view = await service.record(
      {
        tested_at: '2026-10-28T09:15:00.000Z',
        platform: 'android',
        app_version: ' 1.0.12 (131) ',
        device: '  ',
        shop_name: ' Shopee TH ',
        order_number: ' 241028ABCD ',
      } as never,
      ACTOR,
      NOW,
    );
    expect(model.create).toHaveBeenCalledWith({
      tested_at: new Date('2026-10-28T09:15:00.000Z'),
      platform: 'android',
      app_version: '1.0.12 (131)',
      shop_name: 'Shopee TH',
      result: 'waiting',
      order_number: '241028ABCD',
      recorded_by_id: 'admin-1',
      recorded_by_label: 'ops',
    });
    expect(view).toMatchObject({
      platform: 'android',
      shop_name: 'Shopee TH',
      result: 'waiting',
      recorded_by: 'ops',
    });
    expect(view).not.toHaveProperty('device');
  });

  it('stores the offer id and the result a test order is recorded with', async () => {
    const { service, model } = harness();
    const view = await service.record(
      {
        tested_at: '2026-10-28T09:15:00.000Z',
        platform: 'ios',
        app_version: '1.0.12 (49)',
        shop_name: 'Lazada TH',
        offer_id: 520,
        result: 'tracked',
      } as never,
      ACTOR,
      NOW,
    );
    expect(model.create).toHaveBeenCalledWith(
      expect.objectContaining({ offer_id: 520, result: 'tracked' }),
    );
    expect(view).toMatchObject({ offer_id: 520, result: 'tracked' });
  });

  it('refuses a test date in the future, before 2026 or unreadable, and stores nothing', async () => {
    const { service, model } = harness();
    for (const tested_at of [
      '2026-10-31T03:00:00.000Z',
      '2025-12-31T23:59:00.000Z',
      'soon',
    ]) {
      await expect(
        service.record(
          {
            tested_at,
            platform: 'ios',
            app_version: '1.0.12',
            shop_name: 'Lazada TH',
          } as never,
          ACTOR,
          NOW,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(model.create).not.toHaveBeenCalled();
  });

  it('refuses a shop that is blank once trimmed', async () => {
    const { service, model } = harness();
    await expect(
      service.record(
        {
          tested_at: '2026-10-28T09:15:00.000Z',
          platform: 'ios',
          app_version: '1.0.12',
          shop_name: '   ',
        } as never,
        ACTOR,
        NOW,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(model.create).not.toHaveBeenCalled();
  });

  it('sets the result with who set it and when', async () => {
    const id = new Types.ObjectId();
    const { service, model } = harness();
    model.findOneAndUpdate.mockReturnValue({
      lean: () => ({
        exec: async () => ({
          _id: id,
          tested_at: new Date('2026-10-28T09:15:00.000Z'),
          platform: 'ios',
          app_version: '1.0.12',
          shop_name: 'Lazada TH',
          result: 'tracked',
          conversion_id: '763322654',
          recorded_by_id: 'admin-9',
          recorded_by_label: 'tester',
          result_updated_at: NOW,
          result_updated_by_id: 'admin-1',
          result_updated_by_label: 'ops',
        }),
      }),
    });
    const view = await service.updateResult(
      id.toHexString(),
      { result: 'tracked', conversion_id: ' 763322654 ' } as never,
      ACTOR,
      NOW,
    );
    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: id },
      {
        $set: {
          result: 'tracked',
          result_updated_at: NOW,
          result_updated_by_id: 'admin-1',
          result_updated_by_label: 'ops',
          conversion_id: '763322654',
        },
      },
      { returnDocument: 'after', runValidators: true },
    );
    expect(view).toMatchObject({
      result: 'tracked',
      conversion_id: '763322654',
      recorded_by: 'tester',
      result_updated_by: 'ops',
      result_updated_at: NOW.toISOString(),
    });
  });

  it('clears the partner record link on a null, and still sets the result', async () => {
    const id = new Types.ObjectId();
    const { service, model } = harness();
    model.findOneAndUpdate.mockReturnValue({
      lean: () => ({
        exec: async () => ({
          _id: id,
          tested_at: new Date('2026-10-28T09:15:00.000Z'),
          platform: 'ios',
          app_version: '1.0.12',
          shop_name: 'Lazada TH',
          result: 'tracked',
          recorded_by_id: 'admin-9',
          recorded_by_label: 'tester',
          result_updated_at: NOW,
          result_updated_by_id: 'admin-1',
          result_updated_by_label: 'ops',
        }),
      }),
    });
    const view = await service.updateResult(
      id.toHexString(),
      { result: 'tracked', conversion_id: null } as never,
      ACTOR,
      NOW,
    );
    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: id },
      {
        $set: {
          result: 'tracked',
          result_updated_at: NOW,
          result_updated_by_id: 'admin-1',
          result_updated_by_label: 'ops',
        },
        $unset: { conversion_id: '' },
      },
      { returnDocument: 'after', runValidators: true },
    );
    expect(view).toMatchObject({ result: 'tracked' });
    expect(view).not.toHaveProperty('conversion_id');
  });

  it('leaves the partner record link alone when the body has no conversion_id key', async () => {
    const id = new Types.ObjectId();
    const { service, model } = harness();
    model.findOneAndUpdate.mockReturnValue({
      lean: () => ({
        exec: async () => ({
          _id: id,
          tested_at: new Date('2026-10-28T09:15:00.000Z'),
          platform: 'ios',
          app_version: '1.0.12',
          shop_name: 'Lazada TH',
          result: 'not_tracked',
          conversion_id: '763322654',
          recorded_by_id: 'admin-9',
          recorded_by_label: 'tester',
        }),
      }),
    });
    const view = await service.updateResult(
      id.toHexString(),
      { result: 'not_tracked' } as never,
      ACTOR,
      NOW,
    );
    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: id },
      {
        $set: {
          result: 'not_tracked',
          result_updated_at: NOW,
          result_updated_by_id: 'admin-1',
          result_updated_by_label: 'ops',
        },
      },
      { returnDocument: 'after', runValidators: true },
    );
    expect(view.conversion_id).toBe('763322654');
  });

  it('refuses a malformed id or result, and answers 404 for an unknown id', async () => {
    const { service, model } = harness();
    await expect(
      service.updateResult(
        'not-an-id',
        { result: 'tracked' } as never,
        ACTOR,
        NOW,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.updateResult(
        new Types.ObjectId().toHexString(),
        { result: 'done' } as never,
        ACTOR,
        NOW,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    model.findOneAndUpdate.mockReturnValue({
      lean: () => ({ exec: async () => null }),
    });
    await expect(
      service.updateResult(
        new Types.ObjectId().toHexString(),
        { result: 'tracked' } as never,
        ACTOR,
        NOW,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('shows who recorded a row by name, never by admin id', () => {
    const view = toTrackingTestOrderView({
      _id: new Types.ObjectId(),
      tested_at: new Date('2026-10-28T09:15:00.000Z'),
      platform: 'android',
      app_version: '1.0.12',
      shop_name: 'Shopee TH',
      result: 'waiting',
      recorded_by_id: 'admin-secret-id',
      recorded_by_label: 'ops',
    });
    expect(view.recorded_by).toBe('ops');
    expect(JSON.stringify(view)).not.toContain('admin-secret-id');
  });
});
