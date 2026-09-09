import { Types } from 'mongoose';

import { CampaignOutboxConsumerService } from './campaign-outbox-consumer.service';

const CAMPAIGN_ID = new Types.ObjectId();

const DUPLICATE_KEY_ERROR = Object.assign(new Error('duplicate'), {
  code: 11000,
});

/**
 * Hand-rolled model stubs rather than an in-memory Mongo: what is under test is
 * the ORDER of the guards (status re-read, opt-in check, claim, dispatch), and
 * stubs make "was this member dispatched to twice?" a direct assertion.
 */
function harness(options: {
  batch?: Record<string, unknown> | null;
  campaign?: Record<string, unknown> | null;
  users?: Types.ObjectId[];
  optedIn?: Types.ObjectId[];
  emailUsers?: Array<{ id: Types.ObjectId; email: string }>;
  alreadyClaimed?: Set<string>;
  onStatusRead?: (call: number) => Record<string, unknown> | undefined;
}) {
  const sendToken = 'token-1';
  const claimed = new Set(options.alreadyClaimed ?? []);
  const dispatched: string[] = [];
  const outboxUpdates: Record<string, unknown>[] = [];
  const enqueued: Record<string, unknown>[] = [];
  const campaignUpdates: Record<string, unknown>[] = [];
  let statusReads = 0;

  const baseCampaign = {
    _id: CAMPAIGN_ID,
    market: 'TH',
    status: 'sending',
    send_token: sendToken,
    copy: { en: { title: 'EN', body: 'EN body' } },
    audience: {},
    ...(options.campaign ?? {}),
  };

  const leasedRow =
    options.batch === null
      ? null
      : {
          _id: new Types.ObjectId(),
          campaign_id: CAMPAIGN_ID,
          send_token: sendToken,
          batch_number: 1,
          attempts: 1,
          ...(options.batch ?? {}),
        };

  const outboxModel = {
    findOneAndUpdate: jest.fn().mockResolvedValue(leasedRow),
    updateOne: jest.fn((_filter: unknown, update: Record<string, unknown>) => {
      outboxUpdates.push(update);
      return Promise.resolve({ modifiedCount: 1 });
    }),
    deleteMany: jest.fn().mockResolvedValue({ deletedCount: 0 }),
  };

  const campaignModel = {
    findById: jest.fn(() => ({
      select: () => ({
        lean: () => {
          statusReads += 1;
          const override = options.onStatusRead?.(statusReads);
          return Promise.resolve({ ...baseCampaign, ...(override ?? {}) });
        },
      }),
    })),
    updateOne: jest.fn((_filter: unknown, update: Record<string, unknown>) => {
      campaignUpdates.push(update);
      return Promise.resolve({ modifiedCount: 1 });
    }),
  };

  const recipientModel = {
    create: jest.fn((doc: { user_id: Types.ObjectId }) => {
      const key = String(doc.user_id);
      if (claimed.has(key)) return Promise.reject(DUPLICATE_KEY_ERROR);
      claimed.add(key);
      return Promise.resolve(doc);
    }),
    updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
  };

  const userModel = {
    find: jest.fn(() => ({
      select: () => ({
        sort: () => ({
          limit: () => ({
            lean: () =>
              Promise.resolve((options.users ?? []).map((id) => ({ _id: id }))),
          }),
        }),
        lean: () =>
          Promise.resolve(
            (options.emailUsers ?? []).map((row) => ({
              _id: row.id,
              email: row.email,
              locale: 'en',
            })),
          ),
      }),
    })),
  };

  const preferenceModel = {
    distinct: jest
      .fn()
      .mockImplementation(() => Promise.resolve(options.optedIn ?? [])),
  };

  const dispatcher = {
    dispatchToUser: jest.fn((request: { userId: string }) => {
      dispatched.push(request.userId);
      return Promise.resolve({ status: 'sent' });
    }),
  };

  const campaigns = {
    processDueSchedules: jest.fn().mockResolvedValue(0),
    enqueueBatch: jest.fn((args: Record<string, unknown>) => {
      enqueued.push(args);
      return Promise.resolve(true);
    }),
  };

  const emailed: string[] = [];
  const emailService = {
    sendEmail: jest.fn((opts: { to: string }) => {
      emailed.push(opts.to);
      return Promise.resolve({ providerMessageId: 'm1' });
    }),
  };
  const branded = {
    renderNotification: jest.fn().mockResolvedValue('<p>hi</p>'),
  };

  const service = new CampaignOutboxConsumerService(
    outboxModel as never,
    campaignModel as never,
    recipientModel as never,
    userModel as never,
    preferenceModel as never,
    dispatcher as never,
    campaigns as never,
    emailService as never,
    branded as never,
  );

  return {
    service,
    dispatched,
    emailed,
    outboxUpdates,
    enqueued,
    campaignUpdates,
    outboxModel,
    recipientModel,
    dispatcher,
    campaigns,
    emailService,
    statusReads: () => statusReads,
  };
}

