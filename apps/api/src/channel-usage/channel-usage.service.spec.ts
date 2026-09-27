import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  CHANNEL_USAGE_FIRST_RESPONSE_LOOKBACK_DAYS,
  CHANNEL_USAGE_FIRST_RESPONSE_SCAN_MAX,
  ChannelUsageService,
} from './channel-usage.service';

type Rows = Record<string, unknown>[];

/**
 * A fake native db. Each collection answers `aggregate` with the rows the
 * test dials in for the pipeline's purpose, so assertions can inspect the
 * exact pipeline the service sends.
 */
function fakeDb(answers: {
  supportGroups?: Rows;
  firstResponse?: Rows;
  threads?: Rows;
  campaigns?: Rows;
  inboxItems?: Rows | Error;
  recipients?: Rows;
}) {
  const calls: Array<{ collection: string; pipeline: Rows }> = [];
  const collection = jest.fn((name: string) => ({
    aggregate: jest.fn((pipeline: Rows) => {
      calls.push({ collection: name, pipeline });
      const rows = (() => {
        if (name === 'support_messages') {
          const isFirstResponse = pipeline.some((stage) => '$sort' in stage);
          return isFirstResponse
            ? (answers.firstResponse ?? [])
            : (answers.supportGroups ?? []);
        }
        if (name === 'support_threads') return answers.threads ?? [];
        if (name === 'notification_campaigns') return answers.campaigns ?? [];
        if (name === 'campaign_inbox_items') return answers.inboxItems ?? [];
        if (name === 'campaign_recipients') return answers.recipients ?? [];
        throw new Error(`unexpected collection ${name}`);
      })();
      return {
        toArray: async () => {
          if (rows instanceof Error) throw rows;
          return rows;
        },
      };
    }),
  }));
  return { db: { collection }, calls };
}

function snapshotModel(rows: Rows = []) {
  const lean = jest.fn().mockResolvedValue(rows);
  const sort = jest.fn().mockReturnValue({ lean });
  const find = jest.fn().mockReturnValue({ sort });
  return { find, sort, lean };
}

const NOW = new Date('2026-09-27T05:00:00Z');
const COST_ENV_KEYS = [
  'LINE_EXTRA_MESSAGE_PRICE_SATANG',
  'LINE_PLAN_FEE_SATANG',
  'LINE_PLAN_FREE_QUOTA',
] as const;

