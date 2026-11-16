import {
  ForbiddenException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import {
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { NOTIFICATION_EVENT_CATALOG } from 'src/notification/notification-event.catalog';
import { emailCountsPipeline } from 'src/notification/email-count.pipeline';
import { MongoNotificationDeliveryAdapter } from 'src/notification/notification-delivery.mongo.adapter';
import {
  MongoNotificationSkipCountAdapter,
  skipCountsPipeline,
} from 'src/notification/notification-skip-count.mongo.adapter';
import { MongoOpsAlertDeliveryAdapter } from 'src/ops-alert/ops-alert-delivery.mongo.adapter';
import { OPS_ALERT_EVENT_KEYS } from 'src/ops-alert/ops-alert-event.catalog';

import {
  EMAIL_COUNTS_MAX_TIME_MS,
  foldEmailCounts,
  foldSkipsSince,
  memberCountPlan,
  opsCountPlan,
  type EmailCountGroup,
  type EmailSkipGroup,
} from './admin-email-counts';
import { AdminEmailCountsService } from './admin-email-counts.service';

/**
 * #5723 (email slice 2.3): the counts' pure parts and the service's guards,
 * without a database. The aggregate itself, the index it reads and a hand
 * count on a fixture are proven on a real MongoDB in
 * `admin-email-counts.mongo.spec.ts` (`npm run test:mongo`).
 */

// 7 Nov 2026, 09:30 in Bangkok (02:30Z).
const NOW = new Date('2026-11-07T02:30:00.000Z');
// Bangkok 00:00 on 9 Oct 2026: today and the 29 days before it.
const FROM = new Date('2026-10-08T17:00:00.000Z');

const COUNTRY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] } as AdminGeoAccess['scope'],
  countrySet: ['TH'],
};
const REGION: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['sea'] } as AdminGeoAccess['scope'],
  countrySet: ['TH', 'VN'],
};
const EMPTY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] } as AdminGeoAccess['scope'],
  countrySet: [],
};

const group = (
  event_key: string,
  channel: string,
  status: string,
  count: number,
  extra: { kind?: string | null; last_sent_at?: Date | null } = {},
): EmailCountGroup => ({
  _id: {
    event_key,
    channel,
    status,
    ...(extra.kind === undefined ? {} : { kind: extra.kind }),
  },
  count,
  last_sent_at: extra.last_sent_at ?? null,
});

describe('emailCountsPipeline (#5723 slice 2.3)', () => {
  it('matches the catalog keys, the channels and the Bangkok window first, so the count index bounds the read', () => {
    const pipeline = emailCountsPipeline({
      keys: ['withdrawal.paid', 'security.new_sign_in'],
      channels: ['email', 'push'],
      from: FROM,
      to: NOW,
    });
    expect(pipeline[0]).toEqual({
      $match: {
        event_key: { $in: ['withdrawal.paid', 'security.new_sign_in'] },
        channel: { $in: ['email', 'push'] },
        createdAt: { $gte: FROM, $lt: NOW },
      },
    });
  });

  it('groups by message, channel, status and failure kind, and reads nothing that names a member', () => {
    const pipeline = emailCountsPipeline({
      keys: ['withdrawal.paid'],
      channels: ['email'],
      from: FROM,
      to: NOW,
    });
    expect(pipeline).toHaveLength(2);
    expect(pipeline[1]).toEqual({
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
    });
    const text = JSON.stringify(pipeline);
    for (const field of [
      'user_id',
      'recipient',
      'provider_message_id',
      'vars',
    ]) {
      expect(text).not.toContain(field);
    }
  });
});

describe('the count plans (#5723 slice 2.3)', () => {
  it('lists every member message in catalog order on its catalog channels, then in_app', () => {
    const plan = memberCountPlan();
    expect(plan.map((entry) => entry.event_key)).toEqual(
      Object.keys(NOTIFICATION_EVENT_CATALOG),
    );
    const paid = plan.find((entry) => entry.event_key === 'withdrawal.paid');
    expect(paid?.channels).toEqual(['email', 'push', 'line', 'in_app']);
    const tracked = plan.find(
      (entry) => entry.event_key === 'cashback.tracked',
    );
    expect(tracked?.channels).toEqual(['email', 'line', 'in_app']);
  });

  it('lists the welcome on email only: it writes no Activity row, so there is no in_app row to count (#5726 slice 5.6)', () => {
    const plan = memberCountPlan();

    const welcome = plan.find((entry) => entry.event_key === 'account.welcome');
    expect(welcome?.channels).toEqual(['email']);
    // Every other event keeps the Activity row its occurrences write.
    for (const entry of plan) {
      if (entry.event_key === 'account.welcome') continue;
      expect(entry.channels[entry.channels.length - 1]).toBe('in_app');
    }
  });

  it('lists every ops alert kind once, on email', () => {
    const plan = opsCountPlan();
    expect(plan.map((entry) => entry.event_key)).toEqual([
      ...OPS_ALERT_EVENT_KEYS,
    ]);
    expect(new Set(plan.map((entry) => entry.channels.join(',')))).toEqual(
      new Set(['email']),
    );
  });
});

