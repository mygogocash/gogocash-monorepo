import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoCampaignMemberReadAdapter } from './campaign-member-read.mongo.adapter';
import { CampaignOutboxConsumerService } from './campaign-outbox-consumer.service';
import { CampaignRecipientSchema } from './schemas/campaign-recipient.schema';
import { EmailDeliveryError } from 'src/email/email-delivery-error';

const CAMPAIGN_ID = new Types.ObjectId();

/**
 * Hand-rolled model stubs rather than an in-memory Mongo: what is under test is
 * the ORDER of the guards (status re-read, opt-in check, claim, dispatch), and
 * stubs make "was this member dispatched to twice?" a direct assertion.
 */
function harness(options: {
  batch?: Record<string, unknown> | null;
  /** The send state the port answers; `null` is a campaign with no row. */
  campaign?: Record<string, unknown> | null;
  users?: Types.ObjectId[];
  optedIn?: Types.ObjectId[];
  emailUsers?: Array<{ id: Types.ObjectId; email: string }>;
  alreadyClaimed?: Set<string>;
  onStatusRead?: (call: number) => Record<string, unknown> | undefined;
  /** Members with `marketing_in_app_enabled: true` / `false`. */
  promoConsent?: Types.ObjectId[];
  promoRefused?: Types.ObjectId[];
  /** Inbox rows already written, as `${campaign}:${user}`. */
  inboxItems?: Set<string>;
  /**
   * Promotional push cap slots already taken, as ledger idempotency keys.
   * Shared between harnesses to model two campaigns on one day.
   */
  capSlots?: Set<string>;
  /** What the push dispatcher reports for every member. */
  pushStatus?: string;
  /** No email transport injected (both are `@Optional`). */
  noEmailTransport?: boolean;
}) {
  const sendToken = 'token-1';
  const claimed = new Set(options.alreadyClaimed ?? []);
  const dispatched: string[] = [];
  /**
   * Every write the service made on its batch row, in order: the port method
   * it really called and the arguments it really gave.
   */
  const outboxWrites: Array<{
    method: 'complete' | 'parkUntil' | 'settle';
    args: unknown[];
  }> = [];
  const enqueued: Record<string, unknown>[] = [];
  /** Every `finishSending` the service made, as it was given. */
  const finishes: Array<{ id: unknown; sendToken: string; at: unknown }> = [];
  /** Every `addDispatched` the service made, as it was given. */
  const dispatchedAdds: Array<{ id: unknown; count: number }> = [];
  let statusReads = 0;
  const statusReadIds: unknown[] = [];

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

  // The campaign outbox port (#6400 Part 15). Its queries are pinned in
  // `campaign-outbox.mongo.adapter.spec.ts`. The fake records the method the
  // service called and the arguments it was given, and decides nothing about
  // what the row becomes: `parkUntil` promises `retryable` and one attempt
  // given back, `complete` promises `completed`, and `settle` is given the
  // status itself.
  const outbox = {
    claimNext: jest.fn().mockResolvedValue(leasedRow),
    complete: jest.fn((...args: unknown[]) => {
      outboxWrites.push({ method: 'complete', args });
      return Promise.resolve('applied');
    }),
    parkUntil: jest.fn((...args: unknown[]) => {
      outboxWrites.push({ method: 'parkUntil', args });
      return Promise.resolve('applied');
    }),
    settle: jest.fn((...args: unknown[]) => {
      outboxWrites.push({ method: 'settle', args });
      return Promise.resolve('applied');
    }),
    pruneCompleted: jest.fn().mockResolvedValue(0),
  };

  // The notification campaign port (#6400 Part 19). Its queries are pinned in
  // `notification-campaign.mongo.adapter.spec.ts` and the shared contract. The
  // fake answers the row the test describes (or `null`), and records what the
  // service asked: the id read, the count added, the token and time given to
  // the compare-and-set.
  const baseCampaign = {
    _id: CAMPAIGN_ID,
    market: 'TH',
    status: 'sending',
    send_token: sendToken,
    copy: { en: { title: 'EN', body: 'EN body' } },
    audience: {},
    ...(options.campaign ?? {}),
  };
  const campaignData = {
    readSendState: jest.fn((id: unknown) => {
      statusReads += 1;
      statusReadIds.push(id);
      if (options.campaign === null) return Promise.resolve(null);
      const override = options.onStatusRead?.(statusReads);
      return Promise.resolve({ ...baseCampaign, ...(override ?? {}) });
    }),
    addDispatched: jest.fn((id: unknown, count: number) => {
      dispatchedAdds.push({ id, count });
      return Promise.resolve();
    }),
    finishSending: jest.fn((id: unknown, token: string, at: unknown) => {
      finishes.push({ id, sendToken: token, at });
      return Promise.resolve<'applied' | 'lost'>('applied');
    }),
  };

  // The campaign recipient port (#6400 Part 17), standing in for the unique
  // (campaign, member) index: a second claim of one member answers 'held'. What
  // the adapter sends for each call (the duplicate-key code, the `$set` and its
  // conditional fields) is pinned in `campaign-recipient.mongo.adapter.spec.ts`
  // and the shared contract. The fake records every claim as it was given.
  const claims: Array<Record<string, unknown>> = [];
  const recipients = {
    claimMember: jest.fn(
      (claim: { userId: Types.ObjectId } & Record<string, unknown>) => {
        claims.push(claim);
        const key = String(claim.userId);
        if (claimed.has(key))
          return Promise.resolve<'claimed' | 'held'>('held');
        claimed.add(key);
        return Promise.resolve<'claimed' | 'held'>('claimed');
      },
    ),
    recordDispatch: jest
      .fn()
      .mockResolvedValue('applied' as 'applied' | 'lost'),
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

  // The notification preference port (#6400 Part 18). What each read sends to
  // the store (the Mongoose `distinct` for the channel flags, the native
  // collection `distinct` for the promotional consent, and the schema
  // independence of the second) is pinned in
  // `notification-preference.mongo.adapter.spec.ts` and the shared contract.
  // The fakes answer the lists given in the options, whatever the chunk.
  const preferences = {
    optedInMemberIds: jest.fn(
      (_chunk: readonly Types.ObjectId[], _field: string) =>
        Promise.resolve(options.optedIn ?? []),
    ),
    inAppMarketingMemberIds: jest.fn(
      (_chunk: readonly Types.ObjectId[], value: boolean) =>
        Promise.resolve(
          value === false
            ? (options.promoRefused ?? [])
            : (options.promoConsent ?? []),
        ),
    ),
  };

  const inboxItems = options.inboxItems ?? new Set<string>();
  const updates = {
    deliver: jest.fn(
      (campaignId: Types.ObjectId, userIds: readonly Types.ObjectId[]) => {
        let inserted = 0;
        for (const userId of userIds) {
          const key = `${String(campaignId)}:${String(userId)}`;
          if (inboxItems.has(key)) continue;
          inboxItems.add(key);
          inserted += 1;
        }
        return Promise.resolve(inserted);
      },
    ),
  };

  const dispatcher = {
    dispatchToUser: jest.fn((request: { userId: string }) => {
      dispatched.push(request.userId);
      return Promise.resolve({ status: options.pushStatus ?? 'sent' });
    }),
  };

  // The notification delivery port (#6400 Part 18), standing in for the
  // ledger's unique `idempotency_key` index: a second claim of one key answers
  // 'held', which is how a taken cap slot is detected. The duplicate-key code
  // behind that answer, and the delete that gives a slot back, are pinned in
  // `notification-delivery.mongo.adapter.spec.ts` and the shared contract.
  const capSlots = options.capSlots ?? new Set<string>();
  const deliveries = {
    claimSlot: jest.fn((slot: { idempotencyKey: string }) => {
      if (capSlots.has(slot.idempotencyKey)) {
        return Promise.resolve<'claimed' | 'held'>('held');
      }
      capSlots.add(slot.idempotencyKey);
      return Promise.resolve<'claimed' | 'held'>('claimed');
    }),
    releaseSlot: jest.fn((key: string) =>
      Promise.resolve(capSlots.delete(key)),
    ),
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
    outbox as never,
    campaignData as never,
    recipients as never,
    new MongoCampaignMemberReadAdapter(userModel as never),
    preferences as never,
    deliveries as never,
    dispatcher as never,
    campaigns as never,
    updates as never,
    options.noEmailTransport ? undefined : (emailService as never),
    options.noEmailTransport ? undefined : (branded as never),
  );

  return {
    service,
    capSlots,
    deliveries,
    preferences,
    dispatched,
    emailed,
    outboxWrites,
    leasedId: leasedRow?._id,
    enqueued,
    finishes,
    dispatchedAdds,
    campaignData,
    statusReadIds,
    outbox,
    recipients,
    claims,
    dispatcher,
    campaigns,
    emailService,
    updates,
    inboxItems,
    statusReads: () => statusReads,
  };
}

type Harness = ReturnType<typeof harness>;

/**
 * The last write the service made on its batch row: the port method it called
 * and, for `settle`, the status it passed (the third argument). `complete` and
 * `parkUntil` carry no status argument: the port fixes what they write.
 */
const lastWrite = (h: Harness): unknown => {
  const write = h.outboxWrites[h.outboxWrites.length - 1];
  if (!write) return undefined;
  return write.method === 'settle'
    ? { method: 'settle', status: write.args[2] }
    : { method: write.method };
};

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
    ).toBeLessThan(h.outbox.claimNext.mock.invocationCallOrder[0]);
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
    // Parked: retryable again, with the lease's attempt given back.
    expect(h.outboxWrites[0]).toMatchObject({
      method: 'parkUntil',
      args: [h.leasedId, expect.any(String), expect.any(Date)],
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
    // #5724 slice 3.1: every send is tagged.
    expect(h.emailService.sendEmail.mock.calls[0][0]).toMatchObject({
      tags: { event: 'campaign', category: 'campaign' },
    });
    // #5722 review round 1: the Resend key is derived from the (campaign,
    // member) claim, so a replay of the same email within Resend's 24 hours
    // is answered with the first result instead of a second email.
    expect(h.emailService.sendEmail.mock.calls[0][0]).toMatchObject({
      idempotencyKey: `campaign:${String(CAMPAIGN_ID)}:email:${String(user)}`,
    });
    // A sent email records no failure kind.
    expect(h.recipients.recordDispatch).toHaveBeenCalledWith(
      CAMPAIGN_ID,
      user,
      { status: 'sent' },
    );
  });

  it.each([
    ['rate_limited', new EmailDeliveryError('rate_limited'), 'rate_limited'],
    ['network', new EmailDeliveryError('network'), 'network'],
    ['an unclassified throw', new Error('render broke'), 'internal'],
  ])(
    'given the campaign email fails with %s > then the recipient row records that email failure kind (#5722 review round 1)',
    async (_label, failure, kind) => {
      const user = new Types.ObjectId();
      const h = harness({
        users: [user],
        optedIn: [user],
        emailUsers: [{ id: user, email: 'member@example.com' }],
        campaign: { channels: ['email'] },
      });
      h.emailService.sendEmail.mockRejectedValueOnce(failure);

      await h.service.drainOne();

      expect(h.recipients.recordDispatch).toHaveBeenCalledWith(
        CAMPAIGN_ID,
        user,
        { status: 'skipped', emailErrorKind: kind },
      );
      // Declared, or Mongoose strips it from the `$set` before it is written.
      expect(CampaignRecipientSchema.path('email_error_kind')).toBeDefined();
    },
  );

  /**
   * #5722 (#5747 review L2): the two failures before any send say what they
   * were, like a failed send does.
   */
  it('given no email transport is wired > then the recipient row records not_configured and nothing is sent', async () => {
    const user = new Types.ObjectId();
    const h = harness({
      users: [user],
      optedIn: [user],
      emailUsers: [{ id: user, email: 'member@example.com' }],
      campaign: { channels: ['email'] },
      noEmailTransport: true,
    });

    await h.service.drainOne();

    expect(h.emailService.sendEmail).not.toHaveBeenCalled();
    expect(h.recipients.recordDispatch).toHaveBeenCalledWith(
      CAMPAIGN_ID,
      user,
      { status: 'skipped', emailErrorKind: 'not_configured' },
    );
  });

  it('given campaign copy with no usable words in any language > then the email fails with kind internal before any send', async () => {
    // Unreachable through drainOne today, which drops a campaign without
    // usable English copy first; the guard stays, so its kind is pinned here.
    const h = harness({});
    const dispatchCampaignEmail = (
      h.service as unknown as {
        dispatchCampaignEmail: (args: {
          campaignId: Types.ObjectId;
          userId: string;
          email: string;
          locale?: string;
          copy: unknown;
        }) => Promise<{ status: string; kind?: string }>;
      }
    ).dispatchCampaignEmail.bind(h.service);

    const outcome = await dispatchCampaignEmail({
      campaignId: CAMPAIGN_ID,
      userId: String(new Types.ObjectId()),
      email: 'member@example.com',
      locale: 'th',
      copy: { en: { title: ' ', body: '' } },
    });

    expect(outcome).toEqual({ status: 'failed', kind: 'internal' });
    expect(h.emailService.sendEmail).not.toHaveBeenCalled();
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
    expect(h.recipients.claimMember).toHaveBeenCalledTimes(1);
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
    expect(lastWrite(h)).toEqual({ method: 'settle', status: 'completed' });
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
    expect(lastWrite(h)).toEqual({ method: 'settle', status: 'completed' });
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
    expect(lastWrite(h)).toEqual({ method: 'settle', status: 'quarantined' });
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
    expect(lastWrite(h)).toEqual({ method: 'settle', status: 'quarantined' });
  });

  it('marks the campaign sent when the audience is exhausted', async () => {
    const h = harness({ users: [], optedIn: [] });

    await h.service.drainOne();

    // The campaign is marked sent through the port's compare-and-set, under
    // the send token the batch carries (the `$set` document is pinned in the
    // adapter spec and the contract).
    expect(h.finishes).toEqual([
      { id: CAMPAIGN_ID, sendToken: 'token-1', at: expect.any(Date) },
    ]);
    expect(h.campaigns.enqueueBatch).not.toHaveBeenCalled();
  });

  it('finishes on a short page rather than queueing a pointless empty batch', async () => {
    const users = Array.from({ length: 3 }, () => new Types.ObjectId());
    const h = harness({ users, optedIn: users });

    await h.service.drainOne();

    expect(h.campaigns.enqueueBatch).not.toHaveBeenCalled();
    expect(h.finishes).toHaveLength(1);
    expect(h.finishes[0]).toMatchObject({
      id: CAMPAIGN_ID,
      sendToken: 'token-1',
    });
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
    h.recipients.recordDispatch.mockRejectedValueOnce(new Error('mongo'));

    await expect(h.service.drainOne()).resolves.toBe(true);

    expect(h.dispatcher.dispatchToUser).toHaveBeenCalledTimes(1);
    expect(lastWrite(h)).toEqual({ method: 'complete' });
  });
});

