import { Types } from 'mongoose';
import { ADMIN_V2_MEMBER_MESSAGE_PROVIDER_ID_LENGTH } from '@gogocash/contracts';

import { MongoMemberMessagesAdapter } from './member-messages.mongo.adapter';
import { MEMBER_MESSAGES_MAX_TIME_MS } from './member-messages.port';
import { MemberMessagesService } from './member-messages.service';

type Doc = Record<string, unknown>;

const MEMBER = new Types.ObjectId('665f0c0ffee0000000000001');
const OTHER = new Types.ObjectId('665f0c0ffee0000000000002');
const at = (iso: string) => new Date(iso);
const oid = (n: number) => new Types.ObjectId(n.toString(16).padStart(24, '0'));

/** The operators the read may use; anything else fails the test. */
function matchesValue(value: unknown, cond: unknown): boolean {
  if (cond instanceof Types.ObjectId) {
    return value instanceof Types.ObjectId && value.equals(cond);
  }
  if (cond === null || typeof cond !== 'object') return value === cond;
  return Object.entries(cond as Doc).every(([op, arg]) => {
    switch (op) {
      case '$in':
        return (arg as unknown[]).includes(value);
      default:
        throw new Error(`operator not allowed: ${op}`);
    }
  });
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, cond]) => {
    if (key.startsWith('$')) throw new Error(`top-level ${key}`);
    return matchesValue(doc[key], cond);
  });
}

function sortValue(doc: Doc, key: string): number | string {
  const value = doc[key];
  if (value instanceof Date) return value.getTime();
  if (value instanceof Types.ObjectId) return value.toHexString();
  return String(value);
}

/** Just enough of the Mongoose model; it evaluates the filters it is given. */
class FakeDeliveryModel {
  readonly finds: {
    filter: Doc;
    select: string;
    sort: Record<string, number>;
    skip: number;
    limit: number;
    maxTimeMS: number | null;
  }[] = [];
  readonly counts: { filter: Doc; maxTimeMS: number | null }[] = [];

  constructor(public docs: Doc[] = []) {}

  find(filter: Doc) {
    const call = {
      filter,
      select: '',
      sort: {} as Record<string, number>,
      skip: 0,
      limit: Number.POSITIVE_INFINITY,
      maxTimeMS: null as number | null,
    };
    this.finds.push(call);
    const query = {
      select: (value: string) => {
        call.select = value;
        return query;
      },
      sort: (value: Record<string, number>) => {
        call.sort = value;
        return query;
      },
      skip: (value: number) => {
        call.skip = value;
        return query;
      },
      limit: (value: number) => {
        call.limit = value;
        return query;
      },
      maxTimeMS: (value: number) => {
        call.maxTimeMS = value;
        return query;
      },
      lean: () => query,
      exec: async () => {
        const keys = Object.entries(call.sort);
        const fields = call.select.split(/\s+/).filter(Boolean);
        return this.docs
          .filter((doc) => matches(doc, filter))
          .sort((a, b) => {
            for (const [key, dir] of keys) {
              const x = sortValue(a, key);
              const y = sortValue(b, key);
              if (x !== y) return (x < y ? -1 : 1) * dir;
            }
            return 0;
          })
          .slice(call.skip, call.skip + call.limit)
          .map((doc) =>
            fields.length
              ? Object.fromEntries(
                  Object.entries(doc).filter(
                    ([key]) => key === '_id' || fields.includes(key),
                  ),
                )
              : doc,
          );
      },
    };
    return query;
  }

  countDocuments(filter: Doc) {
    const call = { filter, maxTimeMS: null as number | null };
    this.counts.push(call);
    const query = {
      maxTimeMS: (value: number) => {
        call.maxTimeMS = value;
        return query;
      },
      exec: async () => this.docs.filter((doc) => matches(doc, filter)).length,
    };
    return query;
  }
}

const RESEND_ID = '4ef9a417-02e9-4d39-ad75-9611e0fcc33c';

