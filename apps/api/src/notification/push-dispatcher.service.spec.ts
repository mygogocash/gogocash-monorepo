import { MongoPushDeviceAdapter } from './push-device.mongo.adapter';
import { MongoPushOutboxAdapter } from './push-outbox.mongo.adapter';
import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import type { PushNotificationPayload } from '@gogocash/contracts';

import type { ExpoPushAdapter } from './expo-push.adapter';
import { PushDispatcherService } from './push-dispatcher.service';
import type { PushSendResult, PushTarget } from './push-transport';
import type { WebPushAdapter } from './web-push.adapter';

const USER_ID = new Types.ObjectId().toHexString();

type DeviceSeed = {
  _id: Types.ObjectId;
  transport: 'expo' | 'web';
  token: string;
  locale?: string;
  last_seen_at?: Date;
  subscription?: PushTarget['subscription'];
  endpoint_refused_at?: Date;
};

function device(overrides: Partial<DeviceSeed> = {}): DeviceSeed {
  return {
    _id: new Types.ObjectId(),
    transport: 'expo',
    token: `ExponentPushToken[${new Types.ObjectId().toHexString()}]`,
    locale: 'en',
    last_seen_at: new Date('2026-08-01T00:00:00.000Z'),
    ...overrides,
  };
}

function buildHarness(args: {
  devices: DeviceSeed[];
  expoSend?: jest.Mock;
  webSend?: jest.Mock;
  expoConfigured?: boolean;
  webConfigured?: boolean;
  createFails?: boolean;
  indexErrorOnce?: Error;
  receiptReady?: boolean;
  /** What marking refused-endpoint rows reports as modified. */
  markedCount?: number;
  markFails?: boolean;
}) {
  const deleteMany = jest.fn().mockResolvedValue({ deletedCount: 1 });
  const deviceModel = {
    find: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue(args.devices),
    }),
    deleteMany,
    updateMany: args.markFails
      ? jest.fn().mockRejectedValue(new Error('connection lost'))
      : jest.fn().mockResolvedValue({ modifiedCount: args.markedCount ?? 1 }),
  };

  const created: Record<string, unknown>[] = [];
  const outboxModel = {
    createIndexes: args.indexErrorOnce
      ? jest
          .fn()
          .mockRejectedValueOnce(args.indexErrorOnce)
          .mockResolvedValue([])
      : jest.fn().mockResolvedValue([]),
    create: jest.fn(async (row: Record<string, unknown>) => {
      if (args.createFails) {
        throw Object.assign(new Error('dup'), { code: 11000 });
      }
      created.push(row);
      return row;
    }),
    updateMany: jest.fn().mockResolvedValue({}),
  };

  const expoSend = args.expoSend ?? jest.fn().mockResolvedValue([]);
  const webSend = args.webSend ?? jest.fn().mockResolvedValue([]);

  const expo = {
    transport: 'expo',
    isConfigured: () => args.expoConfigured ?? true,
    send: expoSend,
  } as unknown as ExpoPushAdapter;
  const web = {
    transport: 'web',
    isConfigured: () => args.webConfigured ?? true,
    send: webSend,
  } as unknown as WebPushAdapter;
  const receiptReconciler = {
    prepareForSend: jest.fn().mockResolvedValue(args.receiptReady ?? true),
    recordTickets: jest.fn().mockResolvedValue(0),
  };

  return {
    service: new PushDispatcherService(
      new MongoPushDeviceAdapter(deviceModel as never),
      new MongoPushOutboxAdapter(outboxModel as never),
      expo,
      web,
      receiptReconciler as never,
    ),
    deviceModel,
    outboxModel,
    created,
    expoSend,
    webSend,
    deleteMany,
    receiptReconciler,
  };
}

const request = {
  userId: USER_ID,
  dedupeKey: 'withdrawal.paid:push:wd_1',
  payload: (locale: string) => ({ title: `t-${locale}`, body: `b-${locale}` }),
};

function sent(target: PushTarget): PushSendResult {
  return {
    deviceId: target.deviceId,
    transport: target.transport,
    outcome: 'sent',
  };
}

