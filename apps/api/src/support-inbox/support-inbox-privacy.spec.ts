import { NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';

import { HQ_ACCESS, type AdminGeoAccess } from '../admin/scope/admin-geo-scope';

import { SupportChatContextService } from './support-chat-context.service';
import { SupportChatService } from './support-chat.service';
import {
  SupportInboxService,
  type SupportThreadListQuery,
} from './support-inbox.service';

/**
 * S14 (plan 2026-09-27 §5.5, §13 T3/T5/T7, §14): admin market scope on the
 * Customer Inbox, the staff mute, and the PDPA export/erasure of support chat.
 *
 * In-memory fakes stand in for Mongo (including the `$lookup` the scoped list
 * uses), so every rule runs through the real services.
 */

type Row = Record<string, unknown>;

const oid = () => new Types.ObjectId();
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const VN_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};
const EMPTY_ASSIGNMENT: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

describe('SupportInboxService admin market scope (S14)', () => {
  function seedScopeWorld() {
    const fake = makeFakes();
    const thUser = fake.seedUser({ market: 'TH' });
    const vnUser = fake.seedUser({ market: 'VN' });
    // Pre-#1890 account with no market: read as the home market (TH).
    const legacyUser = fake.seedUser({});
    const deletedUserId = oid();

    const t = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3600_000);
    const thInApp = fake.seedThread({
      channel: 'in_app',
      channel_user_id: String(thUser._id),
      gogocash_user_id: thUser._id,
      status: 'open',
      last_message_at: t(1),
    });
    const vnInApp = fake.seedThread({
      channel: 'in_app',
      channel_user_id: String(vnUser._id),
      gogocash_user_id: vnUser._id,
      status: 'open',
      last_message_at: t(2),
    });
    const thLinkedLine = fake.seedThread({
      channel: 'line_oa',
      gogocash_user_id: thUser._id,
      linked_how: 'admin',
      last_message_at: t(3),
    });
    const unlinkedLine = fake.seedThread({
      channel: 'line_oa',
      gogocash_user_id: null,
      last_message_at: t(4),
    });
    const legacyInApp = fake.seedThread({
      channel: 'in_app',
      channel_user_id: String(legacyUser._id),
      gogocash_user_id: legacyUser._id,
      last_message_at: t(5),
    });
    const orphan = fake.seedThread({
      channel: 'messenger',
      gogocash_user_id: deletedUserId,
      last_message_at: t(6),
    });
    return {
      fake,
      thInApp,
      vnInApp,
      thLinkedLine,
      unlinkedLine,
      legacyInApp,
      orphan,
    };
  }

  it('HQ sees every thread, including unlinked LINE/Messenger threads', async () => {
    const world = seedScopeWorld();
    const page = await world.fake.inbox.listThreadsPaged({}, HQ_ACCESS);
    expect(page.items).toHaveLength(6);
    const legacy = await world.fake.inbox.listThreads(50, HQ_ACCESS);
    expect(legacy).toHaveLength(6);
  });

  it('a TH-scoped admin sees only threads linked to TH members (paged list)', async () => {
    const world = seedScopeWorld();
    const page = await world.fake.inbox.listThreadsPaged({}, TH_ONLY);
    expect(page.items.map((row) => row.id)).toEqual([
      String(world.thInApp._id),
      String(world.thLinkedLine._id),
      String(world.legacyInApp._id),
    ]);
    // The join helper field never leaks into the response.
    expect(JSON.stringify(page)).not.toContain('_scope_user');
    expect(JSON.stringify(page)).not.toContain('market');
  });

  it('keeps keyset paging correct inside the scope', async () => {
    const world = seedScopeWorld();
    const first = await world.fake.inbox.listThreadsPaged(
      { limit: 2 },
      TH_ONLY,
    );
    expect(first.items).toHaveLength(2);
    expect(first.next_cursor).toEqual(expect.any(String));
    const second = await world.fake.inbox.listThreadsPaged(
      { limit: 2, cursor: first.next_cursor as string },
      TH_ONLY,
    );
    expect(second.items.map((row) => row.id)).toEqual([
      String(world.legacyInApp._id),
    ]);
    expect(second.next_cursor).toBeNull();
  });

  it('a VN-scoped admin sees only the VN member thread; unlinked threads are HQ-only', async () => {
    const world = seedScopeWorld();
    const page = await world.fake.inbox.listThreadsPaged({}, VN_ONLY);
    expect(page.items.map((row) => row.id)).toEqual([
      String(world.vnInApp._id),
    ]);
  });

  it('scopes the legacy (non-paged) list the same way', async () => {
    const world = seedScopeWorld();
    const rows = await world.fake.inbox.listThreads(50, TH_ONLY);
    expect(rows.map((row) => row.id).sort()).toEqual(
      [
        String(world.thInApp._id),
        String(world.thLinkedLine._id),
        String(world.legacyInApp._id),
      ].sort(),
    );
  });

  it('an empty country assignment sees nothing and never widens to worldwide', async () => {
    const world = seedScopeWorld();
    const page = await world.fake.inbox.listThreadsPaged({}, EMPTY_ASSIGNMENT);
    expect(page).toEqual({ items: [], next_cursor: null });
    await expect(
      world.fake.inbox.listThreads(50, EMPTY_ASSIGNMENT),
    ).resolves.toEqual([]);
    await expect(
      world.fake.inbox.getThread(String(world.thInApp._id), EMPTY_ASSIGNMENT),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('answers an out-of-scope thread exactly like a missing one (404)', async () => {
    const world = seedScopeWorld();
    const missing = await world.fake.inbox
      .getThread(String(oid()), TH_ONLY)
      .catch((error: unknown) => error);
    for (const thread of [world.vnInApp, world.unlinkedLine, world.orphan]) {
      const refused = await world.fake.inbox
        .getThread(String(thread._id), TH_ONLY)
        .catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(NotFoundException);
      expect((refused as NotFoundException).getResponse()).toEqual(
        (missing as NotFoundException).getResponse(),
      );
      await expect(
        world.fake.inbox.getThreadPaged(String(thread._id), {}, TH_ONLY),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        world.fake.inbox.assertThreadInScope(String(thread._id), TH_ONLY),
      ).rejects.toBeInstanceOf(NotFoundException);
    }
  });

  it('serves an in-scope thread, and HQ reaches an unlinked one', async () => {
    const world = seedScopeWorld();
    const view = await world.fake.inbox.getThread(
      String(world.legacyInApp._id),
      TH_ONLY,
    );
    expect(view.thread.id).toBe(String(world.legacyInApp._id));
    await expect(
      world.fake.inbox.assertThreadInScope(
        String(world.thLinkedLine._id),
        TH_ONLY,
      ),
    ).resolves.toBeUndefined();
    await expect(
      world.fake.inbox.assertThreadInScope(
        String(world.unlinkedLine._id),
        HQ_ACCESS,
      ),
    ).resolves.toBeUndefined();
  });
});

/**
 * #4361 (BE-02, page 12): the side menu counts through the real service on
 * the fakes below: the paged list's filter, its market scope (the `$lookup`
 * that reads only `market`), and one `$count` per menu item.
 */
describe('SupportInboxService side-menu counts (#4361)', () => {
  const NOW = new Date('2026-10-30T05:00:00.000Z');
  const SCOPE_TH = [
    { $match: { gogocash_user_id: { $ne: null } } },
    {
      $lookup: {
        from: 'users',
        localField: 'gogocash_user_id',
        foreignField: '_id',
        pipeline: [{ $project: { _id: 0, market: 1 } }],
        as: '_scope_user',
      },
    },
    {
      $match: {
        _scope_user: { $elemMatch: { market: { $in: ['TH', null] } } },
      },
    },
    { $project: { _scope_user: 0 } },
  ];

  function seedCountWorld() {
    const fake = makeFakes();
    const thUser = fake.seedUser({ market: 'TH' });
    const vnUser = fake.seedUser({ market: 'VN' });
    // Pre-#1890 account with no market: read as the home market (TH).
    const legacyUser = fake.seedUser({});
    const inApp = (user: { _id: Types.ObjectId }, status: string) =>
      fake.seedThread({
        channel: 'in_app',
        channel_user_id: String(user._id),
        gogocash_user_id: user._id,
        status,
      });
    inApp(thUser, 'open');
    inApp(vnUser, 'draft_ready');
    inApp(legacyUser, 'closed');
    fake.seedThread({
      channel: 'line_oa',
      gogocash_user_id: thUser._id,
      status: 'waiting_customer',
    });
    // Unlinked LINE thread: head office only.
    fake.seedThread({
      channel: 'line_oa',
      gogocash_user_id: null,
      status: 'open',
    });
    fake.seedThread({
      channel: 'messenger',
      gogocash_user_id: thUser._id,
      status: 'awaiting_draft',
    });
    // Linked to a member who no longer exists: head office only.
    fake.seedThread({
      channel: 'messenger',
      gogocash_user_id: oid(),
      status: 'open',
    });
    return fake;
  }

  const countsOf = async (
    fake: ReturnType<typeof makeFakes>,
    query: SupportThreadListQuery,
    access: AdminGeoAccess,
  ) => (await fake.inbox.summarizeThreads(query, access, NOW)).summary.counts;

  it('head office counts every thread per menu item, unlinked and orphan threads included', async () => {
    const fake = seedCountWorld();
    await expect(
      fake.inbox.summarizeThreads({}, HQ_ACCESS, NOW),
    ).resolves.toEqual({
      summary: {
        counts: { all: 7, waiting: 5, in_app: 3, line_oa: 2, messenger: 2 },
        totals: {},
        items: {},
        asOf: '2026-10-30T05:00:00.000Z',
      },
    });
  });

  it('a TH admin counts only threads linked to TH members, a member with no market as TH', async () => {
    const fake = seedCountWorld();
    await expect(countsOf(fake, {}, TH_ONLY)).resolves.toEqual({
      all: 4,
      waiting: 2,
      in_app: 2,
      line_oa: 1,
      messenger: 1,
    });
  });

  it('a VN admin counts only the VN member thread', async () => {
    const fake = seedCountWorld();
    await expect(countsOf(fake, {}, VN_ONLY)).resolves.toEqual({
      all: 1,
      waiting: 1,
      in_app: 1,
      line_oa: 0,
      messenger: 0,
    });
  });

  it('an empty country assignment counts nothing and reads nothing', async () => {
    const fake = seedCountWorld();
    const aggregate = jest.spyOn(fake.models.threadModel, 'aggregate');
    await expect(countsOf(fake, {}, EMPTY_ASSIGNMENT)).resolves.toEqual({
      all: 0,
      waiting: 0,
      in_app: 0,
      line_oa: 0,
      messenger: 0,
    });
    expect(aggregate).not.toHaveBeenCalled();
  });

  const FRAMES: Array<[string, AdminGeoAccess, SupportThreadListQuery]> = [
    ['head office, nothing picked', HQ_ACCESS, {}],
    ['TH, status open', TH_ONLY, { status: 'open' }],
    ['head office, Waiting picked', HQ_ACCESS, { unanswered: true }],
    ['VN, LINE picked', VN_ONLY, { channel: 'line_oa' }],
  ];

  it.each(FRAMES)(
    'every count equals the rows its menu item opens (%s)',
    async (_label, access, query) => {
      const fake = seedCountWorld();
      const counts = await countsOf(fake, query, access);
      const rows = async (frame: SupportThreadListQuery) =>
        (await fake.inbox.listThreadsPaged({ ...frame, limit: 50 }, access))
          .items.length;
      const { channel, status, unanswered } = query;
      expect(counts).toEqual({
        all: await rows({}),
        waiting: await rows({ channel, status, unanswered: true }),
        in_app: await rows({ status, unanswered, channel: 'in_app' }),
        line_oa: await rows({ status, unanswered, channel: 'line_oa' }),
        messenger: await rows({ status, unanswered, channel: 'messenger' }),
      });
    },
  );

  it('picking a menu item never zeroes the others, and All ignores every filter', async () => {
    const fake = seedCountWorld();
    await expect(
      countsOf(fake, { channel: 'line_oa' }, HQ_ACCESS),
    ).resolves.toEqual({
      all: 7,
      waiting: 1,
      in_app: 3,
      line_oa: 2,
      messenger: 2,
    });
    await expect(
      countsOf(fake, { unanswered: true }, HQ_ACCESS),
    ).resolves.toEqual({
      all: 7,
      waiting: 5,
      in_app: 2,
      line_oa: 1,
      messenger: 2,
    });
    await expect(
      countsOf(fake, { status: 'closed' }, HQ_ACCESS),
    ).resolves.toEqual({
      all: 7,
      waiting: 0,
      in_app: 1,
      line_oa: 0,
      messenger: 0,
    });
  });

  it("counts through the list's filter and market scope: the match, the scope stages and one bounded $count per item", async () => {
    const fake = seedCountWorld();
    const aggregate = jest.spyOn(fake.models.threadModel, 'aggregate');
    await fake.inbox.summarizeThreads({ status: 'open' }, TH_ONLY, NOW);
    const open = { $in: ['open'] };
    const pipelineFor = (match: Record<string, unknown>) => [
      [{ $match: match }, ...SCOPE_TH, { $count: 'threads' }],
      { maxTimeMS: 5_000 },
    ];
    expect(aggregate.mock.calls).toEqual([
      pipelineFor({}),
      pipelineFor({ status: open }),
      pipelineFor({ channel: 'in_app', status: open }),
      pipelineFor({ channel: 'line_oa', status: open }),
      pipelineFor({ channel: 'messenger', status: open }),
    ]);
  });
});

describe('SupportInboxService staff mute (S14, T7)', () => {
  const NOW = new Date('2026-09-27T05:00:00.000Z');
  const HOUR = 3600_000;
  const DAY = 24 * HOUR;

  function inAppThread(fake: ReturnType<typeof makeFakes>) {
    const member = fake.seedUser({ market: 'TH' });
    const thread = fake.seedThread({
      channel: 'in_app',
      channel_user_id: String(member._id),
      gogocash_user_id: member._id,
      status: 'open',
    });
    return { member, thread };
  }

  it('sets support_blocked_until and the member send is refused with 403 SUPPORT_CHAT_PAUSED', async () => {
    const fake = makeFakes();
    const { member, thread } = inAppThread(fake);
    const until = new Date(Date.now() + 2 * HOUR);

    const result = await fake.inbox.muteThread(String(thread._id), until);
    expect(result).toEqual({
      ok: true,
      supportBlockedUntil: until,
      changed: true,
      gogocashUserId: String(member._id),
    });
    expect(fake.threads[0].support_blocked_until).toEqual(until);

    await expect(
      fake.chat.send(String(member._id), {
        client_message_id: '3f1c9a52-8d0b-4e7a-9c61-2b5d7e8f9a10',
        kind: 'text',
        body: 'hello?',
      } as never),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: 'SUPPORT_CHAT_PAUSED', until: until.toISOString() },
    });
    expect(
      fake.messages.filter((row) => row.direction === 'inbound'),
    ).toHaveLength(0);
  });

  it('lifts a mute with until=null, after which the member can send again', async () => {
    const fake = makeFakes();
    const { member, thread } = inAppThread(fake);
    await fake.inbox.muteThread(
      String(thread._id),
      new Date(Date.now() + HOUR),
    );

    const lifted = await fake.inbox.muteThread(String(thread._id), null);
    expect(lifted).toMatchObject({ supportBlockedUntil: null, changed: true });
    expect(fake.threads[0].support_blocked_until).toBeNull();

    const sent = await fake.chat.send(String(member._id), {
      client_message_id: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
      kind: 'text',
      body: 'thanks',
    } as never);
    expect(sent.created).toBe(true);
  });

  it('reports changed=false when the same mute is repeated or an inactive mute is lifted', async () => {
    const fake = makeFakes();
    const { thread } = inAppThread(fake);
    const until = new Date(NOW.getTime() + DAY);
    await fake.inbox.muteThread(String(thread._id), until, { now: NOW });
    await expect(
      fake.inbox.muteThread(String(thread._id), until, { now: NOW }),
    ).resolves.toMatchObject({ changed: false });

    const other = inAppThread(fake).thread;
    await expect(
      fake.inbox.muteThread(String(other._id), null, { now: NOW }),
    ).resolves.toMatchObject({ changed: false, supportBlockedUntil: null });
  });

  it('refuses an until in the past, now, or more than 30 days ahead (400 INVALID_MUTE_UNTIL)', async () => {
    const fake = makeFakes();
    const { thread } = inAppThread(fake);
    for (const until of [
      new Date(NOW.getTime() - 1),
      NOW,
      new Date(NOW.getTime() + 30 * DAY + 1),
      new Date(Number.NaN),
    ]) {
      await expect(
        fake.inbox.muteThread(String(thread._id), until, { now: NOW }),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'INVALID_MUTE_UNTIL' },
      });
    }
    await expect(
      fake.inbox.muteThread(
        String(thread._id),
        new Date(NOW.getTime() + 30 * DAY),
        { now: NOW },
      ),
    ).resolves.toMatchObject({ changed: true });
  });

  it('refuses to mute a LINE or Messenger thread (409 THREAD_MUTE_FORBIDDEN): it could not stop those messages', async () => {
    const fake = makeFakes();
    for (const channel of ['line_oa', 'messenger']) {
      const thread = fake.seedThread({ channel });
      await expect(
        fake.inbox.muteThread(
          String(thread._id),
          new Date(NOW.getTime() + DAY),
          {
            now: NOW,
          },
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'THREAD_MUTE_FORBIDDEN' },
      });
      expect(thread.support_blocked_until).toBeUndefined();
    }
  });

  it('404s an unknown thread id', async () => {
    const fake = makeFakes();
    await expect(
      fake.inbox.muteThread(String(oid()), new Date(NOW.getTime() + DAY), {
        now: NOW,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('SupportInboxService PDPA export and erasure (S14, T5)', () => {
  function seedMember(fake: ReturnType<typeof makeFakes>) {
    const member = fake.seedUser({ market: 'TH' });
    const other = fake.seedUser({ market: 'TH' });
    const inApp = fake.seedThread({
      channel: 'in_app',
      channel_user_id: String(member._id),
      // Defensive: found by channel_user_id even if the link field is absent.
      gogocash_user_id: null,
      status: 'closed',
      closed_at: new Date('2026-09-20T00:00:00Z'),
      resolved_via: 'self_serve',
      csat: {
        score: 'helpful',
        reason: null,
        at: new Date('2026-09-20T01:00:00Z'),
      },
    });
    const line = fake.seedThread({
      channel: 'line_oa',
      channel_user_id: 'U-line-user-id',
      gogocash_user_id: member._id,
      linked_how: 'id_line',
    });
    const othersThread = fake.seedThread({
      channel: 'in_app',
      channel_user_id: String(other._id),
      gogocash_user_id: other._id,
    });
    fake.seedMessage({
      thread_id: inApp._id,
      channel: 'in_app',
      direction: 'inbound',
      provider_message_id: `in_app:${String(member._id)}:k1`,
      body: 'My cashback is missing',
      kind: 'topic',
      topic: 'missing_cashback',
      createdAt: new Date('2026-09-19T00:00:00Z'),
    });
    fake.seedMessage({
      thread_id: inApp._id,
      channel: 'in_app',
      direction: 'inbound',
      provider_message_id: `in_app:${String(member._id)}:k2`,
      body: '[context]',
      kind: 'context',
      context: {
        type: 'missing_order',
        ref_id: oid(),
        snapshot: { shop_name: 'Shop', source_status: 'pending' },
      },
      attachment_ids: ['att-1', 'att-2'],
      createdAt: new Date('2026-09-19T00:01:00Z'),
    });
    fake.seedMessage({
      thread_id: inApp._id,
      channel: 'in_app',
      direction: 'outbound',
      provider_message_id: 'out:thread:staff-key',
      provider_retry_key: 'retry-uuid',
      body: 'We found it',
      sent_by_admin_id: 'admin-secret-id',
      sender_display_name: 'Staff Name',
      delivery_kind: 'in_app',
      delivery_state: 'sent',
      createdAt: new Date('2026-09-19T00:02:00Z'),
    });
    fake.seedMessage({
      thread_id: inApp._id,
      channel: 'in_app',
      direction: 'outbound',
      provider_message_id: 'sys:closed:x',
      body: 'Conversation closed',
      kind: 'system',
      system_code: 'closed',
      system_vars: { resolved_via: 'self_serve' },
      createdAt: new Date('2026-09-20T00:00:00Z'),
    });
    fake.seedMessage({
      thread_id: line._id,
      channel: 'line_oa',
      direction: 'inbound',
      provider_message_id: 'line-msg-1',
      body: 'hello from LINE',
      createdAt: new Date('2026-09-18T00:00:00Z'),
    });
    fake.seedMessage({
      thread_id: othersThread._id,
      channel: 'in_app',
      direction: 'inbound',
      provider_message_id: 'in_app:other:k',
      body: 'someone else',
    });
    return { member, other, inApp, line, othersThread };
  }

  it('exports the member in-app and linked threads with kind, topic and context type, and no staff or provider ids', async () => {
    const fake = makeFakes();
    const { member } = seedMember(fake);

    const bundle = await fake.inbox.gatherForUser(String(member._id));

    expect(bundle.supportThreads).toHaveLength(2);
    expect(bundle.supportThreads).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          channel: 'in_app',
          status: 'closed',
          closedAt: new Date('2026-09-20T00:00:00Z'),
          resolvedVia: 'self_serve',
          csat: {
            score: 'helpful',
            reason: null,
            at: new Date('2026-09-20T01:00:00Z'),
          },
        }),
        expect.objectContaining({ channel: 'line_oa' }),
      ]),
    );
    expect(bundle.supportMessages.map((row) => row.body)).toEqual([
      'hello from LINE',
      'My cashback is missing',
      '[context]',
      'We found it',
      'Conversation closed',
    ]);
    expect(bundle.supportMessages[1]).toEqual({
      channel: 'in_app',
      direction: 'inbound',
      kind: 'topic',
      body: 'My cashback is missing',
      topic: 'missing_cashback',
      contextType: null,
      outcome: null,
      attachmentCount: 0,
      createdAt: new Date('2026-09-19T00:00:00Z'),
    });
    expect(bundle.supportMessages[2]).toMatchObject({
      kind: 'context',
      contextType: 'missing_order',
      attachmentCount: 2,
    });
    expect(bundle.supportMessages[3]).toMatchObject({
      direction: 'outbound',
      deliveryState: 'sent',
    });
    // Legacy LINE rows read as plain text.
    expect(bundle.supportMessages[0]).toMatchObject({ kind: 'text' });

    const json = JSON.stringify(bundle);
    for (const secret of [
      'admin-secret-id',
      'Staff Name',
      'out:thread:staff-key',
      'retry-uuid',
      'U-line-user-id',
      'line-msg-1',
      'someone else',
      'att-1',
      'resolved_via',
    ]) {
      expect(json).not.toContain(secret);
    }
    expect(json).not.toMatch(/sent_?by|provider|snapshot|ref_?id/i);
  });

  it('returns empty sections for an invalid id', async () => {
    const fake = makeFakes();
    await expect(fake.inbox.gatherForUser('not-an-id')).resolves.toEqual({
      supportThreads: [],
      supportMessages: [],
    });
  });

  it('erasure deletes the in-app thread (by channel_user_id) and linked threads with their messages, and nothing else', async () => {
    const fake = makeFakes();
    const { member, othersThread } = seedMember(fake);

    await fake.inbox.deleteForUser(String(member._id));

    expect(fake.threads.map((row) => String(row._id))).toEqual([
      String(othersThread._id),
    ]);
    expect(fake.messages.map((row) => row.body)).toEqual(['someone else']);
  });

  it("erasure also deletes the member's own in-app messages whose thread is already gone", async () => {
    const fake = makeFakes();
    const member = fake.seedUser({ market: 'TH' });
    const other = fake.seedUser({ market: 'TH' });
    // A member write that lost its thread to a concurrent delete: no thread
    // points at these rows any more.
    fake.seedMessage({
      thread_id: oid(),
      channel: 'in_app',
      direction: 'inbound',
      provider_message_id: `in_app:${String(member._id)}:orphan`,
      body: 'orphaned member text',
    });
    fake.seedMessage({
      thread_id: oid(),
      channel: 'in_app',
      direction: 'inbound',
      provider_message_id: `in_app:${String(other._id)}:orphan`,
      body: 'someone else',
    });

    await fake.inbox.deleteForUser(String(member._id));

    expect(fake.messages.map((row) => row.body)).toEqual(['someone else']);
  });

  it('erasure deletes a provider message that landed between its message delete and its thread delete', async () => {
    const fake = makeFakes();
    const member = fake.seedUser({ market: 'TH' });
    const line = fake.seedThread({
      channel: 'line_oa',
      channel_user_id: 'U-erasing',
      gogocash_user_id: member._id,
      linked_how: 'id_line',
    });
    fake.seedMessage({ thread_id: line._id, channel: 'line_oa', body: 'old' });
    const deleteMessages = fake.models.messageModel.deleteMany;
    let calls = 0;
    fake.models.messageModel.deleteMany = async (filter: Row = {}) => {
      const result = await deleteMessages(filter);
      calls += 1;
      if (calls === 1) {
        // A LINE inbound found the thread, inserted after the message delete
        // and finished its thread write before the thread delete.
        fake.seedMessage({
          thread_id: line._id,
          channel: 'line_oa',
          direction: 'inbound',
          provider_message_id: 'line-mid-racing',
          body: 'racing member text',
        });
      }
      return result;
    };

    await fake.inbox.deleteForUser(String(member._id));

    expect(fake.threads).toHaveLength(0);
    expect(fake.messages).toHaveLength(0);
  });

  it('erasure keeps a provider message whose thread its inbound write re-created (unlinked) under the same id', async () => {
    const fake = makeFakes();
    const member = fake.seedUser({ market: 'TH' });
    const line = fake.seedThread({
      channel: 'line_oa',
      channel_user_id: 'U-recreated',
      gogocash_user_id: member._id,
      linked_how: 'id_line',
    });
    const deleteMessages = fake.models.messageModel.deleteMany;
    let messageDeletes = 0;
    fake.models.messageModel.deleteMany = async (filter: Row = {}) => {
      const result = await deleteMessages(filter);
      messageDeletes += 1;
      if (messageDeletes === 1) {
        fake.seedMessage({
          thread_id: line._id,
          channel: 'line_oa',
          direction: 'inbound',
          provider_message_id: 'line-mid-kept',
          body: 'kept for staff',
        });
      }
      return result;
    };
    const deleteThreads = fake.models.threadModel.deleteMany;
    fake.models.threadModel.deleteMany = async (filter: Row = {}) => {
      const result = await deleteThreads(filter);
      // The inbound's second upsert ran after the thread delete: the thread
      // comes back unlinked under the same id (support-inbox.service.ts).
      fake.seedThread({
        _id: line._id,
        channel: 'line_oa',
        channel_user_id: 'U-recreated',
        gogocash_user_id: null,
        linked_how: null,
      });
      return result;
    };

    await fake.inbox.deleteForUser(String(member._id));

    expect(fake.threads.map((row) => String(row._id))).toEqual([
      String(line._id),
    ]);
    expect(fake.messages.map((row) => row.body)).toEqual(['kept for staff']);
  });

  it('erasure is a no-op for an invalid id or a member with no threads', async () => {
    const fake = makeFakes();
    seedMember(fake);
    await fake.inbox.deleteForUser('not-an-id');
    await fake.inbox.deleteForUser(String(oid()));
    expect(fake.threads).toHaveLength(3);
    expect(fake.messages).toHaveLength(6);
  });
});