describe('foldEmailCounts (#5723 slice 2.3)', () => {
  const plan = [
    { event_key: 'withdrawal.paid', channels: ['email', 'push'] as const },
    { event_key: 'security.new_sign_in', channels: ['email'] as const },
  ];

  it('gives every planned message and channel a row, zeros included, in plan order', () => {
    expect(foldEmailCounts('member', plan, [])).toEqual([
      {
        ledger: 'member',
        event_key: 'withdrawal.paid',
        channel: 'email',
        sent: 0,
        failed: 0,
        failed_by_kind: [],
        no_outcome: 0,
        last_sent_at: null,
      },
      expect.objectContaining({
        event_key: 'withdrawal.paid',
        channel: 'push',
      }),
      expect.objectContaining({
        event_key: 'security.new_sign_in',
        channel: 'email',
        sent: 0,
      }),
    ]);
  });

  it('adds sent, failed by kind and no-outcome rows, and keeps the newest sent time', () => {
    const rows = foldEmailCounts('member', plan, [
      group('withdrawal.paid', 'email', 'sent', 4, {
        last_sent_at: new Date('2026-11-06T10:00:00.000Z'),
      }),
      group('withdrawal.paid', 'email', 'sent', 2, {
        kind: 'rate_limited',
        last_sent_at: new Date('2026-11-07T01:00:00.000Z'),
      }),
      group('withdrawal.paid', 'email', 'failed', 3, { kind: 'rate_limited' }),
      group('withdrawal.paid', 'email', 'failed', 1, { kind: 'network' }),
      group('withdrawal.paid', 'email', 'failed', 1),
      group('withdrawal.paid', 'email', 'failed', 1, { kind: null }),
      group('withdrawal.paid', 'email', 'claimed', 2),
      group('withdrawal.paid', 'push', 'failed', 5),
    ]);
    expect(rows[0]).toEqual({
      ledger: 'member',
      event_key: 'withdrawal.paid',
      channel: 'email',
      sent: 6,
      failed: 6,
      failed_by_kind: [
        { kind: 'rate_limited', count: 3 },
        { kind: 'unknown', count: 2 },
        { kind: 'network', count: 1 },
      ],
      no_outcome: 2,
      last_sent_at: '2026-11-07T01:00:00.000Z',
    });
    expect(rows[1]).toMatchObject({
      channel: 'push',
      sent: 0,
      failed: 5,
      failed_by_kind: [{ kind: 'unknown', count: 5 }],
      last_sent_at: null,
    });
  });

  it('orders failure kinds with the same count by name', () => {
    const [row] = foldEmailCounts('member', plan, [
      group('withdrawal.paid', 'email', 'failed', 1, { kind: 'rejected' }),
      group('withdrawal.paid', 'email', 'failed', 1, { kind: 'network' }),
    ]);
    expect(row.failed_by_kind).toEqual([
      { kind: 'network', count: 1 },
      { kind: 'rejected', count: 1 },
    ]);
  });

  it('adds a known channel the plan does not list only when the ledger has rows for it', () => {
    const rows = foldEmailCounts('member', plan, [
      group('security.new_sign_in', 'in_app', 'sent', 7),
    ]);
    expect(rows.map((row) => `${row.event_key}:${row.channel}`)).toEqual([
      'withdrawal.paid:email',
      'withdrawal.paid:push',
      'security.new_sign_in:email',
      'security.new_sign_in:in_app',
    ]);
    expect(rows[3]).toMatchObject({ sent: 7 });
  });

  it('counts nothing for a message outside the plan, an unknown channel or an unknown status', () => {
    const rows = foldEmailCounts('member', plan, [
      group('campaign.promotional_push', 'promo_push_cap', 'sent', 9),
      group('unknown.event', 'email', 'sent', 9),
      group('withdrawal.paid', 'fax', 'sent', 9),
      group('withdrawal.paid', 'email', 'queued', 9),
    ]);
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.event_key)).not.toContain('unknown.event');
    for (const row of rows) {
      expect(row).toMatchObject({ sent: 0, failed: 0, no_outcome: 0 });
    }
  });

  it('never puts a member id, an address or a provider id on a row', () => {
    const rows = foldEmailCounts('ops', opsCountPlan(), [
      {
        ...group(OPS_ALERT_EVENT_KEYS[0], 'email', 'sent', 1),
        user_id: new Types.ObjectId(),
        recipient: 'ops@example.com',
      } as EmailCountGroup,
    ]);
    expect(Object.keys(rows[0]).sort()).toEqual([
      'channel',
      'event_key',
      'failed',
      'failed_by_kind',
      'last_sent_at',
      'ledger',
      'no_outcome',
      'sent',
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/ops@example\.com|[0-9a-f]{24}/);
  });
});