describe('CampaignOutboxConsumerService.drainOne — "GoGoCash updates" inbox channel', () => {
  beforeEach(() => {
    process.env.CAMPAIGN_INBOX_ENABLED = '1';
  });

  afterEach(() => {
    delete process.env.CAMPAIGN_INBOX_ENABLED;
    delete process.env.PROMO_UPDATES_ENABLED;
    delete process.env.PROMO_UPDATES_CONSENT_MODE;
    delete process.env.PUSH_ENABLED;
  });

  const itemsFor = (h: Harness, userIds: Types.ObjectId[]) =>
    userIds.filter((id) =>
      h.inboxItems.has(`${String(CAMPAIGN_ID)}:${String(id)}`),
    );

  it('fans out an inbox-only campaign while push is switched off', async () => {
    const a = new Types.ObjectId();
    const b = new Types.ObjectId();
    const h = harness({
      users: [a, b],
      optedIn: [],
      campaign: { channels: ['inbox'], category: 'service' },
    });

    await h.service.drainOne();

    expect(itemsFor(h, [a, b])).toEqual([a, b]);
    expect(h.dispatcher.dispatchToUser).not.toHaveBeenCalled();
    expect(h.recipients.claimMember).toHaveBeenCalledTimes(2);
    expect(lastWrite(h)).toEqual({ method: 'complete' });
    expect(h.finishes).toHaveLength(1);
    expect(h.finishes[0]).toMatchObject({
      id: CAMPAIGN_ID,
      sendToken: 'token-1',
    });
  });

  it('does not park an inbox + push campaign on the push kill switch', async () => {
    const a = new Types.ObjectId();
    const h = harness({
      users: [a],
      optedIn: [a],
      campaign: { channels: ['push', 'inbox'], category: 'service' },
    });

    await h.service.drainOne();

    expect(itemsFor(h, [a])).toEqual([a]);
    expect(h.dispatcher.dispatchToUser).not.toHaveBeenCalled();
  });

  /*
   * dispatch_status semantics shared with the channel usage ledger (S3):
   * an in-app delivery is never a push. `dispatch_status` keeps its transport
   * meaning ('in_app' when the feed item was the only delivery), and the push
   * outcome is recorded on its own in `push_status`, which is what
   * `updates.push_sent` counts.
   */
  it('records an in-app-only delivery as in_app, never as a sent push', async () => {
    const a = new Types.ObjectId();
    const h = harness({
      users: [a],
      optedIn: [],
      campaign: { channels: ['inbox'], category: 'service' },
    });

    await h.service.drainOne();

    expect(h.recipients.recordDispatch).toHaveBeenCalledTimes(1);
    expect(h.recipients.recordDispatch).toHaveBeenCalledWith(CAMPAIGN_ID, a, {
      status: 'in_app',
    });
  });

  it('records the push outcome in push_status on an inbox + push campaign', async () => {
    process.env.PUSH_ENABLED = '1';
    const pushed = new Types.ObjectId();
    const feedOnly = new Types.ObjectId();
    const h = harness({
      users: [pushed, feedOnly],
      optedIn: [pushed],
      campaign: { channels: ['push', 'inbox'], category: 'service' },
    });

    await h.service.drainOne();

    expect(h.recipients.recordDispatch).toHaveBeenCalledWith(
      CAMPAIGN_ID,
      pushed,
      { status: 'sent', pushStatus: 'sent' },
    );
    expect(h.recipients.recordDispatch).toHaveBeenCalledWith(
      CAMPAIGN_ID,
      feedOnly,
      { status: 'in_app' },
    );
  });

  it('keeps an email send out of push_status', async () => {
    const user = new Types.ObjectId();
    const h = harness({
      users: [user],
      optedIn: [user],
      emailUsers: [{ id: user, email: 'member@example.com' }],
      campaign: { channels: ['email', 'inbox'], category: 'service' },
    });

    await h.service.drainOne();

    expect(h.recipients.recordDispatch).toHaveBeenCalledWith(
      CAMPAIGN_ID,
      user,
      { status: 'sent' },
    );
  });

  it('parks the whole batch while CAMPAIGN_INBOX_ENABLED is off, so no claim burns an inbox delivery', async () => {
    delete process.env.CAMPAIGN_INBOX_ENABLED;
    process.env.PUSH_ENABLED = '1';
    const a = new Types.ObjectId();
    const h = harness({
      users: [a],
      optedIn: [a],
      campaign: { channels: ['push', 'inbox'], category: 'service' },
    });

    await h.service.drainOne();

    expect(h.updates.deliver).not.toHaveBeenCalled();
    expect(h.recipients.claimMember).not.toHaveBeenCalled();
    expect(h.dispatcher.dispatchToUser).not.toHaveBeenCalled();
    // Parked: retryable again, with the lease's attempt given back.
    expect(h.outboxWrites[0]).toMatchObject({
      method: 'parkUntil',
      args: [h.leasedId, expect.any(String), expect.any(Date)],
    });
  });

  it('writes exactly one item per member when a batch is retried', async () => {
    process.env.PUSH_ENABLED = '1';
    const a = new Types.ObjectId();
    const b = new Types.ObjectId();
    const inboxItems = new Set<string>();
    const claimed = new Set<string>();

    const first = harness({
      users: [a, b],
      optedIn: [a, b],
      campaign: { channels: ['push', 'inbox'], category: 'service' },
      inboxItems,
      alreadyClaimed: claimed,
    });
    await first.service.drainOne();

    // The replay sees both claims already taken (the recipient ledger survives)
    // and must neither push again nor add a second inbox row.
    const replay = harness({
      users: [a, b],
      optedIn: [a, b],
      campaign: { channels: ['push', 'inbox'], category: 'service' },
      inboxItems,
      alreadyClaimed: new Set([String(a), String(b)]),
    });
    await replay.service.drainOne();

    expect(first.dispatched).toEqual([String(a), String(b)]);
    expect(replay.dispatched).toEqual([]);
    expect([...inboxItems].sort()).toEqual(
      [
        `${String(CAMPAIGN_ID)}:${String(a)}`,
        `${String(CAMPAIGN_ID)}:${String(b)}`,
      ].sort(),
    );
  });

  it('heals a crash between an earlier claim and its inbox write', async () => {
    const a = new Types.ObjectId();
    const h = harness({
      users: [a],
      optedIn: [],
      campaign: { channels: ['inbox'], category: 'service' },
      alreadyClaimed: new Set([String(a)]),
    });

    await h.service.drainOne();

    expect(itemsFor(h, [a])).toEqual([a]);
  });

  it('sends the push tap to the update card when inbox is chosen', async () => {
    process.env.PUSH_ENABLED = '1';
    const a = new Types.ObjectId();
    const h = harness({
      users: [a],
      optedIn: [a],
      campaign: {
        channels: ['push', 'inbox'],
        category: 'service',
        path: '/wallet',
      },
    });

    await h.service.drainOne();

    const request = h.dispatcher.dispatchToUser.mock.calls[0][0] as unknown as {
      payload: (locale: string) => { path?: string; body: string };
    };
    expect(request.payload('en').path).toBe(
      `/wallet/updates?focus=${String(CAMPAIGN_ID)}`,
    );
  });

  it('keeps the operator path for a push-only campaign', async () => {
    process.env.PUSH_ENABLED = '1';
    const a = new Types.ObjectId();
    const h = harness({
      users: [a],
      optedIn: [a],
      campaign: { path: '/wallet' },
    });

    await h.service.drainOne();

    const request = h.dispatcher.dispatchToUser.mock.calls[0][0] as unknown as {
      payload: (locale: string) => { path?: string };
    };
    expect(request.payload('en').path).toBe('/wallet');
    expect(h.updates.deliver).not.toHaveBeenCalled();
  });

  it('parks a promotional campaign while PROMO_UPDATES_ENABLED is off', async () => {
    const a = new Types.ObjectId();
    const h = harness({
      users: [a],
      campaign: { channels: ['inbox'], category: 'promotional' },
      promoConsent: [a],
    });

    await h.service.drainOne();

    expect(h.updates.deliver).not.toHaveBeenCalled();
    expect(h.outboxWrites[0]).toMatchObject({
      method: 'parkUntil',
      args: [h.leasedId, expect.any(String), expect.any(Date)],
    });
  });

  it('delivers promotional updates only to opted-in members by default', async () => {
    process.env.PROMO_UPDATES_ENABLED = '1';
    const consented = new Types.ObjectId();
    const silent = new Types.ObjectId();
    const h = harness({
      users: [consented, silent],
      campaign: { channels: ['inbox'], category: 'promotional' },
      promoConsent: [consented],
    });

    await h.service.drainOne();

    expect(itemsFor(h, [consented, silent])).toEqual([consented]);
    // Not claimed: a member who opts in later is simply not in this campaign.
    expect(h.recipients.claimMember).toHaveBeenCalledTimes(1);
  });

  it('in opt_out mode excludes only members who said no', async () => {
    process.env.PROMO_UPDATES_ENABLED = '1';
    process.env.PROMO_UPDATES_CONSENT_MODE = 'opt_out';
    const refused = new Types.ObjectId();
    const silent = new Types.ObjectId();
    const h = harness({
      users: [refused, silent],
      campaign: { channels: ['inbox'], category: 'promotional' },
      promoRefused: [refused],
    });

    await h.service.drainOne();

    expect(itemsFor(h, [refused, silent])).toEqual([silent]);
  });

  it('treats an unknown consent mode as opt_in', async () => {
    process.env.PROMO_UPDATES_ENABLED = '1';
    process.env.PROMO_UPDATES_CONSENT_MODE = 'OPT-OUT ';
    const silent = new Types.ObjectId();
    const h = harness({
      users: [silent],
      campaign: { channels: ['inbox'], category: 'promotional' },
    });

    await h.service.drainOne();

    expect(itemsFor(h, [silent])).toEqual([]);
  });
});