/* -------------------------------------------------------------------------- */
/* In-memory Mongo fakes                                                       */
/* -------------------------------------------------------------------------- */

function getPath(row: Row, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (value, key) =>
        value && typeof value === 'object' ? (value as Row)[key] : undefined,
      row,
    );
}

function comparable(value: unknown): unknown {
  if (value instanceof Date) return value.getTime();
  if (value instanceof Types.ObjectId) return String(value);
  return value;
}

function same(a: unknown, b: unknown): boolean {
  if (b === null) return a === null || a === undefined;
  return comparable(a) === comparable(b);
}

function isOperatorObject(value: unknown): value is Row {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    !(value instanceof Date) &&
    !(value instanceof Types.ObjectId) &&
    !Array.isArray(value) &&
    Object.keys(value as Row).some((key) => key.startsWith('$'))
  );
}

function matchesCondition(value: unknown, condition: unknown): boolean {
  if (!isOperatorObject(condition)) return same(value, condition);
  return Object.entries(condition).every(([op, arg]) => {
    const left = comparable(value) as number;
    const right = comparable(arg) as number;
    switch (op) {
      case '$in':
        return (arg as unknown[]).some((item) => same(value, item));
      case '$nin':
        return !(arg as unknown[]).some((item) => same(value, item));
      case '$ne':
        return !same(value, arg);
      case '$gt':
        return value !== undefined && value !== null && left > right;
      case '$gte':
        return value !== undefined && value !== null && left >= right;
      case '$lt':
        return value !== undefined && value !== null && left < right;
      case '$lte':
        return value !== undefined && value !== null && left <= right;
      case '$exists':
        return (value !== undefined) === Boolean(arg);
      case '$regex':
        return (
          typeof value === 'string' && new RegExp(arg as string).test(value)
        );
      case '$elemMatch':
        return (
          Array.isArray(value) &&
          value.some((item) => matches(item as Row, arg as Row))
        );
      default:
        throw new Error(`fake: unsupported operator ${op}`);
    }
  });
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Row[]).some((branch) => matches(row, branch));
    }
    if (key === '$and') {
      return (condition as Row[]).every((branch) => matches(row, branch));
    }
    return matchesCondition(getPath(row, key), condition);
  });
}