/** A ledger model stand-in: `aggregate().option()` and `collection.indexes()`. */
function fakeLedger(
  groups: EmailCountGroup[],
  indexes: Array<Record<string, unknown>>,
) {
  const option = jest.fn().mockResolvedValue(groups);
  const aggregate = jest.fn(() => ({ option }));
  const indexesFn = jest.fn().mockResolvedValue(indexes);
  return {
    model: { aggregate, collection: { indexes: indexesFn } },
    aggregate,
    option,
    indexes: indexesFn,
  };
}

const MEMBER_INDEX = {
  name: 'event_key_1_channel_1_createdAt_-1',
  key: { event_key: 1, channel: 1, createdAt: -1 },
};
const OPS_INDEX = {
  name: 'event_key_1_createdAt_-1',
  key: { event_key: 1, createdAt: -1 },
};
const ID_INDEX = { name: '_id_', key: { _id: 1 } };

/** #5813: the skip counter's unique key, as the migration builds it. */
const SKIP_INDEX = {
  name: 'notification_skip_count_unique_v1',
  key: { day: 1, event_key: 1, channel: 1, reason: 1 },
  unique: true,
};

const skipGroup = (
  event_key: string,
  channel: string,
  reason: string,
  count: number,
  first_day: string | null = '2026-11-01',
): EmailSkipGroup => ({
  _id: { event_key, channel, reason },
  count,
  first_day,
});

function makeService(
  options: {
    memberGroups?: EmailCountGroup[];
    opsGroups?: EmailCountGroup[];
    memberIndexes?: Array<Record<string, unknown>>;
    opsIndexes?: Array<Record<string, unknown>>;
    skipGroups?: EmailSkipGroup[];
    /** Default: no unique key, so the counter is not set up and nothing reads it. */
    skipIndexes?: Array<Record<string, unknown>>;
  } = {},
) {
  const member = fakeLedger(
    options.memberGroups ?? [],
    options.memberIndexes ?? [ID_INDEX, MEMBER_INDEX],
  );
  const ops = fakeLedger(
    options.opsGroups ?? [],
    options.opsIndexes ?? [ID_INDEX, OPS_INDEX],
  );
  const skips = fakeLedger(
    (options.skipGroups ?? []) as never,
    options.skipIndexes ?? [ID_INDEX],
  );
  const service = new AdminEmailCountsService(
    new MongoNotificationDeliveryAdapter(member.model as never),
    new MongoOpsAlertDeliveryAdapter(ops.model as never),
    new MongoNotificationSkipCountAdapter(skips.model as never),
  );
  return { service, member, ops, skips };
}

