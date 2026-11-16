import { MongoExpoPushReceiptAdapter } from './expo-push-receipt.mongo.adapter';
import { MongoPushDeviceAdapter } from './push-device.mongo.adapter';
import { Types } from 'mongoose';

import type { ExpoPushAdapter } from './expo-push.adapter';
import {
  EXPO_RECEIPT_MAX_ATTEMPTS,
  ExpoReceiptReconcilerService,
  expoReceiptBackoffMs,
} from './expo-receipt-reconciler.service';
import type { PushSendResult, PushTarget } from './push-transport';

const NOW = new Date('2026-08-30T10:00:00.000Z');
const DEVICE_ID = new Types.ObjectId();

function target(): PushTarget {
  return {
    deviceId: String(DEVICE_ID),
    transport: 'expo',
    token: 'ExponentPushToken[synthetic-never-persisted]',
    locale: 'en',
  };
}

function sent(): PushSendResult {
  return {
    deviceId: String(DEVICE_ID),
    transport: 'expo',
    outcome: 'sent',
    receiptId: 'receipt-synthetic-1',
  };
}

function harness(
  options: {
    leased?: Record<string, unknown> | null;
    outcomes?: Array<Record<string, unknown>>;
    indexError?: Error;
  } = {},
) {
  const writes: Record<string, unknown>[] = [];
  const receiptModel = {
    createIndexes: jest.fn(() =>
      options.indexError
        ? Promise.reject(options.indexError)
        : Promise.resolve([]),
    ),
    bulkWrite: jest.fn((operations: Array<Record<string, unknown>>) => {
      writes.push(...operations);
      return Promise.resolve({ upsertedCount: operations.length });
    }),
    findOneAndUpdate: jest
      .fn()
      .mockResolvedValueOnce(
        options.leased === undefined || options.leased === null
          ? null
          : { ...options.leased, toObject: () => ({ ...options.leased }) },
      )
      .mockResolvedValue(null),
    updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    deleteMany: jest.fn().mockResolvedValue({ deletedCount: 0 }),
  };
  const deviceModel = {
    deleteOne: jest.fn().mockResolvedValue({ deletedCount: 1 }),
  };
  const readReceipts = jest.fn().mockResolvedValue(options.outcomes ?? []);
  const adapter = { readReceipts } as unknown as ExpoPushAdapter;
  return {
    service: new ExpoReceiptReconcilerService(
      new MongoExpoPushReceiptAdapter(receiptModel as never),
      new MongoPushDeviceAdapter(deviceModel as never),
      adapter,
    ),
    receiptModel,
    deviceModel,
    readReceipts,
    writes,
  };
}

describe('ExpoReceiptReconcilerService.recordTickets', () => {
  it('persists only the receipt id and device reference, never the token or payload', async () => {
    const h = harness();

    await expect(
      h.service.recordTickets([target()], [sent()], NOW),
    ).resolves.toBe(1);

    expect(h.writes).toHaveLength(1);
    const serialized = JSON.stringify(h.writes[0]);
    expect(serialized).toContain('receipt-synthetic-1');
    expect(serialized).toContain(String(DEVICE_ID));
    expect(serialized).not.toContain('ExponentPushToken');
    expect(serialized).not.toContain('title');
    expect(serialized).not.toContain('body');
  });

  it('fails closed before send when the unique receipt index is unavailable', async () => {
    const h = harness({ indexError: new Error('index conflict') });

    await expect(h.service.prepareForSend()).resolves.toBe(false);
  });
});