function applyUpdate(row: Row, update: Row) {
  Object.assign(row, (update.$set as Row) ?? {});
  for (const [key, value] of Object.entries((update.$max as Row) ?? {})) {
    const current = row[key];
    if (
      current === undefined ||
      current === null ||
      (comparable(value) as number) > (comparable(current) as number)
    ) {
      row[key] = value;
    }
  }
}

function sortRows(rows: Row[], sort: Record<string, 1 | -1>): Row[] {
  return [...rows].sort((a, b) => {
    for (const [key, dir] of Object.entries(sort)) {
      const left = comparable(a[key]) as number | string;
      const right = comparable(b[key]) as number | string;
      if (left < right) return -dir;
      if (left > right) return dir;
    }
    return 0;
  });
}

function evalExpr(row: Row, expr: unknown): unknown {
  if (typeof expr === 'string' && expr.startsWith('$')) {
    return getPath(row, expr.slice(1));
  }
  if (isOperatorObject(expr) && '$ifNull' in expr) {
    for (const part of expr.$ifNull as unknown[]) {
      const value = evalExpr(row, part);
      if (value !== null && value !== undefined) return value;
    }
    return null;
  }
  return expr;
}

function project(row: Row, spec: Row): Row {
  const values = Object.values(spec);
  const inclusive = values.some((value) => value === 1);
  if (inclusive) {
    const out: Row = {};
    for (const [key, value] of Object.entries(spec)) {
      if (value === 1 && row[key] !== undefined) out[key] = row[key];
    }
    if (spec._id !== 0 && row._id !== undefined) out._id = row._id;
    return out;
  }
  const out: Row = { ...row };
  for (const [key, value] of Object.entries(spec)) {
    if (value === 0) delete out[key];
  }
  return out;
}

