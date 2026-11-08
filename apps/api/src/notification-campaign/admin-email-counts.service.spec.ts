import {
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import {
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { NOTIFICATION_EVENT_CATALOG } from 'src/notification/notification-event.catalog';
import { OPS_ALERT_EVENT_KEYS } from 'src/ops-alert/ops-alert-event.catalog';

import {
  EMAIL_COUNTS_MAX_TIME_MS,
  emailCountsPipeline,
  foldEmailCounts,
  memberCountPlan,
  opsCountPlan,
  type EmailCountGroup,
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

function makeService(
  options: {
    memberGroups?: EmailCountGroup[];
    opsGroups?: EmailCountGroup[];
    memberIndexes?: Array<Record<string, unknown>>;
    opsIndexes?: Array<Record<string, unknown>>;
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
  const service = new AdminEmailCountsService(
    member.model as never,
    ops.model as never,
  );
  return { service, member, ops };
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