type Harness = ReturnType<typeof harness>;

const settledStatus = (h: Harness): unknown =>
  (
    h.outboxUpdates[h.outboxUpdates.length - 1]?.$set as
      Record<string, unknown> | undefined
  )?.status;

describe('CampaignOutboxConsumerService.scheduledDrain', () => {
  afterEach(() => {
    delete process.env.CRON_ENABLED;
    delete process.env.NOTIFICATION_CAMPAIGNS_ENABLED;
    delete process.env.PUSH_ENABLED;
  });

  it('does not poll schedules unless cron and campaigns are explicitly enabled', async () => {
    const missingCampaignGate = harness({ batch: null });
    process.env.CRON_ENABLED = 'true';
    process.env.PUSH_ENABLED = '1';
    await missingCampaignGate.service.scheduledDrain();
    expect(
      missingCampaignGate.campaigns.processDueSchedules,
    ).not.toHaveBeenCalled();

    const wrongOwner = harness({ batch: null });
    process.env.NOTIFICATION_CAMPAIGNS_ENABLED = '1';
    process.env.CRON_ENABLED = 'false';
    await wrongOwner.service.scheduledDrain();
    expect(wrongOwner.campaigns.processDueSchedules).not.toHaveBeenCalled();
  });

  it('polls due schedules before draining batches when cron and campaigns are enabled', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.NOTIFICATION_CAMPAIGNS_ENABLED = '1';
    const h = harness({ batch: null });

    await h.service.scheduledDrain();

    expect(h.campaigns.processDueSchedules).toHaveBeenCalledTimes(1);
    expect(
      h.campaigns.processDueSchedules.mock.invocationCallOrder[0],
    ).toBeLessThan(h.outboxModel.findOneAndUpdate.mock.invocationCallOrder[0]);
  });
});

