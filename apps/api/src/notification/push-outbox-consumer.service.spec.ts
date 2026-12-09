import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoPushDeviceAdapter } from './push-device.mongo.adapter';
import type { PushDispatcherService } from './push-dispatcher.service';
import {
  PUSH_RETRY_MAX_ATTEMPTS,
  PushOutboxConsumerService,
  pushRetryBackoffMs,
} from './push-outbox-consumer.service';
import { MongoPushOutboxAdapter } from './push-outbox.mongo.adapter';
import type { PushSendResult } from './push-transport';

const NOW = new Date('2026-08-30T09:00:00.000Z');

type Row = {
  _id: Types.ObjectId;
  device_id: Types.ObjectId;
  transport: 'expo' | 'web';
  payload: Record<string, unknown>;
  locale: string;
  attempts: number;
};

function row(overrides: Partial<Row> = {}): Row {
  return {
    _id: new Types.ObjectId(),
    device_id: new Types.ObjectId(),
    transport: 'expo',
    payload: { title: 'Paid', body: 'Your withdrawal was paid.' },
    locale: 'th',
    attempts: 1,
    ...overrides,
  };
}

// The model hands back a hydrated document, which the adapter turns plain with
// `toObject`: the stand-in row has the same method.
function hydrated(fields: Row): Row {
  return Object.defineProperty({ ...fields }, 'toObject', {
    value: () => ({ ...fields }),
  });
}

function buildHarness(args: {
  leased?: Row | null;
  device?: Record<string, unknown> | null;
  result?: PushSendResult | undefined;
}) {
  const leasedRow = args.leased === undefined ? row() : args.leased;

  const outboxModel = {
    // The lease bumps `attempts` before delivery, exactly as Mongo's $inc does.
    findOneAndUpdate: jest.fn(async () =>
      leasedRow
        ? hydrated({ ...leasedRow, attempts: leasedRow.attempts })
        : null,
    ),
    updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    deleteMany: jest.fn().mockResolvedValue({}),
  };

  const device =
    args.device === undefined
      ? {
          _id: leasedRow?.device_id ?? new Types.ObjectId(),
          transport: 'expo',
          token: 'ExponentPushToken[live]',
          locale: 'en',
        }
      : args.device;

  const deviceModel = {
    findById: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue(device),
    }),
  };

  const deliverToTargets = jest.fn(async () =>
    args.result ? [args.result] : [],
  );
  const dispatcher = { deliverToTargets } as unknown as PushDispatcherService;

  return {
    service: new PushOutboxConsumerService(
      new MongoPushOutboxAdapter(outboxModel as never),
      new MongoPushDeviceAdapter(deviceModel as never),
      dispatcher,
    ),
    outboxModel,
    deviceModel,
    deliverToTargets,
    leasedRow,
  };
}

function outcome(
  o: PushSendResult['outcome'],
  reason?: string,
): PushSendResult {
  return {
    deviceId: 'ignored',
    transport: 'expo',
    outcome: o,
    ...(reason ? { reason } : {}),
  };
}

function setOf(mock: jest.Mock, call = 0): Record<string, unknown> {
  return (mock.mock.calls[call][1] as { $set: Record<string, unknown> }).$set;
}

describe('pushRetryBackoffMs', () => {
  it('grows and then stops growing', () => {
    const delays = [1, 2, 3, 4, 5, 8, 20].map(pushRetryBackoffMs);

    expect(delays).toEqual([
      30_000, 60_000, 120_000, 240_000, 480_000, 900_000, 900_000,
    ]);
    // Bounded: a retry storm must not schedule pushes arbitrarily far into the
    // future, where they arrive as noise long after the event.
    expect(Math.max(...delays)).toBe(900_000);
  });

  it('never returns a negative or zero delay', () => {
    expect(pushRetryBackoffMs(0)).toBe(30_000);
    expect(pushRetryBackoffMs(-5)).toBe(30_000);
  });
});