describe('PushDispatcherService.dispatchToUser', () => {
  beforeEach(() => {
    process.env.PUSH_ENABLED = '1';
  });

  afterEach(() => {
    delete process.env.PUSH_ENABLED;
  });

  it('given the kill switch is off > then nothing is read and nothing is sent', async () => {
    delete process.env.PUSH_ENABLED;
    const h = buildHarness({ devices: [device()] });

    const summary = await h.service.dispatchToUser(request);

    expect(summary.status).toBe('skipped_disabled');
    // Fail closed BEFORE the device read: an operator pulling the switch expects
    // no work at all, not merely no delivery.
    expect(h.deviceModel.find).not.toHaveBeenCalled();
    expect(h.expoSend).not.toHaveBeenCalled();
  });

  it('given no transport has secrets > then it skips without reading devices', async () => {
    const h = buildHarness({
      devices: [device()],
      expoConfigured: false,
      webConfigured: false,
    });

    const summary = await h.service.dispatchToUser(request);

    expect(summary.status).toBe('skipped_unconfigured');
    expect(h.deviceModel.find).not.toHaveBeenCalled();
  });

  it('given the member has no devices > then it skips silently', async () => {
    const h = buildHarness({ devices: [] });

    const summary = await h.service.dispatchToUser(request);

    expect(summary.status).toBe('skipped_no_devices');
    expect(h.expoSend).not.toHaveBeenCalled();
  });

  it('skips devices whose transport has no secrets, and sends to the rest', async () => {
    const expoDevice = device();
    const webDevice = device({ transport: 'web', token: 'https://push/1' });
    const h = buildHarness({
      devices: [expoDevice, webDevice],
      webConfigured: false,
      expoSend: jest.fn(async (targets: PushTarget[]) => targets.map(sent)),
    });

    const summary = await h.service.dispatchToUser(request);

    expect(summary).toMatchObject({ status: 'sent', attempted: 1, sent: 1 });
    expect(h.expoSend.mock.calls[0][0]).toHaveLength(1);
  });

  it('renders per device locale, one adapter call per language', async () => {
    const h = buildHarness({
      devices: [
        device({ locale: 'th' }),
        device({ locale: 'en' }),
        device({ locale: 'th' }),
      ],
      expoSend: jest.fn(async (targets: PushTarget[]) => targets.map(sent)),
    });

    await h.service.dispatchToUser(request);

    const payloads = h.expoSend.mock.calls.map((call) => call[1].title).sort();
    // A Thai handset must not receive the English string because it shared a
    // batch with an English one.
    expect(payloads).toEqual(['t-en', 't-th']);
    const groupSizes = h.expoSend.mock.calls
      .map((call) => call[0].length)
      .sort();
    expect(groupSizes).toEqual([1, 2]);
  });

  it('normalizes region-tagged device locales through the shared contract', async () => {
    const h = buildHarness({
      devices: [device({ locale: 'th-TH' })],
      expoSend: jest.fn(async (targets: PushTarget[]) => targets.map(sent)),
    });

    await h.service.dispatchToUser(request);

    expect(h.expoSend.mock.calls[0][0][0].locale).toBe('th');
    expect(h.expoSend.mock.calls[0][1]).toMatchObject({
      title: 't-th',
      body: 'b-th',
    });
  });

  it('adds a stable opaque tag per occurrence and reuses it in retry payloads', async () => {
    const expoSend = jest.fn(async (targets: PushTarget[]) =>
      targets.map((t) => ({ ...sent(t), outcome: 'retryable' as const })),
    );
    const h = buildHarness({ devices: [device()], expoSend });

    await h.service.dispatchToUser(request);
    const firstTag = (
      expoSend.mock.calls[0] as unknown as [
        PushTarget[],
        PushNotificationPayload,
      ]
    )[1].tag;
    await h.service.dispatchToUser(request);
    const replayTag = (
      expoSend.mock.calls[1] as unknown as [
        PushTarget[],
        PushNotificationPayload,
      ]
    )[1].tag;
    await h.service.dispatchToUser({
      ...request,
      dedupeKey: 'withdrawal.paid:push:wd_2',
    });
    const nextTag = (
      expoSend.mock.calls[2] as unknown as [
        PushTarget[],
        PushNotificationPayload,
      ]
    )[1].tag;

    expect(firstTag).toMatch(/^gogocash-[a-f0-9]{24}$/);
    expect(replayTag).toBe(firstTag);
    expect(nextTag).not.toBe(firstTag);
    expect(h.created[0]).toMatchObject({
      payload: expect.objectContaining({ tag: firstTag }),
    });
    expect(firstTag).not.toContain('wd_1');
  });

  it('records successful Expo ticket ids for delayed receipt reconciliation', async () => {
    const expoDevice = device();
    const h = buildHarness({
      devices: [expoDevice],
      expoSend: jest.fn(async (targets: PushTarget[]) =>
        targets.map((target) => ({
          ...sent(target),
          receiptId: 'receipt-synthetic-1',
        })),
      ),
    });

    await h.service.dispatchToUser(request);

    expect(h.receiptReconciler.prepareForSend).toHaveBeenCalled();
    expect(h.receiptReconciler.recordTickets).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ deviceId: String(expoDevice._id) }),
      ]),
      [
        expect.objectContaining({
          receiptId: 'receipt-synthetic-1',
          outcome: 'sent',
        }),
      ],
    );
  });

  it('fails closed before Expo send when receipt indexes are not ready', async () => {
    const h = buildHarness({
      devices: [device()],
      receiptReady: false,
      expoSend: jest.fn(),
    });

    const summary = await h.service.dispatchToUser(request);

    expect(h.expoSend).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ status: 'failed', failed: 1, sent: 0 });
  });

  it('given two rows share one token > then it sends once, using the newest row', async () => {
    const token = 'ExponentPushToken[shared]';
    const stale = device({
      token,
      locale: 'en',
      last_seen_at: new Date('2026-01-01T00:00:00.000Z'),
    });
    const fresh = device({
      token,
      locale: 'th',
      last_seen_at: new Date('2026-08-01T00:00:00.000Z'),
    });
    const h = buildHarness({
      devices: [stale, fresh],
      expoSend: jest.fn(async (targets: PushTarget[]) => targets.map(sent)),
    });

    const summary = await h.service.dispatchToUser(request);

    // The unique token index is staged and NOT applied in production yet, so a
    // concurrent double-register can leave two rows for one handset. Sending to
    // both would double-notify the member for one occurrence.
    expect(summary).toMatchObject({ attempted: 1, sent: 1 });
    expect(h.expoSend.mock.calls[0][0][0]).toMatchObject({
      deviceId: String(fresh._id),
      locale: 'th',
    });
  });

  it('given a mix of outcomes > then it reports partial and treats each device on its own', async () => {
    const ok = device();
    const gone = device();
    const flaky = device();
    const broken = device();
    const h = buildHarness({
      devices: [ok, gone, flaky, broken],
      expoSend: jest.fn(async (targets: PushTarget[]) =>
        targets.map((t) => {
          if (t.deviceId === String(gone._id)) {
            return {
              ...sent(t),
              outcome: 'prune' as const,
              reason: 'DeviceNotRegistered',
            };
          }
          if (t.deviceId === String(flaky._id)) {
            return {
              ...sent(t),
              outcome: 'retryable' as const,
              reason: 'rate_limited',
            };
          }
          if (t.deviceId === String(broken._id)) {
            return {
              ...sent(t),
              outcome: 'permanent' as const,
              reason: 'MessageTooBig',
            };
          }
          return sent(t);
        }),
      ),
    });

    const summary = await h.service.dispatchToUser(request);

    expect(summary).toEqual({
      status: 'partial',
      attempted: 4,
      sent: 1,
      retried: 1,
      pruned: 1,
      failed: 1,
    });
    // Only the unreachable device is deleted.
    expect(h.deleteMany).toHaveBeenCalledWith({
      _id: { $in: [gone._id] },
    });
    // Only the transient device gets a retry row, keyed to the occurrence.
    expect(h.created).toHaveLength(1);
    expect(h.created[0]).toMatchObject({
      idempotency_key: `withdrawal.paid:push:wd_1:${String(flaky._id)}`,
      transport: 'expo',
      attempts: 1,
      status: 'retryable',
      error_class: 'rate_limited',
      payload: { title: 't-en', body: 'b-en' },
    });
    // The retry row must never carry the bearer credential.
    expect(JSON.stringify(h.created[0])).not.toContain('ExponentPushToken');
    expect(h.outboxModel.createIndexes).toHaveBeenCalledTimes(1);
  });

  it('fails retry enqueue closed until indexes are ready, then retries setup', async () => {
    const h = buildHarness({
      devices: [device()],
      indexErrorOnce: new Error('index unavailable'),
      expoSend: jest.fn(async (targets: PushTarget[]) =>
        targets.map((t) => ({ ...sent(t), outcome: 'retryable' as const })),
      ),
    });

    const first = await h.service.dispatchToUser(request);
    const second = await h.service.dispatchToUser(request);

    expect(first.retried).toBe(0);
    expect(second.retried).toBe(1);
    expect(h.outboxModel.createIndexes).toHaveBeenCalledTimes(2);
    expect(h.outboxModel.create).toHaveBeenCalledTimes(1);
  });

  it('reuses one in-flight index setup for multiple retry rows', async () => {
    const h = buildHarness({
      devices: [device(), device()],
      expoSend: jest.fn(async (targets: PushTarget[]) =>
        targets.map((t) => ({ ...sent(t), outcome: 'retryable' as const })),
      ),
    });

    await h.service.dispatchToUser(request);

    expect(h.outboxModel.createIndexes).toHaveBeenCalledTimes(1);
    expect(h.outboxModel.create).toHaveBeenCalledTimes(2);
  });

  it('reports failed, not sent, when no device accepted', async () => {
    const h = buildHarness({
      devices: [device()],
      expoSend: jest.fn(async (targets: PushTarget[]) =>
        targets.map((t) => ({ ...sent(t), outcome: 'retryable' as const })),
      ),
    });

    const summary = await h.service.dispatchToUser(request);

    expect(summary.status).toBe('failed');
    expect(summary.retried).toBe(1);
  });

  it('given no dedupe key > then it drops the retry rather than risk a duplicate', async () => {
    const h = buildHarness({
      devices: [device()],
      expoSend: jest.fn(async (targets: PushTarget[]) =>
        targets.map((t) => ({ ...sent(t), outcome: 'retryable' as const })),
      ),
    });

    const summary = await h.service.dispatchToUser({
      ...request,
      dedupeKey: '   ',
    });

    // An unkeyed retry row cannot be deduplicated, and one missing push beats
    // one duplicate money notification.
    expect(summary.retried).toBe(0);
    expect(h.outboxModel.create).not.toHaveBeenCalled();
  });

  it('counts an already-queued retry once', async () => {
    const h = buildHarness({
      devices: [device()],
      createFails: true,
      expoSend: jest.fn(async (targets: PushTarget[]) =>
        targets.map((t) => ({ ...sent(t), outcome: 'retryable' as const })),
      ),
    });

    const summary = await h.service.dispatchToUser(request);

    expect(summary.retried).toBe(0);
  });

  it('never throws when Mongo fails, and never reports a send', async () => {
    const h = buildHarness({ devices: [] });
    h.deviceModel.find.mockReturnValue({
      lean: jest.fn().mockRejectedValue(new Error('connection lost')),
    });

    // Push must never be the reason a withdrawal approval reports a failure.
    await expect(h.service.dispatchToUser(request)).resolves.toEqual({
      status: 'failed',
      attempted: 0,
      sent: 0,
      retried: 0,
      pruned: 0,
      failed: 0,
    });
  });

  it('turns an adapter that throws into retryable devices, not a thrown dispatch', async () => {
    const h = buildHarness({
      devices: [device()],
      expoSend: jest.fn().mockRejectedValue(new Error('bug in adapter')),
    });

    const summary = await h.service.dispatchToUser(request);

    expect(summary).toMatchObject({ status: 'failed', retried: 1 });
    expect(h.created[0]).toMatchObject({ error_class: 'adapter_threw' });
  });

  it('cancels queued retries for a device it just pruned', async () => {
    const gone = device();
    const h = buildHarness({
      devices: [gone],
      expoSend: jest.fn(async (targets: PushTarget[]) =>
        targets.map((t) => ({ ...sent(t), outcome: 'prune' as const })),
      ),
    });

    await h.service.dispatchToUser(request);

    expect(h.outboxModel.updateMany).toHaveBeenCalledWith(
      {
        device_id: { $in: [gone._id] },
        status: { $in: ['retryable', 'leased'] },
      },
      expect.objectContaining({
        $set: expect.objectContaining({ error_class: 'device_pruned' }),
      }),
    );
  });
});