function rows(): Doc[] {
  return [
    {
      _id: oid(1),
      user_id: MEMBER,
      event_key: 'withdrawal.paid',
      channel: 'email',
      idempotency_key: 'withdrawal.paid:email:w-secret-1',
      status: 'sent',
      provider_message_id: RESEND_ID,
      sent_at: at('2026-11-01T03:00:05.000Z'),
      createdAt: at('2026-11-01T03:00:00.000Z'),
      updatedAt: at('2026-11-01T03:00:05.000Z'),
      provider_outcome: {
        delivered_at: at('2026-11-01T03:00:09.000Z'),
        complained_at: at('2026-11-02T08:00:00.000Z'),
      },
    },
    {
      _id: oid(2),
      user_id: MEMBER,
      event_key: 'withdrawal.paid',
      channel: 'in_app',
      idempotency_key: 'withdrawal.paid:in_app:w-secret-1',
      status: 'sent',
      sent_at: at('2026-11-01T03:00:00.000Z'),
      createdAt: at('2026-11-01T03:00:00.000Z'),
      vars: { amount: '1,234.56', currency: 'THB', merchant: 'Lazada' },
    },
    {
      _id: oid(3),
      user_id: MEMBER,
      event_key: 'security.new_sign_in',
      channel: 'email',
      idempotency_key: 'security.new_sign_in:email:s-1',
      status: 'failed',
      provider_error_kind: 'rate_limited',
      createdAt: at('2026-10-30T10:00:00.000Z'),
    },
    {
      _id: oid(4),
      user_id: MEMBER,
      event_key: 'withdrawal.approved',
      channel: 'push',
      idempotency_key: 'withdrawal.approved:push:w-2',
      status: 'claimed',
      createdAt: at('2026-10-29T10:00:00.000Z'),
    },
    {
      // A promotional push daily-cap slot: a counter, never a message.
      _id: oid(5),
      user_id: MEMBER,
      event_key: 'campaign.promotional_push',
      channel: 'promo_push_cap',
      idempotency_key: 'promo-push-cap:665f:2026-10-31:1',
      status: 'sent',
      sent_at: at('2026-10-31T10:00:00.000Z'),
      createdAt: at('2026-10-31T10:00:00.000Z'),
    },
    {
      _id: oid(6),
      user_id: MEMBER,
      event_key: 'legacy.removed_event',
      channel: 'line',
      idempotency_key: 'legacy.removed_event:line:x',
      status: 'sent',
      sent_at: at('2026-10-28T10:00:00.000Z'),
      createdAt: at('2026-10-28T10:00:00.000Z'),
    },
    {
      _id: oid(7),
      user_id: OTHER,
      event_key: 'withdrawal.paid',
      channel: 'email',
      idempotency_key: 'withdrawal.paid:email:other',
      status: 'sent',
      provider_message_id: 'ffffffff-0000-0000-0000-000000000000',
      createdAt: at('2026-11-03T03:00:00.000Z'),
    },
  ];
}

function setup(docs: Doc[] = rows()) {
  const model = new FakeDeliveryModel(docs);
  // #6402 Part 7: the stand-in is the model of the real adapter.
  const service = new MemberMessagesService(
    new MongoMemberMessagesAdapter(model as never),
  );
  return { model, service };
}