describe('CampaignOutboxConsumerService.drainOne — promotional consent read', () => {
  afterEach(() => {
    delete process.env.CAMPAIGN_INBOX_ENABLED;
    delete process.env.PROMO_UPDATES_ENABLED;
  });

  it('reads marketing_in_app_enabled through its own port method, with the same member chunk and value as before', async () => {
    // Members now write this field through PATCH `marketingInApp`. The read
    // must stay exactly what it was, so declaring the field on the schema
    // cannot change who receives a promotional item.
    process.env.CAMPAIGN_INBOX_ENABLED = '1';
    process.env.PROMO_UPDATES_ENABLED = '1';
    const member = new Types.ObjectId();
    const h = harness({
      users: [member],
      campaign: { channels: ['inbox'], category: 'promotional' },
      promoConsent: [member],
    });

    await h.service.drainOne();

    // The consent goes through its own port method (the native read inside the
    // adapter), never through the channel flags' method.
    expect(h.preferences.inAppMarketingMemberIds).toHaveBeenCalledWith(
      [member],
      true,
    );
    expect(h.preferences.optedInMemberIds).not.toHaveBeenCalled();
  });
});

describe('CampaignOutboxConsumerService.drainOne — promotional push quiet hours and daily cap', () => {
  /** Bangkok wall-clock time to the instant it names (fixed UTC+07:00). */
  const bangkok = (iso: string) => new Date(`${iso}+07:00`);
  const promoPush = { channels: ['push'], category: 'promotional' };
  const capKey = (day: string, userId: Types.ObjectId) =>
    `promo_push_cap:${day}:${String(userId)}:1`;

  beforeEach(() => {
    process.env.PUSH_ENABLED = '1';
    process.env.PROMO_UPDATES_ENABLED = '1';
  });

  afterEach(() => {
    delete process.env.PUSH_ENABLED;
    delete process.env.PROMO_UPDATES_ENABLED;
    delete process.env.CAMPAIGN_INBOX_ENABLED;
    delete process.env.PROMO_QUIET_HOURS;
    delete process.env.PROMO_PUSH_DAILY_CAP;
  });

  describe('quiet hours', () => {
    it('given a promotional push batch at 22:00 Bangkok > then it is deferred to 09:00, claiming nobody', async () => {
      const member = new Types.ObjectId();
      const h = harness({
        users: [member],
        optedIn: [member],
        campaign: promoPush,
      });

      await h.service.drainOne(bangkok('2026-10-18T22:00:00'));

      expect(h.dispatched).toEqual([]);
      expect(h.recipients.claimMember).not.toHaveBeenCalled();
      expect(h.deliveries.claimSlot).not.toHaveBeenCalled();
      // Deferred, not dropped: the same row comes back at the window's end, and
      // the wait does not burn one of its quarantine attempts.
      expect(h.outbox.parkUntil.mock.calls).toEqual([
        [h.leasedId, expect.any(String), bangkok('2026-10-19T09:00:00')],
      ]);
      expect(h.outboxWrites).toEqual([
        {
          method: 'parkUntil',
          args: [
            h.leasedId,
            expect.any(String),
            bangkok('2026-10-19T09:00:00'),
          ],
        },
      ]);
    });

    it('given 08:59 Bangkok > then the batch is deferred to 09:00 the same morning', async () => {
      const member = new Types.ObjectId();
      const h = harness({
        users: [member],
        optedIn: [member],
        campaign: promoPush,
      });

      await h.service.drainOne(bangkok('2026-10-19T08:59:00'));

      expect(h.dispatched).toEqual([]);
      expect(h.outbox.parkUntil).toHaveBeenCalledWith(
        h.leasedId,
        expect.any(String),
        bangkok('2026-10-19T09:00:00'),
      );
    });

    it.each([
      ['20:59', '2026-10-18T20:59:00'],
      ['09:00', '2026-10-19T09:00:00'],
    ])(
      'given %s Bangkok > then the promotional push sends',
      async (_label, wallClock) => {
        const member = new Types.ObjectId();
        const h = harness({
          users: [member],
          optedIn: [member],
          campaign: promoPush,
        });

        await h.service.drainOne(bangkok(wallClock));

        expect(h.dispatched).toEqual([String(member)]);
      },
    );

    it('given a service (non-promotional) push at 22:00 > then it is never held', async () => {
      const member = new Types.ObjectId();
      const h = harness({
        users: [member],
        optedIn: [member],
        campaign: { channels: ['push'], category: 'service' },
      });

      await h.service.drainOne(bangkok('2026-10-18T22:00:00'));

      expect(h.dispatched).toEqual([String(member)]);
      expect(h.deliveries.claimSlot).not.toHaveBeenCalled();
    });

    it('given a promotional inbox-only campaign at 22:00 > then it is not held, because nothing pushes', async () => {
      process.env.CAMPAIGN_INBOX_ENABLED = '1';
      const member = new Types.ObjectId();
      const h = harness({
        users: [member],
        campaign: { channels: ['inbox'], category: 'promotional' },
        promoConsent: [member],
      });

      await h.service.drainOne(bangkok('2026-10-18T22:00:00'));

      expect(h.updates.deliver).toHaveBeenCalledTimes(1);
    });

    it('given a promotion that ends before quiet hours do > then its push is not deferred past the end, and not sent', async () => {
      const member = new Types.ObjectId();
      const h = harness({
        users: [member],
        optedIn: [member],
        campaign: {
          ...promoPush,
          expires_at: bangkok('2026-10-18T23:30:00'),
        },
      });

      await h.service.drainOne(bangkok('2026-10-18T22:00:00'));

      expect(h.dispatched).toEqual([]);
      expect(h.deliveries.claimSlot).not.toHaveBeenCalled();
      // Not parked until 09:00: there is nothing left to wait for.
      expect(h.outbox.parkUntil).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        bangkok('2026-10-19T09:00:00'),
      );
    });

    it('given a deferred promotion that is still running at 09:00 > then it is parked until then', async () => {
      const member = new Types.ObjectId();
      const h = harness({
        users: [member],
        optedIn: [member],
        campaign: {
          ...promoPush,
          expires_at: bangkok('2026-10-19T18:00:00'),
        },
      });

      await h.service.drainOne(bangkok('2026-10-18T22:00:00'));

      expect(h.dispatched).toEqual([]);
      expect(h.outbox.parkUntil).toHaveBeenCalledWith(
        h.leasedId,
        expect.any(String),
        bangkok('2026-10-19T09:00:00'),
      );
    });

    it('given PROMO_QUIET_HOURS=22-7 > then 21:30 sends and 22:00 waits until 07:00', async () => {
      process.env.PROMO_QUIET_HOURS = '22-7';
      const member = new Types.ObjectId();
      const early = harness({
        users: [member],
        optedIn: [member],
        campaign: promoPush,
      });
      const late = harness({
        users: [member],
        optedIn: [member],
        campaign: promoPush,
      });

      await early.service.drainOne(bangkok('2026-10-18T21:30:00'));
      await late.service.drainOne(bangkok('2026-10-18T22:00:00'));

      expect(early.dispatched).toEqual([String(member)]);
      expect(late.dispatched).toEqual([]);
      expect(late.outbox.parkUntil).toHaveBeenCalledWith(
        late.leasedId,
        expect.any(String),
        bangkok('2026-10-19T07:00:00'),
      );
    });
  });

  describe('daily cap', () => {
    it("given a first promotional push today > then it takes the member's one slot and sends", async () => {
      const member = new Types.ObjectId();
      const h = harness({
        users: [member],
        optedIn: [member],
        campaign: promoPush,
      });

      await h.service.drainOne(bangkok('2026-10-18T10:00:00'));

      expect(h.dispatched).toEqual([String(member)]);
      expect(h.deliveries.claimSlot).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: member,
          idempotencyKey: capKey('2026-10-18', member),
        }),
      );
    });

    it('given a second promotional campaign the same Bangkok day > then the member is skipped and the skip is recorded', async () => {
      const capped = new Types.ObjectId();
      const fresh = new Types.ObjectId();
      const capSlots = new Set<string>();
      const first = harness({
        users: [capped],
        optedIn: [capped],
        campaign: promoPush,
        capSlots,
      });
      const second = harness({
        users: [capped, fresh],
        optedIn: [capped, fresh],
        campaign: promoPush,
        capSlots,
      });

      await first.service.drainOne(bangkok('2026-10-18T10:00:00'));
      await second.service.drainOne(bangkok('2026-10-18T19:00:00'));

      expect(first.dispatched).toEqual([String(capped)]);
      expect(second.dispatched).toEqual([String(fresh)]);
      // Skipped, not deferred: claimed so it is never retried, and marked so an
      // operator can count it.
      expect(second.recipients.recordDispatch).toHaveBeenCalledWith(
        CAMPAIGN_ID,
        capped,
        { status: 'skipped_daily_cap', pushStatus: 'skipped_daily_cap' },
      );
    });

    it("given yesterday's slot is taken > then a new Bangkok day allows one again", async () => {
      const member = new Types.ObjectId();
      const h = harness({
        users: [member],
        optedIn: [member],
        campaign: promoPush,
        capSlots: new Set([capKey('2026-10-18', member)]),
      });

      await h.service.drainOne(bangkok('2026-10-19T09:00:00'));

      expect(h.dispatched).toEqual([String(member)]);
    });

    it('given PROMO_PUSH_DAILY_CAP=2 > then a second push the same day still sends and a third does not', async () => {
      process.env.PROMO_PUSH_DAILY_CAP = '2';
      const member = new Types.ObjectId();
      const capSlots = new Set<string>();
      const run = async () => {
        const h = harness({
          users: [member],
          optedIn: [member],
          campaign: promoPush,
          capSlots,
        });
        await h.service.drainOne(bangkok('2026-10-18T12:00:00'));
        return h.dispatched.length;
      };

      expect(await run()).toBe(1);
      expect(await run()).toBe(1);
      expect(await run()).toBe(0);
    });

    it('given PROMO_PUSH_DAILY_CAP=0 > then no promotional push sends and the skip is recorded', async () => {
      process.env.PROMO_PUSH_DAILY_CAP = '0';
      const member = new Types.ObjectId();
      const h = harness({
        users: [member],
        optedIn: [member],
        campaign: promoPush,
      });

      await h.service.drainOne(bangkok('2026-10-18T12:00:00'));

      expect(h.dispatched).toEqual([]);
      expect(h.recipients.recordDispatch).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ pushStatus: 'skipped_daily_cap' }),
      );
    });

    it('given a capped member on an inbox + push campaign > then the feed item still lands and only the push is skipped', async () => {
      process.env.CAMPAIGN_INBOX_ENABLED = '1';
      const member = new Types.ObjectId();
      const h = harness({
        users: [member],
        optedIn: [member],
        promoConsent: [member],
        campaign: { channels: ['inbox', 'push'], category: 'promotional' },
        capSlots: new Set([capKey('2026-10-18', member)]),
      });

      await h.service.drainOne(bangkok('2026-10-18T12:00:00'));

      expect(h.dispatched).toEqual([]);
      expect(h.updates.deliver).toHaveBeenCalledWith(CAMPAIGN_ID, [member]);
      expect(h.recipients.recordDispatch).toHaveBeenCalledWith(
        CAMPAIGN_ID,
        member,
        { status: 'in_app', pushStatus: 'skipped_daily_cap' },
      );
    });

    it('given the push reached no device > then the slot is handed back, because nothing was sent', async () => {
      const member = new Types.ObjectId();
      const h = harness({
        users: [member],
        optedIn: [member],
        campaign: promoPush,
        pushStatus: 'skipped_no_devices',
      });

      await h.service.drainOne(bangkok('2026-10-18T12:00:00'));

      expect(h.deliveries.releaseSlot).toHaveBeenCalledWith(
        capKey('2026-10-18', member),
      );
      expect(h.capSlots.size).toBe(0);
    });

    it('given the push was attempted and failed > then the slot is kept, because a retry may still deliver it', async () => {
      const member = new Types.ObjectId();
      const h = harness({
        users: [member],
        optedIn: [member],
        campaign: promoPush,
        pushStatus: 'failed',
      });

      await h.service.drainOne(bangkok('2026-10-18T12:00:00'));

      expect(h.deliveries.releaseSlot).not.toHaveBeenCalled();
      expect(h.capSlots.has(capKey('2026-10-18', member))).toBe(true);
    });

    it('given a recipient another attempt already claimed > then no cap slot is spent on it', async () => {
      const member = new Types.ObjectId();
      const h = harness({
        users: [member],
        optedIn: [member],
        campaign: promoPush,
        alreadyClaimed: new Set([String(member)]),
      });

      await h.service.drainOne(bangkok('2026-10-18T12:00:00'));

      expect(h.deliveries.claimSlot).not.toHaveBeenCalled();
    });

    it('given a service push > then the cap never applies', async () => {
      const member = new Types.ObjectId();
      const h = harness({
        users: [member],
        optedIn: [member],
        campaign: { channels: ['push'], category: 'service' },
        capSlots: new Set([capKey('2026-10-18', member)]),
      });

      await h.service.drainOne(bangkok('2026-10-18T12:00:00'));

      expect(h.dispatched).toEqual([String(member)]);
    });
  });
});