describe('AdminEmailCountsService (#5723 slice 2.3)', () => {
  it('answers head office with the 30 Bangkok days, both ledgers and no skip count', async () => {
    const { service, member, ops } = makeService({
      memberGroups: [group('withdrawal.paid', 'email', 'sent', 3)],
      opsGroups: [group(OPS_ALERT_EVENT_KEYS[0], 'email', 'failed', 1)],
    });

    const result = await service.counts(HQ_ACCESS, NOW);

    expect(result.window).toEqual({
      days: 30,
      from: FROM.toISOString(),
      to: NOW.toISOString(),
      time_zone: 'Asia/Bangkok',
    });
    expect(result.skips_recorded).toBe(false);
    expect(
      result.rows.find(
        (row) => row.event_key === 'withdrawal.paid' && row.channel === 'email',
      ),
    ).toMatchObject({ ledger: 'member', sent: 3 });
    expect(
      result.rows.find((row) => row.event_key === OPS_ALERT_EVENT_KEYS[0]),
    ).toMatchObject({ ledger: 'ops', channel: 'email', failed: 1 });
    expect(member.aggregate).toHaveBeenCalledWith(
      emailCountsPipeline({
        keys: Object.keys(NOTIFICATION_EVENT_CATALOG),
        channels: ['email', 'push', 'line', 'in_app'],
        from: FROM,
        to: NOW,
      }),
    );
    expect(ops.aggregate).toHaveBeenCalledWith(
      emailCountsPipeline({
        keys: [...OPS_ALERT_EVENT_KEYS],
        channels: ['email'],
        from: FROM,
        to: NOW,
      }),
    );
  });

  it('bounds both aggregates with a time limit, so a slow read fails instead of answering 0', async () => {
    const { service, member, ops } = makeService();
    await service.counts(HQ_ACCESS, NOW);
    expect(member.option).toHaveBeenCalledWith({
      maxTimeMS: EMAIL_COUNTS_MAX_TIME_MS,
    });
    expect(ops.option).toHaveBeenCalledWith({
      maxTimeMS: EMAIL_COUNTS_MAX_TIME_MS,
    });

    const timeout = Object.assign(new Error('operation exceeded time limit'), {
      code: 50,
    });
    member.option.mockRejectedValueOnce(timeout);
    await expect(service.counts(HQ_ACCESS, NOW)).rejects.toBe(timeout);
  });

  it.each([
    ['a country team', COUNTRY],
    ['a region lead', REGION],
    ['an assignment with no country', EMPTY],
  ])(
    'refuses %s with 403 EMAIL_COUNTS_COUNTRY_SCOPED before reading a ledger',
    async (_name, access) => {
      const { service, member, ops } = makeService();
      const error = await service.counts(access, NOW).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as ForbiddenException).getResponse()).toEqual({
        code: 'EMAIL_COUNTS_COUNTRY_SCOPED',
        message:
          'Email counts cover every country, so only head office can see them.',
      });
      expect(member.indexes).not.toHaveBeenCalled();
      expect(member.aggregate).not.toHaveBeenCalled();
      expect(ops.aggregate).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['the member ledger has no count index', { memberIndexes: [ID_INDEX] }],
    ['the ops ledger has no event index', { opsIndexes: [ID_INDEX] }],
    [
      'the member index is partial',
      {
        memberIndexes: [
          ID_INDEX,
          { ...MEMBER_INDEX, partialFilterExpression: { channel: 'email' } },
        ],
      },
    ],
    [
      'the member index is hidden',
      { memberIndexes: [ID_INDEX, { ...MEMBER_INDEX, hidden: true }] },
    ],
    [
      'the member index has its fields in another order',
      {
        memberIndexes: [
          ID_INDEX,
          { name: 'x', key: { channel: 1, event_key: 1, createdAt: -1 } },
        ],
      },
    ],
  ])(
    'answers 503 EMAIL_COUNTS_INDEX_NOT_READY and scans nothing when %s',
    async (_name, options) => {
      const { service, member, ops } = makeService(options);
      const error = await service
        .counts(HQ_ACCESS, NOW)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect((error as ServiceUnavailableException).getResponse()).toEqual({
        code: 'EMAIL_COUNTS_INDEX_NOT_READY',
        message:
          'Email counts are not set up yet: the count index has not been built. Ask an engineer to run npm run migrate:email-count-index.',
      });
      expect(member.aggregate).not.toHaveBeenCalled();
      expect(ops.aggregate).not.toHaveBeenCalled();
    },
  );

  it('reads the index lists once, then trusts them (the migration never drops an index)', async () => {
    const { service, member, ops } = makeService();
    await service.counts(HQ_ACCESS, NOW);
    await service.counts(HQ_ACCESS, NOW);
    expect(member.indexes).toHaveBeenCalledTimes(1);
    expect(ops.indexes).toHaveBeenCalledTimes(1);
  });

  it('reads the index lists again after a refusal, so the migration takes effect without a restart', async () => {
    const { service, member } = makeService({ memberIndexes: [ID_INDEX] });
    await expect(service.counts(HQ_ACCESS, NOW)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    member.indexes.mockResolvedValue([ID_INDEX, MEMBER_INDEX]);
    await expect(service.counts(HQ_ACCESS, NOW)).resolves.toMatchObject({
      skips_recorded: false,
    });
    expect(member.indexes).toHaveBeenCalledTimes(2);
  });
});

/**
 * #5813: the skip counter's numbers, by reason, on the same rows. Every field
 * is additive: with no counter set up the answer is what it was before.
 */
describe('skipCountsPipeline (#5813)', () => {
  it("matches the Bangkok day range first, the counter key's prefix, so its unique key bounds the read", () => {
    const pipeline = skipCountsPipeline({
      fromDay: '2026-10-09',
      toDay: '2026-11-07',
    });
    expect(pipeline[0]).toEqual({
      $match: { day: { $gte: '2026-10-09', $lte: '2026-11-07' } },
    });
  });

  it('groups by message, channel and reason, sums the counts, and keeps the first day', () => {
    const pipeline = skipCountsPipeline({
      fromDay: '2026-10-09',
      toDay: '2026-11-07',
    });
    expect(pipeline).toHaveLength(2);
    expect(pipeline[1]).toEqual({
      $group: {
        _id: {
          event_key: '$event_key',
          channel: '$channel',
          reason: '$reason',
        },
        count: { $sum: '$count' },
        first_day: { $min: '$day' },
      },
    });
    const text = JSON.stringify(pipeline);
    for (const field of [
      'user_id',
      'recipient',
      'provider_message_id',
      'vars',
    ]) {
      expect(text).not.toContain(field);
    }
  });
});