function hydrate(store: Row[], row: Row) {
  const doc: Row = { ...row };
  Object.defineProperty(doc, 'save', {
    enumerable: false,
    value: async () => {
      Object.assign(row, doc);
      return doc;
    },
  });
  return doc as Row & { save: () => Promise<Row> };
}

class FakeQuery<T> implements PromiseLike<T> {
  private sortSpec?: Record<string, 1 | -1>;
  private limitN?: number;
  private asLean = false;

  constructor(
    private readonly store: Row[],
    private readonly pick: (lean: boolean) => Row[] | Row | null,
    private readonly many: boolean,
  ) {}

  sort(spec: Record<string, 1 | -1>) {
    this.sortSpec = spec;
    return this;
  }
  limit(n: number) {
    this.limitN = n;
    return this;
  }
  select() {
    return this;
  }
  lean() {
    this.asLean = true;
    return this;
  }

  private run(): T {
    const picked = this.pick(this.asLean);
    if (!this.many) return picked as T;
    let rows = picked as Row[];
    if (this.sortSpec) rows = sortRows(rows, this.sortSpec);
    if (this.limitN !== undefined) rows = rows.slice(0, this.limitN);
    return rows.map((row) =>
      this.asLean ? { ...row } : hydrate(this.store, row),
    ) as T;
  }