/**
 * #6400 Part 15: the clock stays in the service. Each date the service hands
 * the outbox port is one it took itself (the caller's `now`, the wall clock at
 * the write, or the retention cutoff), never one the adapter makes. Only Date
 * is faked, so the wall clock differs from the `now` the drain is given.
 */
describe('CampaignOutboxConsumerService outbox port arguments (#6400 Part 15)', () => {
  const WALL = new Date('2026-11-16T12:00:00.000Z');
  const GIVEN_NOW = new Date('2026-11-16T10:00:00.000Z');

  beforeEach(() => {
    process.env.PUSH_ENABLED = '1';
    jest.useFakeTimers({
      now: WALL,
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'requestIdleCallback',
        'cancelIdleCallback',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    delete process.env.PUSH_ENABLED;
    delete process.env.CRON_ENABLED;
    delete process.env.NOTIFICATION_CAMPAIGNS_ENABLED;
  });

  const tokenOf = (h: Harness): string => {
    const [claim] = h.outbox.claimNext.mock.calls[0] as unknown as [
      { leaseToken: string },
    ];
    return claim.leaseToken;
  };

  it('claims with the now it was given, a fresh token and a lease of 120 seconds from that now', async () => {
    const h = harness({ batch: null });
    await h.service.drainOne(GIVEN_NOW);
    expect(h.outbox.claimNext).toHaveBeenCalledTimes(1);
    expect(h.outbox.claimNext).toHaveBeenCalledWith({
      leaseToken: expect.stringMatching(/^[0-9a-f-]{36}$/),
      now: GIVEN_NOW,
      leaseExpiresAt: new Date(GIVEN_NOW.getTime() + 120_000),
    });
  });

  it('claims with the wall clock when it is given no now', async () => {
    const h = harness({ batch: null });
    await h.service.drainOne();
    expect(h.outbox.claimNext).toHaveBeenCalledWith(
      expect.objectContaining({
        now: WALL,
        leaseExpiresAt: new Date(WALL.getTime() + 120_000),
      }),
    );
  });

  it('completes a dispatched batch with the id, the claim token, the wall clock at the write and the dispatched count', async () => {
    const a = new Types.ObjectId();
    const b = new Types.ObjectId();
    const h = harness({ users: [a, b], optedIn: [a, b] });
    await h.service.drainOne(GIVEN_NOW);
    expect(h.outbox.complete).toHaveBeenCalledTimes(1);
    expect(h.outbox.complete).toHaveBeenCalledWith(h.leasedId, tokenOf(h), {
      at: WALL,
      dispatched: 2,
    });
  });

  it('settles a drained batch as completed with the class drained and the wall clock at the write', async () => {
    const h = harness({ users: [], optedIn: [] });
    await h.service.drainOne(GIVEN_NOW);
    expect(h.outbox.settle).toHaveBeenCalledTimes(1);
    expect(h.outbox.settle).toHaveBeenCalledWith(
      h.leasedId,
      tokenOf(h),
      'completed',
      { at: WALL, errorClass: 'drained' },
    );
  });

  it('quarantines a batch that has used its attempts, with the class attempts_exhausted', async () => {
    const h = harness({ batch: { attempts: 4 } });
    await h.service.drainOne(GIVEN_NOW);
    expect(h.outbox.settle).toHaveBeenCalledWith(
      h.leasedId,
      tokenOf(h),
      'quarantined',
      { at: WALL, errorClass: 'attempts_exhausted' },
    );
    expect(h.outbox.complete).not.toHaveBeenCalled();
  });

  it('parks a batch for the kill switch until 15 seconds after the now it was given', async () => {
    delete process.env.PUSH_ENABLED;
    const user = new Types.ObjectId();
    const h = harness({ users: [user], optedIn: [user] });
    await h.service.drainOne(GIVEN_NOW);
    expect(h.outbox.parkUntil).toHaveBeenCalledWith(
      h.leasedId,
      tokenOf(h),
      new Date(GIVEN_NOW.getTime() + 15_000),
    );
  });

  it('prunes completed batches older than 7 days before the wall clock, once per scheduled drain', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.NOTIFICATION_CAMPAIGNS_ENABLED = '1';
    const h = harness({ batch: null });
    await h.service.scheduledDrain();
    expect(h.outbox.pruneCompleted).toHaveBeenCalledTimes(1);
    expect(h.outbox.pruneCompleted).toHaveBeenCalledWith(
      new Date(WALL.getTime() - 7 * 24 * 60 * 60_000),
    );
  });

  it('does not prune when the claim fails, and the failure is not rethrown', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.NOTIFICATION_CAMPAIGNS_ENABLED = '1';
    const h = harness({ batch: null });
    h.outbox.claimNext.mockRejectedValue(new Error('store down'));
    await expect(h.service.scheduledDrain()).resolves.toBeUndefined();
    expect(h.outbox.pruneCompleted).not.toHaveBeenCalled();
  });
});