describe('foldEmailCounts with skips (#5813)', () => {
  const plan = [
    { event_key: 'withdrawal.paid', channels: ['email', 'push'] as const },
    { event_key: 'security.new_sign_in', channels: ['email'] as const },
  ];

  it('adds no field at all while skips are not passed, so an API without the counter answers as before', () => {
    for (const row of foldEmailCounts('member', plan, [])) {
      expect(Object.keys(row)).not.toContain('skipped_by_reason');
    }
  });

  it('gives every row skipped_by_reason once skips are passed: [] for none, most first then by reason for some', () => {
    const rows = foldEmailCounts(
      'member',
      plan,
      [],
      [
        skipGroup('withdrawal.paid', 'email', 'no_verified_email', 3),
        skipGroup('withdrawal.paid', 'email', 'opted_out', 40),
        skipGroup('withdrawal.paid', 'email', 'duplicate', 3),
        skipGroup('withdrawal.paid', 'push', 'channel_off', 9),
      ],
    );
    expect(rows.map((row) => `${row.event_key}:${row.channel}`)).toEqual([
      'withdrawal.paid:email',
      'withdrawal.paid:push',
      'security.new_sign_in:email',
    ]);
    expect(rows[0].skipped_by_reason).toEqual([
      { reason: 'opted_out', count: 40 },
      { reason: 'duplicate', count: 3 },
      { reason: 'no_verified_email', count: 3 },
    ]);
    expect(rows[1].skipped_by_reason).toEqual([
      { reason: 'channel_off', count: 9 },
    ]);
    expect(rows[2].skipped_by_reason).toEqual([]);
  });

  it('sums the same message, channel and reason across buckets (one bucket per day is folded here)', () => {
    const [row] = foldEmailCounts(
      'member',
      plan,
      [],
      [
        skipGroup('withdrawal.paid', 'email', 'opted_out', 5),
        skipGroup('withdrawal.paid', 'email', 'opted_out', 7),
      ],
    );
    expect(row.skipped_by_reason).toEqual([{ reason: 'opted_out', count: 12 }]);
  });

  it('leaves sent, failed and no-outcome exactly as the ledger says: a skip is never a send', () => {
    const rows = foldEmailCounts(
      'member',
      plan,
      [group('withdrawal.paid', 'email', 'sent', 4)],
      [skipGroup('withdrawal.paid', 'email', 'opted_out', 40)],
    );
    expect(rows[0]).toMatchObject({
      sent: 4,
      failed: 0,
      no_outcome: 0,
      skipped_by_reason: [{ reason: 'opted_out', count: 40 }],
    });
  });

  it("counts nothing for a message outside this ledger's plan, the Activity row, an unknown channel, an unknown reason or a count that is not a positive number", () => {
    const rows = foldEmailCounts(
      'member',
      plan,
      [],
      [
        skipGroup('ops.withdrawal.requested', 'email', 'not_configured', 9),
        skipGroup('withdrawal.paid', 'in_app', 'opted_out', 9),
        skipGroup('withdrawal.paid', 'fax', 'opted_out', 9),
        skipGroup('withdrawal.paid', 'email', 'member_was_rude', 9),
        skipGroup('withdrawal.paid', 'email', 'opted_out', 0),
        skipGroup('withdrawal.paid', 'email', 'opted_out', -4),
        skipGroup('withdrawal.paid', 'email', 'opted_out', Number.NaN),
      ],
    );
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(row.skipped_by_reason).toEqual([]);
  });

  it('folds each ledger from the same buckets by its own plan: a member message and an ops kind never meet', () => {
    const skips = [
      skipGroup('withdrawal.paid', 'email', 'opted_out', 5),
      skipGroup(OPS_ALERT_EVENT_KEYS[0], 'email', 'not_configured', 2),
    ];
    const member = foldEmailCounts('member', plan, [], skips);
    const ops = foldEmailCounts('ops', opsCountPlan(), [], skips);
    expect(member[0].skipped_by_reason).toEqual([
      { reason: 'opted_out', count: 5 },
    ]);
    expect(ops[0]).toMatchObject({
      event_key: OPS_ALERT_EVENT_KEYS[0],
      skipped_by_reason: [{ reason: 'not_configured', count: 2 }],
    });
    expect(
      ops
        .flatMap((row) => row.skipped_by_reason ?? [])
        .reduce((n, s) => n + s.count, 0),
    ).toBe(2);
  });

  it('adds a known channel the plan leaves out when the counter has skips for it', () => {
    const rows = foldEmailCounts(
      'member',
      plan,
      [],
      [skipGroup('security.new_sign_in', 'line', 'opted_out', 6)],
    );
    expect(rows.map((row) => `${row.event_key}:${row.channel}`)).toEqual([
      'withdrawal.paid:email',
      'withdrawal.paid:push',
      'security.new_sign_in:email',
      'security.new_sign_in:line',
    ]);
    expect(rows[3]).toMatchObject({
      sent: 0,
      skipped_by_reason: [{ reason: 'opted_out', count: 6 }],
    });
  });

  it('puts no member id, no address and nothing but the three skip fields of a bucket on a row', () => {
    const rows = foldEmailCounts(
      'member',
      plan,
      [],
      [
        {
          ...skipGroup('withdrawal.paid', 'email', 'opted_out', 1),
          user_id: new Types.ObjectId(),
          recipient: 'member@example.com',
        } as EmailSkipGroup,
      ],
    );
    expect(Object.keys(rows[0]).sort()).toEqual([
      'channel',
      'event_key',
      'failed',
      'failed_by_kind',
      'last_sent_at',
      'ledger',
      'no_outcome',
      'sent',
      'skipped_by_reason',
    ]);
    expect(JSON.stringify(rows)).not.toMatch(
      /member@example\.com|[0-9a-f]{24}/,
    );
  });
});