/*
 * #5862 L5 (#5886 review): a row stored before registration checked the host
 * is refused by the web adapter. It is marked once (and logged once), kept,
 * and not sent to again while its host stays off the list.
 */
describe('PushDispatcherService: web rows on a host outside the push services', () => {
  const REFUSED = 'https://attacker.example/push/1';
  const ALLOWED = 'https://fcm.googleapis.com/fcm/send/1';
  let warn: jest.SpyInstance;

  function webDevice(endpoint: string, overrides: Partial<DeviceSeed> = {}) {
    return device({
      transport: 'web',
      token: endpoint,
      subscription: { endpoint, keys: { p256dh: 'p', auth: 'a' } },
      ...overrides,
    });
  }

  const refuse = jest.fn(async (targets: PushTarget[]) =>
    targets.map((t) => ({
      deviceId: t.deviceId,
      transport: t.transport,
      outcome: 'permanent' as const,
      reason: 'endpoint_not_allowed',
    })),
  );

  beforeEach(() => {
    process.env.PUSH_ENABLED = '1';
    refuse.mockClear();
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
    delete process.env.PUSH_ENABLED;
  });

  it('given a send refused as endpoint_not_allowed > then the row is marked once, kept, and not queued for retry', async () => {
    const row = webDevice(REFUSED);
    const h = buildHarness({ devices: [row], webSend: refuse });

    const summary = await h.service.dispatchToUser(request);

    expect(summary).toMatchObject({ status: 'failed', failed: 1, pruned: 0 });
    expect(h.deviceModel.updateMany).toHaveBeenCalledTimes(1);
    expect(h.deviceModel.updateMany).toHaveBeenCalledWith(
      {
        _id: { $in: [row._id] },
        transport: 'web',
        endpoint_refused_at: { $exists: false },
      },
      { $set: { endpoint_refused_at: expect.any(Date) } },
    );
    // Member data is kept: nothing is deleted and no retry is queued.
    expect(h.deleteMany).not.toHaveBeenCalled();
    expect(h.outboxModel.create).not.toHaveBeenCalled();
  });

  it('logs one warning when it marks a row, never naming the endpoint, and none when the row was already marked', async () => {
    const first = buildHarness({
      devices: [webDevice(REFUSED)],
      webSend: refuse,
      markedCount: 1,
    });
    await first.service.dispatchToUser(request);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/outside the push services/);
    expect(warn.mock.calls.flat().join(' ')).not.toContain('attacker.example');

    warn.mockClear();
    const again = buildHarness({
      devices: [webDevice(REFUSED)],
      webSend: refuse,
      markedCount: 0,
    });
    await again.service.dispatchToUser(request);
    expect(warn).not.toHaveBeenCalled();
  });

  it('given a marked row whose host is still off the list > then it is not sent again, logged again or marked again', async () => {
    const h = buildHarness({
      devices: [webDevice(REFUSED, { endpoint_refused_at: new Date() })],
      webSend: refuse,
    });

    const summary = await h.service.dispatchToUser(request);

    expect(summary.status).toBe('skipped_no_devices');
    expect(refuse).not.toHaveBeenCalled();
    expect(h.deviceModel.updateMany).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('given a marked row whose host is now on the list > then it is sent', async () => {
    const row = webDevice(ALLOWED, { endpoint_refused_at: new Date() });
    const webSend = jest.fn(async (targets: PushTarget[]) => targets.map(sent));
    const h = buildHarness({ devices: [row], webSend });

    const summary = await h.service.dispatchToUser(request);

    expect(summary).toMatchObject({ status: 'sent', sent: 1 });
    expect(webSend.mock.calls[0][0][0]).toMatchObject({
      deviceId: String(row._id),
    });
  });

  it("only marks the refused web rows, and still sends to the member's other devices", async () => {
    const bad = webDevice(REFUSED);
    const good = webDevice(ALLOWED);
    const webSend = jest.fn(async (targets: PushTarget[]) =>
      targets.map((t) =>
        t.deviceId === String(bad._id)
          ? {
              deviceId: t.deviceId,
              transport: t.transport,
              outcome: 'permanent' as const,
              reason: 'endpoint_not_allowed',
            }
          : sent(t),
      ),
    );
    const h = buildHarness({ devices: [bad, good], webSend });

    const summary = await h.service.dispatchToUser(request);

    expect(summary).toMatchObject({ status: 'partial', sent: 1, failed: 1 });
    expect(h.deviceModel.updateMany.mock.calls[0][0]).toMatchObject({
      _id: { $in: [bad._id] },
    });
  });

  it('given marking fails > then it warns and the dispatch still resolves', async () => {
    const h = buildHarness({
      devices: [webDevice(REFUSED)],
      webSend: refuse,
      markFails: true,
    });

    await expect(h.service.dispatchToUser(request)).resolves.toMatchObject({
      status: 'failed',
      failed: 1,
    });
    expect(String(warn.mock.calls[0][0])).toMatch(/Could not mark/);
  });
});