/**
 * #6400 Part 17: the claim and the dispatch result go through the recipient
 * port. The service keeps its clock read (`claimedAt` is the wall clock at the
 * claim, not the `now` the drain was given), maps `'held'` to "skip this
 * member", and ignores the answer of the dispatch-result write. Only Date is
 * faked.
 */
describe('CampaignOutboxConsumerService recipient port arguments (#6400 Part 17)', () => {
  const WALL = new Date('2026-11-16T12:00:00.000Z');
  const GIVEN_NOW = new Date('2026-11-16T10:00:00.000Z');

  beforeEach(() => {
    process.env.PUSH_ENABLED = '1';
    jest.useFakeTimers({
      now: WALL,
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'requestIdleCallback',
        'cancelIdleCallback',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    delete process.env.PUSH_ENABLED;
  });

  it('claims each member with the campaign, the member, the send token of the batch and the wall clock at the claim, not the now the drain was given', async () => {
    const a = new Types.ObjectId();
    const b = new Types.ObjectId();
    const h = harness({ users: [a, b], optedIn: [a, b] });

    await h.service.drainOne(GIVEN_NOW);

    expect(h.recipients.claimMember).toHaveBeenCalledTimes(2);
    expect(h.claims).toEqual([
      {
        campaignId: CAMPAIGN_ID,
        userId: a,
        sendToken: expect.any(String),
        claimedAt: WALL,
      },
      {
        campaignId: CAMPAIGN_ID,
        userId: b,
        sendToken: expect.any(String),
        claimedAt: WALL,
      },
    ]);
    expect(h.claims[0].sendToken).toBe(h.claims[1].sendToken);
    expect(String(h.claims[0].sendToken).length).toBeGreaterThan(0);
  });

  it('takes the claim before any send, for every member of the batch', async () => {
    const members = [
      new Types.ObjectId(),
      new Types.ObjectId(),
      new Types.ObjectId(),
      new Types.ObjectId(),
    ];
    const h = harness({
      users: members,
      optedIn: members,
      emailUsers: members.map((id) => ({
        id,
        email: `${String(id)}@example.com`,
      })),
      campaign: { channels: ['push', 'email'] },
    });

    await h.service.drainOne(GIVEN_NOW);

    const claimOrderOf = (id: Types.ObjectId) => {
      const calls = h.recipients.claimMember.mock.calls;
      const at = calls.findIndex(
        ([claim]) => String(claim.userId) === String(id),
      );
      expect(at).toBeGreaterThanOrEqual(0);
      return h.recipients.claimMember.mock.invocationCallOrder[at];
    };
    const pushOrderOf = (id: Types.ObjectId) => {
      const at = h.dispatcher.dispatchToUser.mock.calls.findIndex(
        ([request]) => request.userId === String(id),
      );
      expect(at).toBeGreaterThanOrEqual(0);
      return h.dispatcher.dispatchToUser.mock.invocationCallOrder[at];
    };
    const emailOrderOf = (id: Types.ObjectId) => {
      const at = h.emailService.sendEmail.mock.calls.findIndex(
        ([options]) => options.to === `${String(id)}@example.com`,
      );
      expect(at).toBeGreaterThanOrEqual(0);
      return h.emailService.sendEmail.mock.invocationCallOrder[at];
    };

    expect(h.recipients.claimMember).toHaveBeenCalledTimes(members.length);
    expect(h.dispatcher.dispatchToUser).toHaveBeenCalledTimes(members.length);
    expect(h.emailService.sendEmail).toHaveBeenCalledTimes(members.length);
    for (const member of members) {
      expect(claimOrderOf(member)).toBeLessThan(pushOrderOf(member));
      expect(claimOrderOf(member)).toBeLessThan(emailOrderOf(member));
    }
  });

  it('skips a member whose claim answers held: no push, no email, no result written, and not counted as dispatched', async () => {
    const held = new Types.ObjectId();
    const fresh = new Types.ObjectId();
    const h = harness({
      users: [held, fresh],
      optedIn: [held, fresh],
      emailUsers: [
        { id: held, email: 'held@example.com' },
        { id: fresh, email: 'fresh@example.com' },
      ],
      campaign: { channels: ['push', 'email'] },
      alreadyClaimed: new Set([String(held)]),
    });

    await h.service.drainOne(GIVEN_NOW);

    expect(h.recipients.claimMember).toHaveBeenCalledTimes(2);
    expect(h.dispatched).toEqual([String(fresh)]);
    expect(h.emailed).toEqual(['fresh@example.com']);
    expect(h.recipients.recordDispatch).toHaveBeenCalledTimes(1);
    expect(h.recipients.recordDispatch).toHaveBeenCalledWith(
      CAMPAIGN_ID,
      fresh,
      expect.objectContaining({ status: 'sent' }),
    );
    expect(h.outbox.complete).toHaveBeenCalledWith(
      h.leasedId,
      expect.any(String),
      { at: WALL, dispatched: 1 },
    );
  });

  it('lets a claim failure out of the drain, sends nothing to that member and does not complete the batch', async () => {
    const user = new Types.ObjectId();
    const h = harness({ users: [user], optedIn: [user] });
    const failure = new Error('store down');
    h.recipients.claimMember.mockRejectedValueOnce(failure);

    await expect(h.service.drainOne(GIVEN_NOW)).rejects.toBe(failure);

    expect(h.dispatcher.dispatchToUser).not.toHaveBeenCalled();
    expect(h.recipients.recordDispatch).not.toHaveBeenCalled();
    expect(h.outbox.complete).not.toHaveBeenCalled();
    expect(h.outbox.settle).not.toHaveBeenCalled();
  });

  it('logs a warning when the dispatch result cannot be written, keeps recording the next members and still completes the batch', async () => {
    const a = new Types.ObjectId();
    const b = new Types.ObjectId();
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const h = harness({ users: [a, b], optedIn: [a, b] });
    h.recipients.recordDispatch.mockRejectedValueOnce(new Error('mongo'));

    await expect(h.service.drainOne(GIVEN_NOW)).resolves.toBe(true);

    expect(h.dispatched).toEqual([String(a), String(b)]);
    expect(h.recipients.recordDispatch).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain(
      `Could not persist dispatch_status for campaign ${String(CAMPAIGN_ID)} user ${String(a)}`,
    );
    expect(h.outbox.complete).toHaveBeenCalledWith(
      h.leasedId,
      expect.any(String),
      { at: WALL, dispatched: 2 },
    );
  });

  it('ignores the answer of the dispatch-result write: a lost row does not fail the batch or log a warning', async () => {
    const user = new Types.ObjectId();
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const h = harness({ users: [user], optedIn: [user] });
    h.recipients.recordDispatch.mockResolvedValue('lost');

    await expect(h.service.drainOne(GIVEN_NOW)).resolves.toBe(true);

    expect(h.outbox.complete).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });
});

/**
 * #6400 Part 18: the promotional push cap slots and the member-id reads, now
 * behind `NotificationDeliveryPort` and `NotificationPreferencePort`. The
 * service keeps the loop over the candidate keys, the clock (`now` is the
 * drain's own), the warning on a failed release, and the opt-in or opt-out
 * arithmetic; the ports hold the single calls.
 */
describe('CampaignOutboxConsumerService delivery and preference port arguments (#6400 Part 18)', () => {
  const bangkok = (iso: string) => new Date(`${iso}+07:00`);
  const promoPush = { channels: ['push'], category: 'promotional' };
  const NOON = bangkok('2026-10-18T12:00:00');
  const capKey = (userId: Types.ObjectId, slot: number) =>
    `promo_push_cap:2026-10-18:${String(userId)}:${slot}`;

  beforeEach(() => {
    process.env.PUSH_ENABLED = '1';
    process.env.PROMO_UPDATES_ENABLED = '1';
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env.PUSH_ENABLED;
    delete process.env.PROMO_UPDATES_ENABLED;
    delete process.env.PROMO_UPDATES_CONSENT_MODE;
    delete process.env.PROMO_PUSH_DAILY_CAP;
    delete process.env.CAMPAIGN_INBOX_ENABLED;
  });

  it('claims a slot with the member, the event key, the channel, the key and the now the drain was given', async () => {
    const member = new Types.ObjectId();
    const h = harness({
      users: [member],
      optedIn: [member],
      campaign: promoPush,
    });

    await h.service.drainOne(NOON);

    expect(h.deliveries.claimSlot).toHaveBeenCalledTimes(1);
    expect(h.deliveries.claimSlot.mock.calls[0]).toStrictEqual([
      {
        userId: member,
        eventKey: 'campaign.promotional_push',
        channel: 'promo_push_cap',
        idempotencyKey: capKey(member, 1),
        sentAt: NOON,
      },
    ]);
  });

  it('stops the slot loop at the first claimed answer and uses that key', async () => {
    process.env.PROMO_PUSH_DAILY_CAP = '3';
    const member = new Types.ObjectId();
    const h = harness({
      users: [member],
      optedIn: [member],
      campaign: promoPush,
      pushStatus: 'skipped_no_devices',
    });

    await h.service.drainOne(NOON);

    // Key 1 was free: keys 2 and 3 are never tried.
    expect(
      h.deliveries.claimSlot.mock.calls.map(([slot]) => slot.idempotencyKey),
    ).toEqual([capKey(member, 1)]);
    // The key that was claimed is the one handed back.
    expect(h.deliveries.releaseSlot).toHaveBeenCalledWith(capKey(member, 1));
  });

  it('goes on to the next key after a held answer, and the key it finally claims is the one used', async () => {
    process.env.PROMO_PUSH_DAILY_CAP = '3';
    const member = new Types.ObjectId();
    const h = harness({
      users: [member],
      optedIn: [member],
      campaign: promoPush,
      capSlots: new Set([capKey(member, 1)]),
      pushStatus: 'skipped_no_devices',
    });

    await h.service.drainOne(NOON);

    expect(
      h.deliveries.claimSlot.mock.calls.map(([slot]) => slot.idempotencyKey),
    ).toEqual([capKey(member, 1), capKey(member, 2)]);
    expect(h.dispatched).toEqual([String(member)]);
    expect(h.deliveries.releaseSlot).toHaveBeenCalledTimes(1);
    expect(h.deliveries.releaseSlot).toHaveBeenCalledWith(capKey(member, 2));
  });

  it('answers null when every key is held: every key is tried once, the push is skipped by the cap, and nothing is released', async () => {
    process.env.PROMO_PUSH_DAILY_CAP = '2';
    const member = new Types.ObjectId();
    const h = harness({
      users: [member],
      optedIn: [member],
      campaign: promoPush,
      capSlots: new Set([capKey(member, 1), capKey(member, 2)]),
    });

    await h.service.drainOne(NOON);

    expect(
      h.deliveries.claimSlot.mock.calls.map(([slot]) => slot.idempotencyKey),
    ).toEqual([capKey(member, 1), capKey(member, 2)]);
    expect(h.dispatched).toEqual([]);
    expect(h.deliveries.releaseSlot).not.toHaveBeenCalled();
    expect(h.recipients.recordDispatch).toHaveBeenCalledWith(
      CAMPAIGN_ID,
      member,
      { status: 'skipped_daily_cap', pushStatus: 'skipped_daily_cap' },
    );
  });

  it('lets a claim failure out of the drain: no push to that member, no result written, the batch is not completed', async () => {
    const member = new Types.ObjectId();
    const h = harness({
      users: [member],
      optedIn: [member],
      campaign: promoPush,
    });
    const failure = new Error('ledger down');
    h.deliveries.claimSlot.mockRejectedValueOnce(failure);

    await expect(h.service.drainOne(NOON)).rejects.toBe(failure);

    expect(h.dispatched).toEqual([]);
    expect(h.recipients.recordDispatch).not.toHaveBeenCalled();
    expect(h.outbox.complete).not.toHaveBeenCalled();
  });

  it('a release that throws only warns: the batch still completes and the result is still written', async () => {
    const member = new Types.ObjectId();
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const h = harness({
      users: [member],
      optedIn: [member],
      campaign: promoPush,
      pushStatus: 'skipped_no_devices',
    });
    h.deliveries.releaseSlot.mockRejectedValueOnce(new TypeError('socket'));

    await expect(h.service.drainOne(NOON)).resolves.toBe(true);

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toBe(
      'Could not release a promotional push cap slot: TypeError',
    );
    expect(h.recipients.recordDispatch).toHaveBeenCalledTimes(1);
    expect(h.outbox.complete).toHaveBeenCalledTimes(1);
  });

  it('a release that throws something that is not an Error warns with an unknown error', async () => {
    const member = new Types.ObjectId();
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const h = harness({
      users: [member],
      optedIn: [member],
      campaign: promoPush,
      pushStatus: 'skipped_no_devices',
    });
    h.deliveries.releaseSlot.mockRejectedValueOnce('boom');

    await expect(h.service.drainOne(NOON)).resolves.toBe(true);

    expect(String(warn.mock.calls[0][0])).toBe(
      'Could not release a promotional push cap slot: unknown error',
    );
  });

  it('reads the push opt-in with the chunk of 25 and push_enabled, one read per chunk', async () => {
    const members = Array.from({ length: 30 }, () => new Types.ObjectId());
    const h = harness({
      users: members,
      optedIn: [],
      campaign: { channels: ['push'], category: 'service' },
    });

    await h.service.drainOne(NOON);

    expect(h.preferences.optedInMemberIds.mock.calls).toEqual([
      [members.slice(0, 25), 'push_enabled'],
      [members.slice(25), 'push_enabled'],
    ]);
  });

  it('reads the email opt-in with email_enabled, and looks nobody up and sends no email when the read answers no member', async () => {
    const no = new Types.ObjectId();
    const h = harness({
      users: [no],
      optedIn: [],
      emailUsers: [{ id: no, email: 'no@example.com' }],
      campaign: { channels: ['email'] },
    });

    await h.service.drainOne(NOON);

    expect(h.preferences.optedInMemberIds).toHaveBeenCalledWith(
      [no],
      'email_enabled',
    );
    expect(h.emailed).toEqual([]);
    expect(h.recipients.claimMember).not.toHaveBeenCalled();
  });

  it('reads the email opt-in with email_enabled, and emails a member the read answers', async () => {
    const yes = new Types.ObjectId();
    const h = harness({
      users: [yes],
      optedIn: [yes],
      emailUsers: [{ id: yes, email: 'yes@example.com' }],
      campaign: { channels: ['email'] },
    });

    await h.service.drainOne(NOON);

    expect(h.preferences.optedInMemberIds).toHaveBeenCalledWith(
      [yes],
      'email_enabled',
    );
    expect(h.emailed).toEqual(['yes@example.com']);
  });

  it('turns the ids the port answers into strings: a push goes to a member whose id the port answers as an ObjectId', async () => {
    const member = new Types.ObjectId();
    const h = harness({ users: [member], optedIn: [member] });

    await h.service.drainOne(NOON);

    expect(h.dispatched).toEqual([String(member)]);
  });

  describe('the promotional inbox consent', () => {
    const inboxPromo = { channels: ['inbox'], category: 'promotional' };

    beforeEach(() => {
      process.env.CAMPAIGN_INBOX_ENABLED = '1';
    });

    it('opt-in mode asks for true and keeps only the matched members', async () => {
      const yes = new Types.ObjectId();
      const silent = new Types.ObjectId();
      const refused = new Types.ObjectId();
      const h = harness({
        users: [yes, silent, refused],
        campaign: inboxPromo,
        promoConsent: [yes],
        promoRefused: [refused],
      });

      await h.service.drainOne(NOON);

      expect(h.preferences.inAppMarketingMemberIds).toHaveBeenCalledWith(
        [yes, silent, refused],
        true,
      );
      expect(h.updates.deliver).toHaveBeenCalledWith(CAMPAIGN_ID, [yes]);
    });

    it('opt-out mode asks for false and subtracts the matched members from the chunk', async () => {
      process.env.PROMO_UPDATES_CONSENT_MODE = 'opt_out';
      const yes = new Types.ObjectId();
      const silent = new Types.ObjectId();
      const refused = new Types.ObjectId();
      const h = harness({
        users: [yes, silent, refused],
        campaign: inboxPromo,
        promoConsent: [yes],
        promoRefused: [refused],
      });

      await h.service.drainOne(NOON);

      expect(h.preferences.inAppMarketingMemberIds).toHaveBeenCalledWith(
        [yes, silent, refused],
        false,
      );
      expect(h.updates.deliver).toHaveBeenCalledWith(CAMPAIGN_ID, [
        yes,
        silent,
      ]);
    });

    it('a service campaign reads no consent at all', async () => {
      const a = new Types.ObjectId();
      const h = harness({
        users: [a],
        campaign: { channels: ['inbox'], category: 'service' },
      });

      await h.service.drainOne(NOON);

      expect(h.preferences.inAppMarketingMemberIds).not.toHaveBeenCalled();
      expect(h.updates.deliver).toHaveBeenCalledWith(CAMPAIGN_ID, [a]);
    });

    it('lets a consent read failure out of the drain and delivers nothing', async () => {
      const a = new Types.ObjectId();
      const h = harness({ users: [a], campaign: inboxPromo });
      const failure = new Error('preferences down');
      h.preferences.inAppMarketingMemberIds.mockRejectedValueOnce(failure);

      await expect(h.service.drainOne(NOON)).rejects.toBe(failure);

      expect(h.updates.deliver).not.toHaveBeenCalled();
    });
  });
});

describe('CampaignOutboxConsumerService campaign port arguments (#6400 Part 19)', () => {
  const WALL = new Date('2026-11-16T12:00:00.000Z');
  const GIVEN_NOW = new Date('2026-11-16T10:00:00.000Z');

  beforeEach(() => {
    process.env.PUSH_ENABLED = '1';
    jest.useFakeTimers({ now: WALL, doNotFake: ['nextTick', 'setImmediate'] });
  });

  afterEach(() => {
    jest.useRealTimers();
    delete process.env.PUSH_ENABLED;
  });

  it('reads the send state of the batch campaign by its id, before the batch and before every chunk of 25', async () => {
    const users = Array.from({ length: 30 }, () => new Types.ObjectId());
    const h = harness({ users, optedIn: users });

    await h.service.drainOne(GIVEN_NOW);

    // One read before the batch, one per chunk (25 and 5).
    expect(h.statusReadIds).toEqual([CAMPAIGN_ID, CAMPAIGN_ID, CAMPAIGN_ID]);
  });

  it('settles a batch as not live when the campaign has no row, and sends nothing', async () => {
    const user = new Types.ObjectId();
    const h = harness({ users: [user], optedIn: [user], campaign: null });

    await h.service.drainOne(GIVEN_NOW);

    // The `{ _id }` default has no status and no token, so it is not live.
    expect(h.statusReads()).toBe(1);
    expect(h.dispatched).toEqual([]);
    expect(h.recipients.claimMember).not.toHaveBeenCalled();
    expect(h.campaignData.addDispatched).not.toHaveBeenCalled();
    expect(h.campaignData.finishSending).not.toHaveBeenCalled();
    expect(h.outbox.settle).toHaveBeenCalledWith(
      h.leasedId,
      expect.any(String),
      'completed',
      { at: WALL, errorClass: 'campaign_cancelled' },
    );
  });

  it('settles as not live when the row is gone between chunks, not an error', async () => {
    const users = Array.from({ length: 40 }, () => new Types.ObjectId());
    const h = harness({ users, optedIn: users });
    h.campaignData.readSendState.mockImplementation(() => {
      const reads = h.campaignData.readSendState.mock.calls.length;
      return Promise.resolve(
        reads >= 3
          ? null
          : {
              _id: CAMPAIGN_ID,
              status: 'sending',
              send_token: 'token-1',
              copy: { en: { title: 'EN', body: 'EN body' } },
              audience: {},
              market: 'TH',
            },
      );
    });

    await expect(h.service.drainOne(GIVEN_NOW)).resolves.toBe(true);

    expect(h.dispatched).toHaveLength(25);
    expect(h.campaigns.enqueueBatch).not.toHaveBeenCalled();
    expect(h.outbox.settle).toHaveBeenCalledWith(
      h.leasedId,
      expect.any(String),
      'completed',
      { at: WALL, errorClass: 'campaign_cancelled' },
    );
  });

  it('adds the dispatched count of the batch to its campaign once, after the batch', async () => {
    const users = Array.from({ length: 3 }, () => new Types.ObjectId());
    const h = harness({ users, optedIn: users });

    await h.service.drainOne(GIVEN_NOW);

    expect(h.dispatchedAdds).toEqual([{ id: CAMPAIGN_ID, count: 3 }]);
  });

  it('does not add to the dispatched count when nothing was dispatched', async () => {
    const users = Array.from({ length: 3 }, () => new Types.ObjectId());
    // Nobody opted in to push: every member is skipped and nothing dispatches.
    const h = harness({ users, optedIn: [] });

    await h.service.drainOne(GIVEN_NOW);

    expect(h.dispatched).toEqual([]);
    expect(h.campaignData.addDispatched).not.toHaveBeenCalled();
    // The short page still finishes the campaign.
    expect(h.campaignData.finishSending).toHaveBeenCalledTimes(1);
  });

  it('gives the finish the wall clock, not the now the drain was given', async () => {
    const h = harness({ users: [], optedIn: [] });

    await h.service.drainOne(GIVEN_NOW);

    expect(h.campaignData.finishSending).toHaveBeenCalledWith(
      CAMPAIGN_ID,
      'token-1',
      WALL,
    );
  });

  it('does not treat a lost finish as an error: the batch is still settled', async () => {
    const h = harness({ users: [], optedIn: [] });
    h.campaignData.finishSending.mockResolvedValue('lost');

    await expect(h.service.drainOne(GIVEN_NOW)).resolves.toBe(true);

    expect(h.outbox.settle).toHaveBeenCalledWith(
      h.leasedId,
      expect.any(String),
      'completed',
      { at: WALL, errorClass: 'drained' },
    );
  });

  it('lets a failure of the finish through, as the model write did, and leaves the batch unsettled', async () => {
    const h = harness({ users: [], optedIn: [] });
    const boom = new Error('mongo unreachable');
    h.campaignData.finishSending.mockRejectedValue(boom);

    await expect(h.service.drainOne(GIVEN_NOW)).rejects.toBe(boom);

    expect(h.outbox.settle).not.toHaveBeenCalled();
  });
});