describe('foldSkipsSince (#5813)', () => {
  it('is the earliest Bangkok day any bucket has, and null when there is no bucket', () => {
    expect(foldSkipsSince([])).toBeNull();
    expect(
      foldSkipsSince([
        skipGroup('withdrawal.paid', 'email', 'opted_out', 1, '2026-11-03'),
        skipGroup('withdrawal.paid', 'push', 'channel_off', 1, '2026-10-30'),
        skipGroup('withdrawal.paid', 'line', 'channel_off', 1, '2026-11-05'),
      ]),
    ).toBe('2026-10-30');
  });

  it('ignores a day that is not YYYY-MM-DD, so it never invents one', () => {
    expect(
      foldSkipsSince([
        skipGroup('withdrawal.paid', 'email', 'opted_out', 1, null),
        skipGroup('withdrawal.paid', 'email', 'duplicate', 1, '07/11/2026'),
        skipGroup('withdrawal.paid', 'push', 'duplicate', 1, '2026-11-04'),
      ]),
    ).toBe('2026-11-04');
    expect(
      foldSkipsSince([
        skipGroup('withdrawal.paid', 'email', 'opted_out', 1, null),
      ]),
    ).toBeNull();
  });
});

describe('AdminEmailCountsService skips (#5813)', () => {
  const READY = { skipIndexes: [ID_INDEX, SKIP_INDEX] };

  it('with no counter set up answers exactly what it answered before: skips_recorded false, no skip field, and reads no skip data', async () => {
    const { service, skips } = makeService({
      memberGroups: [group('withdrawal.paid', 'email', 'sent', 3)],
    });
    const result = await service.counts(HQ_ACCESS, NOW);
    expect(Object.keys(result).sort()).toEqual([
      'rows',
      'skips_recorded',
      'window',
    ]);
    expect(result.skips_recorded).toBe(false);
    expect(result).not.toHaveProperty('skips_since');
    for (const row of result.rows)
      expect(row).not.toHaveProperty('skipped_by_reason');
    expect(skips.aggregate).not.toHaveBeenCalled();
    // The ledgers' numbers are untouched by the missing counter.
    expect(
      result.rows.find(
        (r) => r.event_key === 'withdrawal.paid' && r.channel === 'email',
      ),
    ).toMatchObject({ sent: 3 });
  });

  it('with the counter set up answers skips_recorded true, skipped_by_reason on every row and skips_since', async () => {
    const { service } = makeService({
      ...READY,
      memberGroups: [group('withdrawal.paid', 'email', 'sent', 3)],
      opsGroups: [],
      skipGroups: [
        skipGroup('withdrawal.paid', 'email', 'opted_out', 40, '2026-11-02'),
        skipGroup('withdrawal.paid', 'email', 'duplicate', 2, '2026-11-03'),
        skipGroup(
          OPS_ALERT_EVENT_KEYS[0],
          'email',
          'not_configured',
          5,
          '2026-11-02',
        ),
      ],
    });
    const result = await service.counts(HQ_ACCESS, NOW);
    expect(Object.keys(result).sort()).toEqual([
      'rows',
      'skips_recorded',
      'skips_since',
      'window',
    ]);
    expect(result.skips_recorded).toBe(true);
    expect(result.skips_since).toBe('2026-11-02');
    expect(
      result.rows.find(
        (r) => r.event_key === 'withdrawal.paid' && r.channel === 'email',
      ),
    ).toMatchObject({
      sent: 3,
      skipped_by_reason: [
        { reason: 'opted_out', count: 40 },
        { reason: 'duplicate', count: 2 },
      ],
    });
    expect(
      result.rows.find((r) => r.event_key === OPS_ALERT_EVENT_KEYS[0]),
    ).toMatchObject({
      ledger: 'ops',
      skipped_by_reason: [{ reason: 'not_configured', count: 5 }],
    });
    for (const row of result.rows)
      expect(Array.isArray(row.skipped_by_reason)).toBe(true);
  });

  it('answers skips_recorded true with skips_since null and every row [] when the counter is set up and has no skip in the window', async () => {
    const { service } = makeService(READY);
    const result = await service.counts(HQ_ACCESS, NOW);
    expect(result.skips_recorded).toBe(true);
    expect(result.skips_since).toBeNull();
    for (const row of result.rows) expect(row.skipped_by_reason).toEqual([]);
  });

  it.each([
    [
      'inside the Bangkok day: 23:59:59.999 is still 6 Nov, the window starts 8 Oct',
      '2026-11-06T16:59:59.999Z',
      '2026-10-08',
      '2026-11-06',
    ],
    [
      'at Bangkok midnight: 17:00:00.000Z is 7 Nov, the window starts 9 Oct',
      '2026-11-06T17:00:00.000Z',
      '2026-10-09',
      '2026-11-07',
    ],
    [
      'in the morning: 02:30Z is 09:30 on 7 Nov',
      '2026-11-07T02:30:00.000Z',
      '2026-10-09',
      '2026-11-07',
    ],
  ])(
    'reads the counter over the 30 Bangkok days, %s',
    async (_name, instant, fromDay, toDay) => {
      const { service, skips } = makeService(READY);
      await service.counts(HQ_ACCESS, new Date(instant));
      expect(skips.aggregate).toHaveBeenCalledTimes(1);
      expect(skips.aggregate).toHaveBeenCalledWith(
        skipCountsPipeline({ fromDay, toDay }),
      );
      expect(skips.aggregate).toHaveBeenCalledWith([
        { $match: { day: { $gte: fromDay, $lte: toDay } } },
        expect.anything(),
      ]);
    },
  );

  it('bounds the counter read with the same time limit, so a slow read fails instead of answering 0', async () => {
    const { service, skips } = makeService(READY);
    await service.counts(HQ_ACCESS, NOW);
    expect(skips.option).toHaveBeenCalledWith({
      maxTimeMS: EMAIL_COUNTS_MAX_TIME_MS,
    });

    const timeout = Object.assign(new Error('operation exceeded time limit'), {
      code: 50,
    });
    skips.option.mockRejectedValueOnce(timeout);
    await expect(service.counts(HQ_ACCESS, NOW)).rejects.toBe(timeout);
  });

  it("reads the counter's index list once, then trusts it, as it does the ledgers'", async () => {
    const { service, skips } = makeService(READY);
    await service.counts(HQ_ACCESS, NOW);
    await service.counts(HQ_ACCESS, NOW);
    expect(skips.indexes).toHaveBeenCalledTimes(1);
  });

  it('looks again each time the counter is not set up, so the migration takes effect without a restart', async () => {
    const { service, skips } = makeService();
    await expect(service.counts(HQ_ACCESS, NOW)).resolves.toMatchObject({
      skips_recorded: false,
    });
    skips.indexes.mockResolvedValue([ID_INDEX, SKIP_INDEX]);
    await expect(service.counts(HQ_ACCESS, NOW)).resolves.toMatchObject({
      skips_recorded: true,
    });
    expect(skips.indexes).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['not unique', { ...SKIP_INDEX, unique: false }],
    ['partial', { ...SKIP_INDEX, partialFilterExpression: { count: 1 } }],
    ['hidden', { ...SKIP_INDEX, hidden: true }],
    [
      'on the same fields in another order',
      { ...SKIP_INDEX, key: { event_key: 1, day: 1, channel: 1, reason: 1 } },
    ],
  ])(
    'does not read the counter when its index is %s: it would scan, and answers skips_recorded false',
    async (_name, index) => {
      const { service, skips } = makeService({
        skipIndexes: [ID_INDEX, index],
      });
      const result = await service.counts(HQ_ACCESS, NOW);
      expect(result.skips_recorded).toBe(false);
      expect(skips.aggregate).not.toHaveBeenCalled();
    },
  );

  it('does not touch the counter for an admin who is refused, nor when a ledger index is missing', async () => {
    const refused = makeService(READY);
    await expect(refused.service.counts(COUNTRY, NOW)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(refused.skips.indexes).not.toHaveBeenCalled();
    expect(refused.skips.aggregate).not.toHaveBeenCalled();

    const notReady = makeService({ ...READY, memberIndexes: [ID_INDEX] });
    await expect(
      notReady.service.counts(HQ_ACCESS, NOW),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(notReady.skips.aggregate).not.toHaveBeenCalled();
  });

  // The review of #6111 (Low): the counter is additive, so a look at its index
  // list that fails (a closed socket, the server's time limit, anything) must
  // not take the ledger counts down with it. It answers as an API without the
  // counter does, says so in the log, and looks again on the next read.
  describe('when the counter index list cannot be read (#6111 review)', () => {
    let warn: jest.SpyInstance;
    beforeEach(() => {
      warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
    });
    afterEach(() => warn.mockRestore());

    const said = () =>
      warn.mock.calls.map((call) => String(call[0])).join('\n');

    it.each([
      [
        'a closed socket',
        Object.assign(new Error('socket closed for 507f1f77bcf86cd799439011'), {
          code: 6,
        }),
        'Error',
      ],
      [
        "the server's own time limit",
        Object.assign(new Error('operation exceeded time limit'), { code: 50 }),
        'Error',
      ],
      [
        'something thrown that is not an Error',
        'boom 507f1f77bcf86cd799439011',
        'unknown error',
      ],
    ])(
      'answers the ledgers with skips_recorded false for %s, and logs the error type only',
      async (_name, thrown, type) => {
        const { service, skips } = makeService({
          memberGroups: [group('withdrawal.paid', 'email', 'sent', 3)],
        });
        skips.indexes.mockRejectedValue(thrown);

        const result = await service.counts(HQ_ACCESS, NOW);

        expect(result.skips_recorded).toBe(false);
        expect(Object.keys(result).sort()).toEqual([
          'rows',
          'skips_recorded',
          'window',
        ]);
        for (const row of result.rows) {
          expect(row).not.toHaveProperty('skipped_by_reason');
        }
        // The ledger counts are what they would have been.
        expect(
          result.rows.find(
            (r) => r.event_key === 'withdrawal.paid' && r.channel === 'email',
          ),
        ).toMatchObject({ sent: 3 });
        expect(skips.aggregate).not.toHaveBeenCalled();
        // Logged by the error's type, never its words or the member in them.
        expect(said()).toContain(`Skip counter index check failed (${type})`);
        expect(said()).not.toMatch(/socket closed|time limit|boom|507f1f77/);
      },
    );

    it('does not remember a failed look: the next read looks again and counts skips once the list can be read', async () => {
      const { service, skips } = makeService({
        skipGroups: [skipGroup('withdrawal.paid', 'email', 'opted_out', 7)],
      });
      skips.indexes.mockRejectedValueOnce(new Error('socket closed'));
      await expect(service.counts(HQ_ACCESS, NOW)).resolves.toMatchObject({
        skips_recorded: false,
      });

      skips.indexes.mockResolvedValue([ID_INDEX, SKIP_INDEX]);
      const next = await service.counts(HQ_ACCESS, NOW);
      expect(next.skips_recorded).toBe(true);
      expect(
        next.rows.find(
          (r) => r.event_key === 'withdrawal.paid' && r.channel === 'email',
        )?.skipped_by_reason,
      ).toEqual([{ reason: 'opted_out', count: 7 }]);
      expect(skips.indexes).toHaveBeenCalledTimes(2);
    });

    it('still fails the read when a LEDGER index list cannot be read: only the additive counter degrades', async () => {
      const { service, member } = makeService(READY);
      const boom = Object.assign(new Error('socket closed'), { code: 6 });
      member.indexes.mockRejectedValue(boom);
      await expect(service.counts(HQ_ACCESS, NOW)).rejects.toBe(boom);
    });

    it('still fails the read when a counter that IS set up cannot be read: a failed read is never answered as zero', async () => {
      const { service, skips } = makeService(READY);
      const timeout = Object.assign(
        new Error('operation exceeded time limit'),
        {
          code: 50,
        },
      );
      skips.option.mockRejectedValueOnce(timeout);
      await expect(service.counts(HQ_ACCESS, NOW)).rejects.toBe(timeout);
    });
  });

  it('puts no member id and no address in the answer, whatever the counter holds', async () => {
    const { service } = makeService({
      ...READY,
      skipGroups: [
        {
          ...skipGroup('withdrawal.paid', 'email', 'opted_out', 3),
          user_id: new Types.ObjectId(),
          recipient: 'member@example.com',
        } as EmailSkipGroup,
      ],
    });
    const result = await service.counts(HQ_ACCESS, NOW);
    expect(JSON.stringify(result)).not.toMatch(
      /user_id|member@example\.com|[0-9a-f]{24}/,
    );
  });
});