  then<R1 = T, R2 = never>(
    onFulfilled?: ((value: T) => R1 | PromiseLike<R1>) | null,
    onRejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    return Promise.resolve()
      .then(() => this.run())
      .then(onFulfilled, onRejected);
  }
}

function fakeModel(
  store: Row[],
  collections: Record<string, Row[]>,
  options: { unique?: string[][] } = {},
) {
  const one = (row: Row | undefined, lean: boolean) =>
    row ? (lean ? { ...row } : hydrate(store, row)) : null;
  const violatesUnique = (doc: Row) =>
    (options.unique ?? []).some((fields) =>
      store.some((row) =>
        fields.every((field) => same(row[field], doc[field])),
      ),
    );
  return {
    collection: { createIndex: async () => 'ok' },
    find: (filter: Row = {}) =>
      new FakeQuery<Row[]>(
        store,
        () => store.filter((row) => matches(row, filter)),
        true,
      ),
    findOne: (filter: Row = {}) =>
      new FakeQuery<Row | null>(
        store,
        (lean) =>
          one(
            store.find((row) => matches(row, filter)),
            lean,
          ),
        false,
      ),
    findById: (id: unknown) =>
      new FakeQuery<Row | null>(
        store,
        (lean) =>
          one(
            store.find((row) => String(row._id) === String(id)),
            lean,
          ),
        false,
      ),
    findOneAndUpdate: (filter: Row, update: Row, opts?: { upsert?: boolean }) =>
      new FakeQuery<Row | null>(
        store,
        (lean) => {
          let row = store.find((item) => matches(item, filter));
          if (!row && opts?.upsert) {
            row = {
              _id: oid(),
              createdAt: new Date(),
              ...((update.$setOnInsert as Row) ?? {}),
            };
            store.push(row);
          } else if (row) {
            applyUpdate(row, update);
          }
          return one(row, lean);
        },
        false,
      ),
    updateOne: async (filter: Row, update: Row) => {
      const row = store.find((item) => matches(item, filter));
      if (!row) return { matchedCount: 0, modifiedCount: 0 };
      applyUpdate(row, update);
      return { matchedCount: 1, modifiedCount: 1 };
    },
    create: async (doc: Row) => {
      if (violatesUnique(doc)) {
        throw Object.assign(new Error('dup'), { code: 11000 });
      }
      const row: Row = { _id: oid(), createdAt: new Date(), ...doc };
      store.push(row);
      return hydrate(store, row);
    },
    countDocuments: async (filter: Row = {}, opts?: { limit?: number }) => {
      const n = store.filter((row) => matches(row, filter)).length;
      return opts?.limit ? Math.min(n, opts.limit) : n;
    },
    deleteMany: async (filter: Row = {}) => {
      const keep = store.filter((row) => !matches(row, filter));
      const deletedCount = store.length - keep.length;
      store.splice(0, store.length, ...keep);
      return { deletedCount };
    },
    aggregate: async (pipeline: Row[]) => runPipeline(pipeline),
  };

  // `$unionWith` re-reads the same collection through its own pipeline.
  function runPipeline(pipeline: Row[]): Row[] {
    let rows = store.map((row) => ({ ...row }));
    for (const stage of pipeline) {
      const [op] = Object.keys(stage);
      const arg = stage[op] as Row;
      switch (op) {
        case '$unionWith':
          rows = [
            ...rows,
            ...runPipeline((arg.pipeline as Row[] | undefined) ?? []),
          ];
          break;
        case '$match':
          rows = rows.filter((row) => matches(row, arg));
          break;
        case '$lookup': {
          const foreign = collections[arg.from as string] ?? [];
          const inner = (arg.pipeline as Row[] | undefined) ?? [];
          rows = rows.map((row) => {
            const local = row[arg.localField as string];
            let joined = foreign
              .filter(
                (other) =>
                  local !== null &&
                  local !== undefined &&
                  same(other[arg.foreignField as string], local),
              )
              .map((other) => ({ ...other }));
            for (const innerStage of inner) {
              if (innerStage.$project) {
                joined = joined.map((other) =>
                  project(other, innerStage.$project as Row),
                );
              } else {
                throw new Error('fake: unsupported $lookup stage');
              }
            }
            return { ...row, [arg.as as string]: joined };
          });
          break;
        }
        case '$project':
          rows = rows.map((row) => project(row, arg));
          break;
        case '$addFields':
          rows = rows.map((row) => {
            const next = { ...row };
            for (const [key, expr] of Object.entries(arg)) {
              next[key] = evalExpr(row, expr);
            }
            return next;
          });
          break;
        case '$sort':
          rows = sortRows(rows, arg as Record<string, 1 | -1>);
          break;
        case '$limit':
          rows = rows.slice(0, stage.$limit as number);
          break;
        case '$count':
          // As MongoDB: no document at all when nothing reaches $count.
          rows =
            rows.length > 0 ? [{ [stage.$count as string]: rows.length }] : [];
          break;
        default:
          throw new Error(`fake: unsupported stage ${op}`);
      }
    }
    return rows;
  }
}