describe('ChannelUsageService', () => {
  const previous = Object.fromEntries(
    COST_ENV_KEYS.map((key) => [key, process.env[key]]),
  );

  beforeEach(() => {
    for (const key of COST_ENV_KEYS) delete process.env[key];
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    for (const key of COST_ENV_KEYS) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });

  function build(
    db: ReturnType<typeof fakeDb>['db'] | undefined,
    snapshots = snapshotModel(),
  ) {
    return new ChannelUsageService(
      { db } as never,
      { find: snapshots.find } as never,
    );
  }

  it('returns the requested number of Bangkok months, newest first, with zeroes when there is no data', async () => {
    const { db } = fakeDb({});
    const report = await build(db).getUsage(3, NOW);

    expect(report.months.map((m) => m.month)).toEqual([
      '2026-09',
      '2026-08',
      '2026-07',
    ]);
    expect(report.months[0]).toEqual({
      month: '2026-09',
      line: {
        quota_limit: null,
        quota_consumed: null,
        snapshot_at: null,
        inbox_push_sent: 0,
        reply_ack_sent: 0,
        inbound: 0,
      },
      messenger: { sent: 0, inbound: 0 },
      in_app: {
        member_messages: 0,
        staff_replies: 0,
        auto_replies: 0,
        threads_started: 0,
        self_serve_resolved: 0,
        median_first_response_s: null,
      },
      updates: { campaigns_sent: 0, items_delivered: 0, push_sent: 0 },
      est_line_cost: {
        amount_satang: null,
        basis: 'est',
        missing: ['overage_price', 'plan_fee', 'quota_consumed', 'free_quota'],
      },
    });
  });

  it('clamps the month count to 1..12 and defaults to 6', async () => {
    const { db } = fakeDb({});
    const service = build(db);
    expect((await service.getUsage(undefined, NOW)).months).toHaveLength(6);
    expect((await service.getUsage(99, NOW)).months).toHaveLength(12);
    expect((await service.getUsage(0, NOW)).months).toHaveLength(1);
    expect((await service.getUsage(Number.NaN, NOW)).months).toHaveLength(6);
  });

  it('groups support messages by Asia/Bangkok month inside the window', async () => {
    const { db, calls } = fakeDb({
      supportGroups: [
        {
          _id: {
            month: '2026-09',
            channel: 'line_oa',
            direction: 'outbound',
            delivery_kind: null,
            delivery_state: null,
            kind: null,
            outcome: null,
            staff: true,
          },
          count: 12,
        },
      ],
    });

    const report = await build(db).getUsage(2, NOW);

    expect(report.months[0].line.inbox_push_sent).toBe(12);
    const grouping = calls.find(
      (call) =>
        call.collection === 'support_messages' &&
        !call.pipeline.some((stage) => '$sort' in stage),
    )!;
    expect(JSON.stringify(grouping.pipeline)).toContain(
      '"timezone":"Asia/Bangkok"',
    );
    const match = grouping.pipeline[0].$match as {
      createdAt: { $gte: Date; $lt: Date };
    };
    expect(match.createdAt.$gte.toISOString()).toBe('2026-07-31T17:00:00.000Z');
    expect(match.createdAt.$lt.toISOString()).toBe('2026-09-30T17:00:00.000Z');
  });

  it('uses the latest LINE snapshot inside each Bangkok month', async () => {
    const { db } = fakeDb({});
    const snapshots = snapshotModel([
      {
        provider: 'line_oa',
        date: '2026-09-27',
        quota_type: 'limited',
        quota_value: 15000,
        total_usage: 900,
        fetched_at: new Date('2026-09-26T19:00:05Z'),
      },
      {
        provider: 'line_oa',
        date: '2026-09-26',
        quota_type: 'limited',
        quota_value: 15000,
        total_usage: 850,
        fetched_at: new Date('2026-09-25T19:00:05Z'),
      },
      {
        provider: 'line_oa',
        date: '2026-08-31',
        quota_type: 'none',
        quota_value: null,
        total_usage: 20000,
        fetched_at: new Date('2026-08-30T19:00:05Z'),
      },
    ]);

    const report = await build(db, snapshots).getUsage(2, NOW);

    expect(snapshots.find).toHaveBeenCalledWith({
      provider: 'line_oa',
      date: { $gte: '2026-08-01', $lte: '2026-09-31' },
    });
    expect(report.months[0].line).toMatchObject({
      quota_limit: 15000,
      quota_consumed: 900,
      snapshot_at: '2026-09-26T19:00:05.000Z',
    });
    expect(report.months[1].line).toMatchObject({
      quota_limit: null,
      quota_consumed: 20000,
    });
  });

  it('computes the THB estimate only when the owner has supplied the prices', async () => {
    const { db } = fakeDb({});
    const snapshots = snapshotModel([
      {
        provider: 'line_oa',
        date: '2026-09-27',
        quota_type: 'limited',
        quota_value: 15000,
        total_usage: 16000,
        fetched_at: new Date('2026-09-26T19:00:05Z'),
      },
    ]);

    process.env.LINE_PLAN_FEE_SATANG = '0';
    const unpriced = await build(db, snapshots).getUsage(1, NOW);
    expect(unpriced.months[0].est_line_cost).toEqual({
      amount_satang: null,
      basis: 'est',
      missing: ['overage_price'],
    });

    process.env.LINE_EXTRA_MESSAGE_PRICE_SATANG = '10';
    delete process.env.LINE_PLAN_FEE_SATANG;
    const overageOnly = await build(db, snapshots).getUsage(1, NOW);
    expect(overageOnly.months[0].est_line_cost).toEqual({
      amount_satang: 10_000,
      basis: 'overage_est',
      missing: ['plan_fee'],
    });

    process.env.LINE_PLAN_FEE_SATANG = '0';
    const priced = await build(db, snapshots).getUsage(1, NOW);
    expect(priced.months[0].est_line_cost).toEqual({
      amount_satang: 10_000,
      basis: 'est',
      missing: [],
    });
  });

  it('counts in-app threads started, campaigns, inbox items and campaign pushes per month', async () => {
    const campaignId = new Types.ObjectId();
    const { db, calls } = fakeDb({
      threads: [{ _id: '2026-09', count: 4 }],
      campaigns: [{ _id: '2026-09', count: 2, ids: [campaignId] }],
      inboxItems: [{ _id: '2026-09', count: 3000 }],
      recipients: [{ _id: '2026-09', count: 1200 }],
    });

    const report = await build(db).getUsage(1, NOW);

    expect(report.months[0].in_app.threads_started).toBe(4);
    expect(report.months[0].updates).toEqual({
      campaigns_sent: 2,
      items_delivered: 3000,
      push_sent: 1200,
    });
    const recipientCall = calls.find(
      (call) => call.collection === 'campaign_recipients',
    )!;
    expect(JSON.stringify(recipientCall.pipeline[0])).toContain(
      String(campaignId),
    );
    const threadMatch = calls.find(
      (call) => call.collection === 'support_threads',
    )!.pipeline[0].$match as Record<string, unknown>;
    expect(threadMatch.channel).toBe('in_app');
  });

  // Shared semantics with the campaign consumer (S2): `dispatch_status` is
  // 'sent' for an email and 'in_app' for a feed-only delivery, so only
  // `push_status` says a push went out.
  it('counts campaign pushes from push_status, never from dispatch_status', async () => {
    const campaignId = new Types.ObjectId();
    const { db, calls } = fakeDb({
      campaigns: [{ _id: '2026-09', count: 1, ids: [campaignId] }],
    });

    await build(db).getUsage(1, NOW);

    const match = calls.find(
      (call) => call.collection === 'campaign_recipients',
    )!.pipeline[0].$match as Record<string, unknown>;
    expect(match.push_status).toEqual({ $in: ['sent', 'partial'] });
    expect(match).not.toHaveProperty('dispatch_status');
  });

  it('skips the campaign-recipient query when no in-app campaign was sent', async () => {
    const { db, calls } = fakeDb({ campaigns: [] });
    await build(db).getUsage(1, NOW);
    expect(
      calls.some((call) => call.collection === 'campaign_recipients'),
    ).toBe(false);
  });

  it('counts a missing campaign_inbox_items collection as 0', async () => {
    const { db, calls } = fakeDb({
      campaigns: [{ _id: '2026-09', count: 1, ids: [new Types.ObjectId()] }],
      inboxItems: Object.assign(new Error('ns not found'), {
        code: 26,
        codeName: 'NamespaceNotFound',
      }),
    });
    const report = await build(db).getUsage(1, NOW);
    expect(
      calls.some((call) => call.collection === 'campaign_inbox_items'),
    ).toBe(true);
    expect(report.months[0].updates.items_delivered).toBe(0);
    expect(report.months[0].updates.campaigns_sent).toBe(1);
  });

  it('still fails loudly on any other storage error', async () => {
    const { db } = fakeDb({
      campaigns: [{ _id: '2026-09', count: 1, ids: [new Types.ObjectId()] }],
      inboxItems: Object.assign(new Error('boom'), { code: 13 }),
    });
    await expect(build(db).getUsage(1, NOW)).rejects.toThrow('boom');
  });

  it('reads inbox items through the (campaign_id, user_id) index prefix', async () => {
    const campaignId = new Types.ObjectId();
    const { db, calls } = fakeDb({
      campaigns: [{ _id: '2026-09', count: 1, ids: [campaignId] }],
    });
    await build(db).getUsage(1, NOW);
    const items = calls.find(
      (call) => call.collection === 'campaign_inbox_items',
    )!;
    expect(items.pipeline[0]).toEqual({
      $match: { campaign_id: { $in: [campaignId] } },
    });
  });

  it('computes the in-app median first response from a bounded scan', async () => {
    const thread = new Types.ObjectId();
    const { db, calls } = fakeDb({
      firstResponse: [
        {
          thread_id: thread,
          direction: 'inbound',
          kind: 'text',
          outcome: null,
          staff: false,
          createdAt: new Date('2026-09-10T03:00:00Z'),
        },
        {
          thread_id: thread,
          direction: 'outbound',
          kind: 'text',
          outcome: null,
          staff: true,
          createdAt: new Date('2026-09-10T03:05:00Z'),
        },
      ],
    });

    const report = await build(db).getUsage(1, NOW);

    expect(report.months[0].in_app.median_first_response_s).toBe(300);
    const scan = calls.find(
      (call) =>
        call.collection === 'support_messages' &&
        call.pipeline.some((stage) => '$sort' in stage),
    )!;
    expect(scan.pipeline).toContainEqual({
      $limit: CHANNEL_USAGE_FIRST_RESPONSE_SCAN_MAX + 1,
    });
    expect((scan.pipeline[0].$match as Record<string, unknown>).channel).toBe(
      'in_app',
    );
  });

  it('scans back before the window so a wait answered inside it is measured, and only sent replies count', async () => {
    const thread = new Types.ObjectId();
    const { db, calls } = fakeDb({
      firstResponse: [
        {
          thread_id: thread,
          direction: 'inbound',
          kind: 'text',
          outcome: null,
          staff: false,
          delivery_state: null,
          // Before September (Bangkok), inside the lookback.
          createdAt: new Date('2026-08-31T10:00:00Z'),
        },
        {
          thread_id: thread,
          direction: 'outbound',
          kind: 'text',
          outcome: null,
          staff: true,
          delivery_state: 'failed',
          createdAt: new Date('2026-09-01T00:00:00Z'),
        },
        {
          thread_id: thread,
          direction: 'outbound',
          kind: 'text',
          outcome: null,
          staff: true,
          delivery_state: 'sent',
          createdAt: new Date('2026-09-01T01:00:00Z'),
        },
      ],
    });

    const report = await build(db).getUsage(1, NOW);

    expect(report.months[0].in_app.median_first_response_s).toBe(15 * 60 * 60);
    const scan = calls.find(
      (call) =>
        call.collection === 'support_messages' &&
        call.pipeline.some((stage) => '$sort' in stage),
    )!;
    const match = scan.pipeline[0].$match as {
      createdAt: { $gte: Date; $lt: Date };
    };
    const septemberStart = new Date('2026-08-31T17:00:00Z');
    expect(match.createdAt.$gte.getTime()).toBe(
      septemberStart.getTime() -
        CHANNEL_USAGE_FIRST_RESPONSE_LOOKBACK_DAYS * 24 * 60 * 60 * 1000,
    );
    expect(scan.pipeline).toContainEqual(
      expect.objectContaining({
        $project: expect.objectContaining({
          delivery_state: { $ifNull: ['$delivery_state', null] },
        }),
      }),
    );
  });

  it('reports no median rather than a biased one when the scan is truncated', async () => {
    const thread = new Types.ObjectId();
    const rows = Array.from(
      { length: CHANNEL_USAGE_FIRST_RESPONSE_SCAN_MAX + 1 },
      (_, index) => ({
        thread_id: thread,
        direction: index % 2 === 0 ? 'inbound' : 'outbound',
        kind: 'text',
        outcome: null,
        staff: index % 2 === 1,
        createdAt: new Date(Date.UTC(2026, 8, 10, 0, 0, index)),
      }),
    );
    const { db } = fakeDb({ firstResponse: rows });

    const report = await build(db).getUsage(1, NOW);

    expect(report.months[0].in_app.median_first_response_s).toBeNull();
  });

  it('returns 503 when the database handle is not ready yet', async () => {
    await expect(build(undefined).getUsage(1, NOW)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