describe('PushOutboxConsumerService.scheduledDrain', () => {
  afterEach(() => {
    delete process.env.CRON_ENABLED;
    delete process.env.PUSH_ENABLED;
  });

  it('given this stack does not own crons > then it does not touch the collection', async () => {
    process.env.PUSH_ENABLED = '1';
    // The repo-wide idiom: only the literal 'false' hands ownership away.
    process.env.CRON_ENABLED = 'false';
    const h = buildHarness({});

    await h.service.scheduledDrain();

    // Ownership rule: exactly one of gogocash-api / gogocash-worker drains.
    expect(h.outboxModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('given the kill switch is pulled mid-incident > then queued replays stop too', async () => {
    delete process.env.PUSH_ENABLED;
    const h = buildHarness({});

    await h.service.scheduledDrain();

    expect(h.outboxModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('drains until the queue is empty, then prunes settled rows', async () => {
    process.env.CRON_ENABLED = '1';
    process.env.PUSH_ENABLED = '1';
    const h = buildHarness({ result: outcome('sent') });
    h.outboxModel.findOneAndUpdate
      .mockResolvedValueOnce(hydrated({ ...h.leasedRow!, attempts: 1 }))
      .mockResolvedValueOnce(null);

    await h.service.scheduledDrain();

    expect(h.outboxModel.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(h.outboxModel.deleteMany).toHaveBeenCalledWith({
      status: 'completed',
      completed_at: { $lte: expect.any(Date) },
    });
  });

  it('never lets a drain failure escape into the scheduler', async () => {
    process.env.CRON_ENABLED = '1';
    process.env.PUSH_ENABLED = '1';
    const h = buildHarness({});
    h.outboxModel.findOneAndUpdate.mockRejectedValue(new Error('mongo down'));

    await expect(h.service.scheduledDrain()).resolves.toBeUndefined();
  });
});

describe('PushOutboxConsumerService.drainOne', () => {
  it('given an empty queue > then it reports nothing to do', async () => {
    const h = buildHarness({ leased: null });

    await expect(h.service.drainOne(NOW)).resolves.toBe(false);
    expect(h.deliverToTargets).not.toHaveBeenCalled();
  });

  it('leases due rows and expired leases, oldest first', async () => {
    const h = buildHarness({ result: outcome('sent') });

    await h.service.drainOne(NOW);

    const [filter, update, options] = h.outboxModel.findOneAndUpdate.mock
      .calls[0] as unknown as [
      Record<string, unknown>,
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(filter).toEqual({
      $or: [
        { status: 'retryable', available_at: { $lte: NOW } },
        { status: 'leased', lease_expires_at: { $lte: NOW } },
      ],
    });
    // The attempt counter must move at LEASE time. Incrementing after delivery
    // would let a process that dies mid-send retry forever.
    expect(update.$inc).toEqual({ attempts: 1 });
    expect(options.sort).toEqual({ available_at: 1 });
  });

  it('replays the stored copy verbatim and the device row it re-reads', async () => {
    const h = buildHarness({ result: outcome('sent') });

    await h.service.drainOne(NOW);

    const [targets, payload] = h.deliverToTargets.mock.calls[0] as unknown as [
      { token: string; locale: string }[],
      { title: string },
    ];
    // Re-read, not replayed from the row: the token could have rotated, and the
    // outbox deliberately never stores it.
    expect(targets[0].token).toBe('ExponentPushToken[live]');
    // Locale comes from the row, so the retry reads in the same language as the
    // original attempt.
    expect(targets[0].locale).toBe('th');
    expect(payload.title).toBe('Paid');
  });

  it('normalizes a persisted region-tagged locale through the shared contract', async () => {
    const h = buildHarness({
      leased: row({ locale: 'vi-VN' }),
      result: outcome('sent'),
    });

    await h.service.drainOne(NOW);

    const [targets] = h.deliverToTargets.mock.calls[0] as unknown as [
      { locale: string }[],
    ];
    expect(targets[0].locale).toBe('vi');
  });

  it.each([
    [{ title: '', body: 'Body' }],
    [{ title: 'Title', body: '' }],
    [{ title: 'Title', body: 'Body', path: 'https://evil.example' }],
    [{ title: 'Title', body: 'Body', data: { count: 1 } }],
  ])(
    'quarantines malformed persisted payload %p without dispatching',
    async (payload) => {
      const h = buildHarness({
        leased: row({ payload }),
        result: outcome('sent'),
      });

      await h.service.drainOne(NOW);

      expect(h.deliverToTargets).not.toHaveBeenCalled();
      expect(setOf(h.outboxModel.updateOne)).toMatchObject({
        status: 'quarantined',
        error_class: 'malformed_payload',
      });
    },
  );

  it('given the device was unregistered meanwhile > then the row completes without a send', async () => {
    const h = buildHarness({ device: null, result: outcome('sent') });

    await expect(h.service.drainOne(NOW)).resolves.toBe(true);

    expect(h.deliverToTargets).not.toHaveBeenCalled();
    expect(setOf(h.outboxModel.updateOne)).toMatchObject({
      status: 'completed',
      error_class: 'device_pruned',
    });
  });

  it('completes on a successful replay and releases the lease', async () => {
    const h = buildHarness({ result: outcome('sent') });

    await h.service.drainOne(NOW);

    const [filter, update] = h.outboxModel.updateOne.mock.calls[0] as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    // Guarded by the lease token: a lapsed owner cannot settle a row another
    // drain has taken over.
    expect(filter).toMatchObject({ lease_token: expect.any(String) });
    expect(update.$unset).toEqual({ lease_token: 1, lease_expires_at: 1 });
    expect((update.$set as Record<string, unknown>).status).toBe('completed');
  });

  it('completes, not quarantines, when the replay proved the device gone', async () => {
    const h = buildHarness({
      result: outcome('prune', 'DeviceNotRegistered'),
    });

    await h.service.drainOne(NOW);

    // The dispatcher already deleted the device; there is nothing left to fix.
    expect(setOf(h.outboxModel.updateOne)).toMatchObject({
      status: 'completed',
      error_class: 'DeviceNotRegistered',
    });
  });

  it('quarantines a permanent failure on the first attempt', async () => {
    const h = buildHarness({ result: outcome('permanent', 'MessageTooBig') });

    await h.service.drainOne(NOW);

    expect(setOf(h.outboxModel.updateOne)).toMatchObject({
      status: 'quarantined',
      error_class: 'MessageTooBig',
    });
  });

  it('reschedules a transient failure with backoff, keeping it retryable', async () => {
    const h = buildHarness({
      leased: row({ attempts: 2 }),
      result: outcome('retryable', 'rate_limited'),
    });

    await h.service.drainOne(NOW);

    const set = setOf(h.outboxModel.updateOne);
    expect(set).toMatchObject({
      status: 'retryable',
      error_class: 'rate_limited',
    });
    expect(set.available_at).toEqual(
      new Date(NOW.getTime() + pushRetryBackoffMs(2)),
    );
  });

  it('given the attempt budget is spent > then it quarantines instead of retrying forever', async () => {
    const h = buildHarness({
      leased: row({ attempts: PUSH_RETRY_MAX_ATTEMPTS }),
      result: outcome('retryable', 'http_500'),
    });

    await h.service.drainOne(NOW);

    expect(setOf(h.outboxModel.updateOne)).toMatchObject({
      status: 'quarantined',
      error_class: 'http_500',
    });
  });

  it('leaves the device registered when it gives up', async () => {
    const h = buildHarness({
      leased: row({ attempts: PUSH_RETRY_MAX_ATTEMPTS }),
      result: outcome('retryable', 'http_500'),
    });

    await h.service.drainOne(NOW);

    // A quarantined retry means "we stopped trying", not "this address is
    // dead". Only a prune verdict deletes a device.
    expect(h.deviceModel.findById).toHaveBeenCalledTimes(1);
    expect(setOf(h.outboxModel.updateOne).status).toBe('quarantined');
  });

  it('logs a warning when the lease is lost before settling or scheduling retry (#6640)', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    try {
      const hSent = buildHarness({ result: outcome('sent') });
      hSent.outboxModel.updateOne.mockResolvedValueOnce({ matchedCount: 0 });
      await hSent.service.drainOne(NOW);

      const hRetry = buildHarness({
        result: outcome('retryable', 'expo_timeout'),
      });
      hRetry.outboxModel.updateOne.mockResolvedValueOnce({ matchedCount: 0 });
      await hRetry.service.drainOne(NOW);

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('Push outbox lease lost before markCompleted'),
      );
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('Push outbox lease lost before markRetryable'),
      );
    } finally {
      warn.mockRestore();
    }
  });
});