describe('ExpoReceiptReconcilerService.scheduledReconcile', () => {
  afterEach(() => {
    delete process.env.CRON_ENABLED;
    delete process.env.PUSH_ENABLED;
  });

  it('rechecks PUSH_ENABLED and CRON_ENABLED before touching receipt rows', async () => {
    const disabled = harness();
    process.env.CRON_ENABLED = 'true';
    await disabled.service.scheduledReconcile();
    expect(disabled.receiptModel.findOneAndUpdate).not.toHaveBeenCalled();

    const notOwner = harness();
    process.env.PUSH_ENABLED = '1';
    process.env.CRON_ENABLED = 'false';
    await notOwner.service.scheduledReconcile();
    expect(notOwner.receiptModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('releases a lease without burning an attempt when PUSH_ENABLED is pulled mid-tick', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.PUSH_ENABLED = '1';
    const leased = {
      _id: new Types.ObjectId(),
      receipt_id: 'receipt-synthetic-1',
      device_id: DEVICE_ID,
      attempts: 4,
    };
    const h = harness();
    h.receiptModel.findOneAndUpdate.mockReset();
    h.receiptModel.findOneAndUpdate
      .mockImplementationOnce(async () => {
        delete process.env.PUSH_ENABLED;
        return { ...leased, toObject: () => ({ ...leased }) };
      })
      .mockResolvedValueOnce(null);

    await h.service.scheduledReconcile(NOW);

    expect(h.readReceipts).not.toHaveBeenCalled();
    expect(h.receiptModel.updateOne).toHaveBeenCalledWith(
      { _id: leased._id, lease_token: expect.any(String) },
      {
        $set: { status: 'retryable' },
        $inc: { attempts: -1 },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
  });

  it('releases every mid-tick lease even when one undo write fails', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.PUSH_ENABLED = '1';
    const first = {
      _id: new Types.ObjectId(),
      receipt_id: 'receipt-synthetic-1',
      device_id: DEVICE_ID,
      attempts: 2,
    };
    const second = {
      _id: new Types.ObjectId(),
      receipt_id: 'receipt-synthetic-2',
      device_id: DEVICE_ID,
      attempts: 2,
    };
    const h = harness();
    h.receiptModel.findOneAndUpdate.mockReset();
    h.receiptModel.findOneAndUpdate
      .mockImplementationOnce(async () => ({
        ...first,
        toObject: () => ({ ...first }),
      }))
      .mockImplementationOnce(async () => {
        delete process.env.PUSH_ENABLED;
        return { ...second, toObject: () => ({ ...second }) };
      })
      .mockResolvedValue(null);
    h.receiptModel.updateOne
      .mockRejectedValueOnce(new Error('mongo'))
      .mockResolvedValue({ modifiedCount: 1 });

    await h.service.scheduledReconcile(NOW);

    expect(h.readReceipts).not.toHaveBeenCalled();
    expect(h.receiptModel.updateOne).toHaveBeenCalledTimes(2);
  });

  it('prunes DeviceNotRegistered receipts and completes their evidence row', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.PUSH_ENABLED = '1';
    const receiptId = 'receipt-synthetic-1';
    const h = harness({
      leased: {
        _id: new Types.ObjectId(),
        receipt_id: receiptId,
        device_id: DEVICE_ID,
        attempts: 1,
        lease_token: 'ignored-by-service',
      },
      outcomes: [
        {
          receiptId,
          outcome: 'prune',
          reason: 'DeviceNotRegistered',
        },
      ],
    });

    await h.service.scheduledReconcile(NOW);

    expect(h.readReceipts).toHaveBeenCalledWith([receiptId]);
    expect(h.deviceModel.deleteOne).toHaveBeenCalledWith({ _id: DEVICE_ID });
    expect(h.receiptModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: expect.anything() }),
      expect.objectContaining({
        $set: expect.objectContaining({
          status: 'completed',
          error_class: 'DeviceNotRegistered',
        }),
      }),
    );
  });

  it('retries missing/transient receipts with bounded backoff', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.PUSH_ENABLED = '1';
    const h = harness({
      leased: {
        _id: new Types.ObjectId(),
        receipt_id: 'receipt-synthetic-1',
        device_id: DEVICE_ID,
        attempts: 2,
      },
    });

    await h.service.scheduledReconcile(NOW);

    expect(h.receiptModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        $set: expect.objectContaining({
          status: 'retryable',
          error_class: 'receipt_unavailable',
          available_at: new Date(NOW.getTime() + expoReceiptBackoffMs(2)),
        }),
      }),
    );
  });

  it('quarantines exhausted receipt lookups with coarse evidence', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.PUSH_ENABLED = '1';
    const h = harness({
      leased: {
        _id: new Types.ObjectId(),
        receipt_id: 'receipt-synthetic-1',
        device_id: DEVICE_ID,
        attempts: EXPO_RECEIPT_MAX_ATTEMPTS,
      },
    });

    await h.service.scheduledReconcile(NOW);

    expect(h.receiptModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        $set: expect.objectContaining({
          status: 'quarantined',
          error_class: 'receipt_unavailable',
        }),
      }),
    );
  });
});