describe('MemberMessagesService.pageForMember (#5723 slice 2.4)', () => {
  it('lists only this member’s message rows, newest first (the higher id first on a shared time), with the total', async () => {
    const { service } = setup();

    const page = await service.pageForMember(MEMBER, {});

    expect(page.data.map((row) => row.id)).toEqual([
      oid(2).toHexString(),
      oid(1).toHexString(),
      oid(3).toHexString(),
      oid(4).toHexString(),
      oid(6).toHexString(),
    ]);
    expect(page.meta).toEqual({ total: 5, page: 1, limit: 20, totalPages: 1 });
  });

  it('reads by the member and the four message channels, sorted on a unique tail, bounded in time', async () => {
    const { model, service } = setup();

    await service.pageForMember(MEMBER, { page: 2, limit: 2 });

    expect(model.finds).toHaveLength(1);
    const [find] = model.finds;
    expect(find.filter).toEqual({
      user_id: MEMBER,
      channel: { $in: ['email', 'push', 'line', 'in_app'] },
    });
    expect(find.sort).toEqual({ createdAt: -1, _id: -1 });
    expect(find.skip).toBe(2);
    expect(find.limit).toBe(2);
    expect(find.maxTimeMS).toBe(MEMBER_MESSAGES_MAX_TIME_MS);
    expect(model.counts).toEqual([
      { filter: find.filter, maxTimeMS: MEMBER_MESSAGES_MAX_TIME_MS },
    ]);
  });

  it('never selects the stored words, the idempotency key or anything a member wrote', async () => {
    const { model, service } = setup();

    const page = await service.pageForMember(MEMBER, {});

    const fields = model.finds[0].select.split(/\s+/);
    for (const hidden of ['vars', 'idempotency_key', 'user_id']) {
      expect(fields).not.toContain(hidden);
    }
    const body = JSON.stringify(page);
    expect(body).not.toContain('1,234.56');
    expect(body).not.toContain('Lazada');
    expect(body).not.toContain('w-secret-1');
    expect(body).not.toContain(MEMBER.toHexString());
  });

  it('filters to one channel when asked', async () => {
    const { model, service } = setup();

    const page = await service.pageForMember(MEMBER, { channel: 'email' });

    expect(model.finds[0].filter).toEqual({
      user_id: MEMBER,
      channel: 'email',
    });
    expect(page.data.map((row) => row.id)).toEqual([
      oid(1).toHexString(),
      oid(3).toHexString(),
    ]);
    expect(page.meta.total).toBe(2);
  });

  it('maps a sent email: the catalog name, its times, the start of the provider id and the most telling outcome', async () => {
    const { service } = setup();

    const email = (await service.pageForMember(MEMBER, {})).data.find(
      (row) => row.id === oid(1).toHexString(),
    );

    expect(email).toEqual({
      id: oid(1).toHexString(),
      event: 'withdrawal.paid',
      eventLabel: 'Withdrawal paid',
      channel: 'email',
      status: 'sent',
      errorKind: null,
      outcome: 'complained',
      at: '2026-11-01T03:00:00.000Z',
      sentAt: '2026-11-01T03:00:05.000Z',
      providerIdShort: RESEND_ID.slice(
        0,
        ADMIN_V2_MEMBER_MESSAGE_PROVIDER_ID_LENGTH,
      ),
    });
    expect(JSON.stringify(email)).not.toContain(RESEND_ID);
  });

  it('maps a failed email with its kind, a claimed push and an event the catalog no longer has', async () => {
    const { service } = setup();

    const data = (await service.pageForMember(MEMBER, {})).data;
    const failed = data.find((row) => row.id === oid(3).toHexString());
    const claimed = data.find((row) => row.id === oid(4).toHexString());
    const legacy = data.find((row) => row.id === oid(6).toHexString());

    expect(failed).toMatchObject({
      eventLabel: 'New sign-in',
      status: 'failed',
      errorKind: 'rate_limited',
      outcome: null,
      sentAt: null,
      providerIdShort: null,
    });
    expect(claimed).toMatchObject({
      channel: 'push',
      status: 'claimed',
      errorKind: null,
      sentAt: null,
    });
    expect(legacy).toMatchObject({
      event: 'legacy.removed_event',
      eventLabel: null,
      channel: 'line',
    });
  });

  it('sends a failure kind only on a failed row, and an unknown status as claimed', async () => {
    const { service } = setup([
      {
        // A row written sent after an earlier failed attempt kept its kind.
        _id: oid(10),
        user_id: MEMBER,
        event_key: 'withdrawal.paid',
        channel: 'email',
        status: 'sent',
        provider_error_kind: 'network',
        provider_message_id: RESEND_ID,
        sent_at: at('2026-11-05T03:00:05.000Z'),
        createdAt: at('2026-11-05T03:00:00.000Z'),
      },
      {
        _id: oid(11),
        user_id: MEMBER,
        event_key: 'withdrawal.paid',
        channel: 'push',
        status: 'queued',
        createdAt: at('2026-11-04T03:00:00.000Z'),
      },
    ]);

    const [sent, odd] = (await service.pageForMember(MEMBER, {})).data;

    expect(sent).toMatchObject({ status: 'sent', errorKind: null });
    expect(odd).toMatchObject({ status: 'claimed', errorKind: null });
  });

  it('reads no rows for no member (an unlinked MyCashback id)', async () => {
    const { model, service } = setup();

    await expect(
      service.pageForMember(null, { page: 3, limit: 10 }),
    ).resolves.toEqual({
      data: [],
      meta: { total: 0, page: 3, limit: 10, totalPages: 0 },
    });
    expect(model.finds).toHaveLength(0);
    expect(model.counts).toHaveLength(0);
  });

  it('clamps the page and the page size to the contract bounds', async () => {
    const { model, service } = setup();

    const page = await service.pageForMember(MEMBER, {
      page: 5000,
      limit: 500,
    });

    expect(page.meta.page).toBe(1000);
    expect(page.meta.limit).toBe(100);
    expect(model.finds[0].skip).toBe(999 * 100);
    expect(model.finds[0].limit).toBe(100);
  });

  it('reads a channel the contract does not list as no filter at all, never as a raw value', async () => {
    const { model, service } = setup();

    await service.pageForMember(MEMBER, {
      channel: 'promo_push_cap' as never,
    });

    expect(model.finds[0].filter.channel).toEqual({
      $in: ['email', 'push', 'line', 'in_app'],
    });
  });
});