function makeFakes() {
  const threads: Row[] = [];
  const messages: Row[] = [];
  const users: Row[] = [];
  const collections: Record<string, Row[]> = { users };

  const threadModel = fakeModel(threads, collections, {
    unique: [['channel', 'channel_user_id']],
  });
  const messageModel = fakeModel(messages, collections, {
    unique: [['channel', 'provider_message_id']],
  });
  const userModel = fakeModel(users, collections);
  const conversionModel = fakeModel([], collections);
  const missingOrderModel = fakeModel([], collections);
  const withdrawModel = fakeModel([], collections);

  const inbox = new SupportInboxService(
    threadModel as never,
    messageModel as never,
    userModel as never,
    conversionModel as never,
    missingOrderModel as never,
  );
  const chat = new SupportChatService(
    threadModel as never,
    messageModel as never,
    userModel as never,
    inbox,
    new SupportChatContextService(
      missingOrderModel as never,
      withdrawModel as never,
    ),
  );

  const seedUser = (over: Row = {}) => {
    const row: Row = { _id: oid(), ...over };
    users.push(row);
    return row as Row & { _id: Types.ObjectId };
  };
  const seedThread = (over: Row = {}) => {
    const row: Row = {
      _id: oid(),
      channel: 'line_oa',
      channel_user_id: `U-${String(oid())}`,
      gogocash_user_id: null,
      linked_how: null,
      status: 'open',
      last_inbound_at: new Date(),
      last_message_at: new Date(),
      createdAt: new Date(),
      ...over,
    };
    threads.push(row);
    return row;
  };
  const seedMessage = (over: Row) => {
    const row: Row = {
      _id: oid(),
      createdAt: new Date(),
      sent_by_admin_id: null,
      ...over,
    };
    messages.push(row);
    return row;
  };

  return {
    inbox,
    chat,
    threads,
    messages,
    users,
    models: { threadModel, messageModel },
    seedUser,
    seedThread,
    seedMessage,
  };
}