describe('CampaignOutboxConsumerService.drainOne', () => {
  beforeEach(() => {
    process.env.PUSH_ENABLED = '1';
  });

  afterEach(() => {
    delete process.env.PUSH_ENABLED;
  });

  it('does nothing when no batch is available', async () => {
    const h = harness({ batch: null });
    await expect(h.service.drainOne()).resolves.toBe(false);
    expect(h.dispatcher.dispatchToUser).not.toHaveBeenCalled();
  });

  it('dispatches once per opted-in recipient', async () => {
    const a = new Types.ObjectId();
    const b = new Types.ObjectId();
    const h = harness({ users: [a, b], optedIn: [a, b] });

    await h.service.drainOne();

    expect(h.dispatched).toEqual([String(a), String(b)]);
  });

  it('parks a push-only batch when the push kill switch is off', async () => {
    delete process.env.PUSH_ENABLED;
    const user = new Types.ObjectId();
    const h = harness({ users: [user], optedIn: [user] });

    await h.service.drainOne();

    expect(h.dispatched).toEqual([]);
    expect(h.emailService.sendEmail).not.toHaveBeenCalled();
    expect(h.outboxUpdates[0]).toMatchObject({
      $set: expect.objectContaining({ status: 'retryable' }),
      $inc: { attempts: -1 },
    });
  });

  it('emails an opted-in verified member on an email-only campaign and does not push', async () => {
    const user = new Types.ObjectId();
    const h = harness({
      users: [user],
      optedIn: [user],
      emailUsers: [{ id: user, email: 'member@example.com' }],
      campaign: { channels: ['email'] },
    });

    await h.service.drainOne();

    expect(h.dispatcher.dispatchToUser).not.toHaveBeenCalled();
    expect(h.emailed).toEqual(['member@example.com']);
  });

  it('still emails an email-only campaign when the push kill switch is off', async () => {
    delete process.env.PUSH_ENABLED;
    const user = new Types.ObjectId();
    const h = harness({
      users: [user],
      optedIn: [user],
      emailUsers: [{ id: user, email: 'member@example.com' }],
      campaign: { channels: ['email'] },
    });

    await h.service.drainOne();

    expect(h.dispatcher.dispatchToUser).not.toHaveBeenCalled();
    expect(h.emailed).toEqual(['member@example.com']);
  });

  it('never bypasses a member push opt-out', async () => {
    const optedIn = new Types.ObjectId();
    const optedOut = new Types.ObjectId();
    const h = harness({ users: [optedIn, optedOut], optedIn: [optedIn] });

    await h.service.drainOne();

    expect(h.dispatched).toEqual([String(optedIn)]);
    // Not claimed either: opting in tomorrow must not be permanently recorded
    // as already-delivered.
    expect(h.recipientModel.create).toHaveBeenCalledTimes(1);
  });

  it('skips a recipient another attempt already claimed — a replay re-sends nothing', async () => {
    const already = new Types.ObjectId();
    const fresh = new Types.ObjectId();
    const h = harness({
      users: [already, fresh],
      optedIn: [already, fresh],
      alreadyClaimed: new Set([String(already)]),
    });

    await h.service.drainOne();

    expect(h.dispatched).toEqual([String(fresh)]);
  });

  it('stops when the campaign was cancelled before the batch', async () => {
    const user = new Types.ObjectId();
    const h = harness({
      users: [user],
      optedIn: [user],
      campaign: { status: 'cancelled' },
    });

    await h.service.drainOne();

    expect(h.dispatched).toEqual([]);
    expect(settledStatus(h)).toBe('completed');
    expect(h.campaigns.enqueueBatch).not.toHaveBeenCalled();
  });

  it('stops mid-batch when cancellation lands between chunks, without chaining a next batch', async () => {
    const users = Array.from({ length: 40 }, () => new Types.ObjectId());
    const h = harness({
      users,
      optedIn: users,
      // Reads 1 (pre-batch) and 2 (first chunk) are live; read 3, guarding the
      // second chunk of 25, sees the cancel.
      onStatusRead: (call) => (call >= 3 ? { status: 'cancelled' } : undefined),
    });

    await h.service.drainOne();

    expect(h.dispatched).toHaveLength(25);
    expect(h.campaigns.enqueueBatch).not.toHaveBeenCalled();
    expect(settledStatus(h)).toBe('completed');
  });

  it('refuses a batch whose send token belongs to an older attempt', async () => {
    const user = new Types.ObjectId();
    const h = harness({
      users: [user],
      optedIn: [user],
      campaign: { send_token: 'a-different-token' },
    });

    await h.service.drainOne();

    expect(h.dispatched).toEqual([]);
  });

  it('quarantines rather than retrying forever once attempts are exhausted', async () => {
    const user = new Types.ObjectId();
    const h = harness({
      users: [user],
      optedIn: [user],
      batch: { attempts: 4 },
    });

    await h.service.drainOne();

    expect(h.dispatched).toEqual([]);
    expect(settledStatus(h)).toBe('quarantined');
  });

  it('quarantines a campaign with no usable copy instead of pushing an empty message', async () => {
    const user = new Types.ObjectId();
    const h = harness({
      users: [user],
      optedIn: [user],
      campaign: { copy: {} },
    });

    await h.service.drainOne();

    expect(h.dispatched).toEqual([]);
    expect(settledStatus(h)).toBe('quarantined');
  });

  it('marks the campaign sent when the audience is exhausted', async () => {
    const h = harness({ users: [], optedIn: [] });

    await h.service.drainOne();

    expect(h.campaignUpdates[h.campaignUpdates.length - 1]).toMatchObject({
      $set: expect.objectContaining({ status: 'sent' }),
    });
    expect(h.campaigns.enqueueBatch).not.toHaveBeenCalled();
  });

  it('finishes on a short page rather than queueing a pointless empty batch', async () => {
    const users = Array.from({ length: 3 }, () => new Types.ObjectId());
    const h = harness({ users, optedIn: users });

    await h.service.drainOne();

    expect(h.campaigns.enqueueBatch).not.toHaveBeenCalled();
    expect(
      h.campaignUpdates.some(
        (update) =>
          (update.$set as Record<string, unknown> | undefined)?.status ===
          'sent',
      ),
    ).toBe(true);
  });

  it('chains the next batch from the last id of a full page', async () => {
    const users = Array.from({ length: 200 }, () => new Types.ObjectId());
    const h = harness({ users, optedIn: users });

    await h.service.drainOne();

    expect(h.campaigns.enqueueBatch).toHaveBeenCalledWith(
      expect.objectContaining({
        batchNumber: 2,
        cursorAfter: String(users[users.length - 1]),
      }),
    );
  });

  it('absorbs a dispatch_status write failure so the batch still settles after one send', async () => {
    const user = new Types.ObjectId();
    const h = harness({ users: [user], optedIn: [user] });
    h.recipientModel.updateOne.mockRejectedValueOnce(new Error('mongo'));

    await expect(h.service.drainOne()).resolves.toBe(true);

    expect(h.dispatcher.dispatchToUser).toHaveBeenCalledTimes(1);
    expect(settledStatus(h)).toBe('completed');
  });
});
