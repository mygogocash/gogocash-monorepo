import {
  ADMIN_V2_INBOX_BLOCK_FORBIDDEN_MESSAGE,
  ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE,
  ADMIN_V2_INBOX_THREAD_NOT_FOUND_MESSAGE,
  SUPPORT_CHAT_PAGE_MAX,
} from '@gogocash/contracts';
import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Types } from 'mongoose';

import { HQ_ACCESS, type AdminGeoAccess } from '../admin/scope/admin-geo-scope';

import { SupportChatContextService } from './support-chat-context.service';
import { MongoSupportChatAdapter } from './support-chat.mongo.adapter';
import { SupportChatService } from './support-chat.service';
import { MongoSupportInboxListAdapter } from './support-inbox-list.mongo.adapter';
import { MongoSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.mongo.adapter';
import { MongoSupportInboxSendAdapter } from './support-inbox-send.mongo.adapter';
import { MongoSupportInboxStoreAdapter } from './support-inbox-store.mongo.adapter';
import { MongoSupportInboxThreadAdapter } from './support-inbox-thread.mongo.adapter';
import { MongoSupportInboxNotesAdapter } from './support-inbox-notes.mongo.adapter';
import { SupportInboxNotesService } from './support-inbox-notes.service';
import {
  SupportInboxService,
  type SupportThreadListQuery,
} from './support-inbox.service';
import { MongoSupportLineAutoAckAdapter } from './support-line-auto-ack.mongo.adapter';
import { MongoSupportInboxMemberAdapter } from './support-inbox-member.mongo.adapter';

/**
 * S14 (plan 2026-09-27 §5.5, §13 T3/T5/T7, §14): admin market scope on the
 * Customer Inbox, the staff mute, and the PDPA export/erasure of support chat.
 * #4273: the v2 inbox's chat state (last message, topic, the team flags and
 * the block) and its search, inside the same market scope.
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
      // Fail-closed: this file leaves SUPPORT_CHAT_ENABLED unset.
      in_app_enabled: false,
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

  /**
   * #4273 slice 1: the same summary also says whether in-app chat is on.
   * Only the literal `SUPPORT_CHAT_ENABLED=1` is on. The switch is
   * process-global, so an empty country assignment still reports it and
   * still reads nothing.
   */
  describe('in-app switch (#4273 slice 1)', () => {
    const ENV = 'SUPPORT_CHAT_ENABLED';
    const prior = process.env[ENV];

    afterEach(() => {
      if (prior === undefined) delete process.env[ENV];
      else process.env[ENV] = prior;
    });

    function setSwitch(value: string | undefined): void {
      if (value === undefined) delete process.env[ENV];
      else process.env[ENV] = value;
    }

    const HQ_COUNTS = {
      all: 7,
      waiting: 5,
      in_app: 3,
      line_oa: 2,
      messenger: 2,
    };
    const ZERO_COUNTS = {
      all: 0,
      waiting: 0,
      in_app: 0,
      line_oa: 0,
      messenger: 0,
    };

    it.each<[string, string | undefined, boolean]>([
      ['unset', undefined, false],
      ['0', '0', false],
      ['true', 'true', false],
      ['a padded 1', ' 1 ', false],
      ['1', '1', true],
    ])(
      'summarizeThreads reports SUPPORT_CHAT_ENABLED %s as %s and keeps the list counts',
      async (_label, value, enabled) => {
        setSwitch(value);
        const fake = seedCountWorld();
        const read = await fake.inbox.summarizeThreads({}, HQ_ACCESS, NOW);
        expect(read.in_app_enabled).toBe(enabled);
        expect(read.summary.counts).toEqual(HQ_COUNTS);
        expect(Object.keys(read.summary).sort()).toEqual([
          'asOf',
          'counts',
          'items',
          'totals',
        ]);
      },
    );

    it.each<[string, string | undefined, boolean]>([
      ['off', undefined, false],
      ['on', '1', true],
    ])(
      'an empty country assignment still reports the switch %s and reads nothing',
      async (_label, value, enabled) => {
        setSwitch(value);
        const fake = seedCountWorld();
        const aggregate = jest.spyOn(fake.models.threadModel, 'aggregate');
        const read = await fake.inbox.summarizeThreads(
          {},
          EMPTY_ASSIGNMENT,
          NOW,
        );
        expect(read.in_app_enabled).toBe(enabled);
        expect(read.summary.counts).toEqual(ZERO_COUNTS);
        expect(aggregate).not.toHaveBeenCalled();
      },
    );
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

const ADMIN_ACTOR = { id: 'admin-1', label: 'agent' };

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

  // #4273 slice 2, founder decision 1A (6 Nov 2026): notes for admins are
  // left out of the member's self-serve export, as R43 left staff notes out
  // of the withdrawal export; they are given on request through the rights
  // process. They are still erased with the member (below).
  it('never exports notes for admins: the bundle holds the chats only', async () => {
    const fake = makeFakes();
    const { member } = seedMember(fake);
    fake.seedNote({
      user_id: member._id,
      text: 'Asked about a missing order',
      author_id: 'admin-secret-id',
      author_label: 'Staff Name',
    });

    const bundle = await fake.inbox.gatherForUser(String(member._id));

    expect(Object.keys(bundle).sort()).toEqual([
      'supportMessages',
      'supportThreads',
    ]);
    expect(JSON.stringify(bundle)).not.toContain('Asked about a missing order');
  });

  it('erasure deletes every note about the member, even with no chat, and no other note', async () => {
    const fake = makeFakes();
    const member = fake.seedUser({ market: 'TH' });
    const other = fake.seedUser({ market: 'TH' });
    fake.seedNote({ user_id: member._id, text: 'one' });
    fake.seedNote({ user_id: member._id, text: 'two' });
    fake.seedNote({ user_id: other._id, text: 'someone else' });
    const log = jest
      .spyOn(
        (fake.inbox as unknown as { logger: { log: (m: string) => void } })
          .logger,
        'log',
      )
      .mockImplementation(() => undefined);

    await fake.inbox.deleteForUser(String(member._id));

    expect(fake.notes.map((row) => row.text)).toEqual(['someone else']);
    expect(log).toHaveBeenCalledWith(
      'support.member_data_deleted threads=0 messages=0 notes=2',
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain(String(member._id));
  });

  // Review round 1, M1: the purge's second, best-effort pass after the
  // anonymizing write deletes only the notes.
  it('deleteNotesForUser deletes every note about the member and nothing else', async () => {
    const fake = makeFakes();
    const { member, other } = seedMember(fake);
    fake.seedNote({ user_id: member._id, text: 'late note' });
    fake.seedNote({ user_id: other._id, text: 'someone else' });

    await expect(
      fake.inbox.deleteNotesForUser(String(member._id)),
    ).resolves.toBe(1);
    await expect(fake.inbox.deleteNotesForUser('not-an-id')).resolves.toBe(0);

    expect(fake.notes.map((row) => row.text)).toEqual(['someone else']);
    expect(fake.threads).toHaveLength(3);
    expect(fake.messages).toHaveLength(6);
  });

  // Founder decision 4A: a note written through a closed (merged) account is
  // stored on the kept account, so erasing the kept account erases it; the
  // closed account's own older notes go with its own purge, which the kept
  // account's deletion schedules (#4336).
  it('erasing the kept account erases a note written through its closed account; the closed account erases its own', async () => {
    const fake = makeFakes();
    const kept = fake.seedUser({ market: 'TH' });
    const closed = fake.seedUser({
      market: 'TH',
      merged_into_user_id: kept._id,
    });
    kept.merged_account_ids = [closed._id];
    const notes = new SupportInboxNotesService(
      new MongoSupportInboxNotesAdapter(
        fake.models.noteModel as never,
        fakeModel([], {}) as never,
      ),
      new MongoSupportInboxMemberAdapter(fake.models.userModel as never),
    );
    await notes.addMemberNote(
      String(closed._id),
      'Via closed',
      ADMIN_ACTOR,
      HQ_ACCESS,
    );
    fake.seedNote({ user_id: closed._id, text: 'Closed, before the merge' });

    await fake.inbox.deleteForUser(String(kept._id));
    expect(fake.notes.map((row) => row.text)).toEqual([
      'Closed, before the merge',
    ]);
    await fake.inbox.deleteForUser(String(closed._id));
    expect(fake.notes).toHaveLength(0);
  });

  it('erasure fails, for the purge to retry, when the notes cannot be deleted', async () => {
    const fake = makeFakes();
    const { member } = seedMember(fake);
    fake.models.noteModel.deleteMany = async () => {
      throw new Error('notes down');
    };
    await expect(fake.inbox.deleteForUser(String(member._id))).rejects.toThrow(
      'notes down',
    );
  });

  it('erasure fails closed when the notes are not wired, never skipping them; the export needs no notes', async () => {
    const fake = makeFakes();
    const { member } = seedMember(fake);
    const unwired = new SupportInboxService(
      new MongoSupportInboxMemberAdapter(fake.models.userModel as never),
      new MongoSupportInboxMemberRecordsAdapter(
        fakeModel([], {}) as never,
        undefined as never,
        fakeModel([], {}) as never,
      ),
      {} as never,
      new MongoSupportInboxListAdapter(
        fake.models.threadModel as never,
        fake.models.userModel as never,
      ),
      new MongoSupportInboxThreadAdapter(
        fake.models.threadModel as never,
        fake.models.messageModel as never,
        fake.models.userModel as never,
      ),
      new MongoSupportInboxSendAdapter(
        fake.models.threadModel as never,
        fake.models.messageModel as never,
      ),
      new MongoSupportInboxStoreAdapter(
        fake.models.threadModel as never,
        fake.models.messageModel as never,
      ),
    );
    await expect(
      unwired.gatherForUser(String(member._id)),
    ).resolves.toMatchObject({ supportThreads: expect.any(Array) });
    await expect(unwired.deleteForUser(String(member._id))).rejects.toThrow();
    await expect(
      unwired.deleteNotesForUser(String(member._id)),
    ).rejects.toThrow();
    expect(fake.threads).toHaveLength(3);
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
    const { member } = seedMember(fake);
    fake.seedNote({ user_id: member._id, text: 'kept' });
    await fake.inbox.deleteForUser('not-an-id');
    await fake.inbox.deleteForUser(String(oid()));
    expect(fake.threads).toHaveLength(3);
    expect(fake.messages).toHaveLength(6);
    expect(fake.notes).toHaveLength(1);
  });
});

/**
 * #4273 (BE-08, page 12): what each chat carries for the v2 inbox (the newest
 * message, the last topic, unread, following, alerts off, block), the team
 * flags and the block behind them, and the list's search, all through the
 * real services on the fakes below.
 */
describe('SupportInboxService chat state for the v2 inbox (#4273)', () => {
  const T = (minute: number) => new Date(Date.UTC(2026, 9, 30, 3, minute));
  const ADMIN = { id: 'admin-1', label: 'agent' };
  const SEND = {
    client_message_id: '5d2c1b0a-9f8e-4d7c-8b6a-5f4e3d2c1b0a',
    kind: 'text',
    body: 'are you there?',
  };

  function inAppChat(fake: ReturnType<typeof makeFakes>, over: Row = {}) {
    const member = fake.seedUser({ market: 'TH', username: 'ploy.s' });
    const thread = fake.seedThread({
      channel: 'in_app',
      channel_user_id: String(member._id),
      gogocash_user_id: member._id,
      status: 'open',
      last_inbound_at: T(2),
      last_message_at: T(3),
      ...over,
    });
    return { member, thread };
  }

  async function listed(
    fake: ReturnType<typeof makeFakes>,
    query: SupportThreadListQuery = {},
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    return (await fake.inbox.listThreadsPaged({ limit: 50, ...query }, access))
      .items;
  }

  /**
   * A member message stored at `receivedAt` (our clock), with the thread's
   * `last_inbound_at` stamped as production stamps it: the provider's event
   * time, or the time the in-app send started (`stamped`).
   */
  function memberWrites(
    fake: ReturnType<typeof makeFakes>,
    thread: Row,
    receivedAt: Date,
    stamped: Date = receivedAt,
  ) {
    fake.seedMessage({
      thread_id: thread._id,
      channel: thread.channel,
      direction: 'inbound',
      kind: 'text',
      body: 'hello?',
      createdAt: receivedAt,
    });
    thread.last_inbound_at = stamped;
  }

  it('each chat carries its newest delivered message and the last topic the member picked, on the list and the view', async () => {
    const fake = makeFakes();
    const { thread } = inAppChat(fake);
    const line = fake.seedThread({
      channel: 'line_oa',
      channel_user_id: 'U-line-1',
      last_inbound_at: T(5),
      last_message_at: T(5),
    });
    const quiet = fake.seedThread({
      channel: 'messenger',
      channel_user_id: 'PSID-1',
      last_inbound_at: T(0),
      last_message_at: null,
    });
    fake.seedMessage({
      thread_id: thread._id,
      channel: 'in_app',
      direction: 'inbound',
      kind: 'topic',
      topic: 'withdrawal',
      body: 'Topic: Withdrawal',
      createdAt: T(0),
    });
    fake.seedMessage({
      thread_id: thread._id,
      channel: 'in_app',
      direction: 'inbound',
      kind: 'topic',
      topic: 'missing_cashback',
      body: 'Topic: Missing cashback',
      createdAt: T(1),
    });
    fake.seedMessage({
      thread_id: thread._id,
      channel: 'in_app',
      direction: 'inbound',
      kind: 'text',
      body: 'Where is my cashback?',
      createdAt: T(2),
    });
    fake.seedMessage({
      thread_id: thread._id,
      channel: 'in_app',
      direction: 'outbound',
      kind: 'text',
      body: 'Checking now',
      delivery_state: 'sent',
      createdAt: T(3),
    });
    // Undelivered staff claims are not the chat's last message.
    for (const [minute, state] of [
      [4, 'pending'],
      [5, 'failed'],
    ] as const) {
      fake.seedMessage({
        thread_id: thread._id,
        channel: 'in_app',
        direction: 'outbound',
        kind: 'text',
        body: `not delivered (${state})`,
        delivery_state: state,
        createdAt: T(minute),
      });
    }
    fake.seedMessage({
      thread_id: line._id,
      channel: 'line_oa',
      direction: 'inbound',
      body: '',
      attachment_ids: ['att-1'],
      createdAt: T(5),
    });

    const rows = await listed(fake);
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get(String(thread._id))).toMatchObject({
      lastMessage: {
        direction: 'outbound',
        kind: 'text',
        preview: 'Checking now',
        hasPhotos: false,
        at: T(3),
      },
      topic: 'missing_cashback',
    });
    expect(byId.get(String(line._id))).toMatchObject({
      lastMessage: {
        direction: 'inbound',
        kind: 'text',
        preview: '',
        hasPhotos: true,
        at: T(5),
      },
      topic: null,
    });
    expect(byId.get(String(quiet._id))).toMatchObject({
      lastMessage: null,
      topic: null,
    });

    const view = await fake.inbox.getThreadPaged(String(thread._id));
    expect(view.thread).toMatchObject({
      lastMessage: { preview: 'Checking now', at: T(3) },
      topic: 'missing_cashback',
    });
    const legacy = await fake.inbox.getThread(String(thread._id));
    expect(legacy.thread.topic).toBe('missing_cashback');
  });

  it('cuts the preview to 120 characters and never splits a character in two', async () => {
    const fake = makeFakes();
    const { thread } = inAppChat(fake);
    const long = `${'a'.repeat(119)}😀 and more words`;
    fake.seedMessage({
      thread_id: thread._id,
      channel: 'in_app',
      direction: 'inbound',
      kind: 'text',
      body: long,
      createdAt: T(2),
    });
    const [row] = await listed(fake);
    expect(row.lastMessage?.preview).toBe('a'.repeat(119));
    fake.messages[0].body = 'b'.repeat(500);
    const [again] = await listed(fake);
    expect(again.lastMessage?.preview).toBe('b'.repeat(120));
  });

  it('starts every flag off: unread until an admin opens the chat, not following, alerts on, not blocked', async () => {
    const fake = makeFakes();
    inAppChat(fake);
    const [row] = await listed(fake);
    expect(row).toMatchObject({
      unread: true,
      following: false,
      alertsMuted: false,
      block: null,
    });
  });

  it('unread: a member message no admin has opened, or Mark as unread until the chat is opened again', async () => {
    const fake = makeFakes();
    const { thread } = inAppChat(fake);
    const id = String(thread._id);

    await fake.inbox.markThreadRead(id, { now: T(10) });
    expect((await listed(fake))[0].unread).toBe(false);

    // The member writes again after the admin read the chat.
    memberWrites(fake, thread, T(11));
    expect((await listed(fake))[0].unread).toBe(true);

    await fake.inbox.markThreadRead(id, { now: T(12) });
    expect((await listed(fake))[0].unread).toBe(false);

    await expect(fake.inbox.markThreadUnread(id)).resolves.toEqual({
      changed: true,
      gogocashUserId: String(thread.gogocash_user_id),
    });
    expect((await listed(fake))[0].unread).toBe(true);
    expect((await fake.inbox.getThreadPaged(id)).thread.unread).toBe(true);
    await expect(fake.inbox.markThreadUnread(id)).resolves.toMatchObject({
      changed: false,
    });

    // Opening the chat (today's read) clears it.
    await fake.inbox.markThreadRead(id, { now: T(13) });
    expect((await listed(fake))[0].unread).toBe(false);
  });

  it("unread goes by when the member's message reached us, not the provider's event time or the send's start", async () => {
    const fake = makeFakes();
    const line = fake.seedThread({
      channel: 'line_oa',
      channel_user_id: 'U-redelivered',
      last_inbound_at: T(0),
      last_message_at: T(0),
    });
    const { thread: inApp } = inAppChat(fake, { last_inbound_at: T(0) });
    const skewed = fake.seedThread({
      channel: 'messenger',
      channel_user_id: 'PSID-skewed',
      last_inbound_at: T(0),
      last_message_at: T(0),
    });
    for (const thread of [line, inApp, skewed]) {
      await fake.inbox.markThreadRead(String(thread._id), { now: T(5) });
    }

    // LINE redelivers, after our webhook failed, a message with its original
    // event time T(1); it reaches us at T(6), after the admin read the chat.
    memberWrites(fake, line, T(6), T(1));
    // An in-app send stamps the time it started (T(4)); the message is
    // stored at T(6), after a read that landed while the send was in flight.
    memberWrites(fake, inApp, T(6), T(4));
    // A provider clock ahead of ours: the event says T(9), it reached us at
    // T(4), before the read.
    memberWrites(fake, skewed, T(4), T(9));
    // A staff reply after the read is not the member's.
    fake.seedMessage({
      thread_id: skewed._id,
      channel: 'messenger',
      direction: 'outbound',
      body: 'On it',
      delivery_state: 'sent',
      createdAt: T(7),
    });

    const unread = new Map(
      (await listed(fake)).map((row) => [row.id, row.unread]),
    );
    expect(unread.get(String(line._id))).toBe(true);
    expect(unread.get(String(inApp._id))).toBe(true);
    expect(unread.get(String(skewed._id))).toBe(false);
    expect(
      (await fake.inbox.getThreadPaged(String(line._id))).thread.unread,
    ).toBe(true);
  });

  it("a member message in the same millisecond as the read is read, as the member's Seen mark shows it; one millisecond later is unread", async () => {
    const fake = makeFakes();
    const { thread } = inAppChat(fake);
    const id = String(thread._id);
    memberWrites(fake, thread, T(5));
    await fake.inbox.markThreadRead(id, { now: T(5) });
    expect((await listed(fake))[0].unread).toBe(false);

    memberWrites(fake, thread, new Date(T(5).getTime() + 1));
    expect((await listed(fake))[0].unread).toBe(true);
  });

  it('following and alerts off are shared by the team and report whether anything changed', async () => {
    const fake = makeFakes();
    const { thread } = inAppChat(fake);
    const id = String(thread._id);
    const member = String(thread.gogocash_user_id);

    // Absent reads as off: turning off what was never on changes nothing.
    await expect(fake.inbox.setThreadFollowing(id, false)).resolves.toEqual({
      changed: false,
      gogocashUserId: member,
    });
    await expect(
      fake.inbox.setThreadAlertsMuted(id, false),
    ).resolves.toMatchObject({ changed: false });
    await expect(fake.inbox.setThreadFollowing(id, true)).resolves.toEqual({
      changed: true,
      gogocashUserId: member,
    });
    await expect(fake.inbox.setThreadFollowing(id, true)).resolves.toEqual({
      changed: false,
      gogocashUserId: member,
    });
    await expect(fake.inbox.setThreadAlertsMuted(id, true)).resolves.toEqual({
      changed: true,
      gogocashUserId: member,
    });
    expect((await listed(fake))[0]).toMatchObject({
      following: true,
      alertsMuted: true,
    });
    // Alerts off never stops the member: the chat stays in Waiting.
    expect((await listed(fake, { unanswered: true })).map((r) => r.id)).toEqual(
      [id],
    );

    await expect(fake.inbox.setThreadFollowing(id, false)).resolves.toEqual({
      changed: true,
      gogocashUserId: member,
    });
    await expect(fake.inbox.setThreadAlertsMuted(id, false)).resolves.toEqual({
      changed: true,
      gogocashUserId: member,
    });
    await expect(
      fake.inbox.setThreadAlertsMuted(id, false),
    ).resolves.toMatchObject({ changed: false });
    expect((await listed(fake))[0]).toMatchObject({
      following: false,
      alertsMuted: false,
    });
  });

  it("blocks an in-app chat with a reason: the member's sends are refused (403 SUPPORT_CHAT_PAUSED) until it is lifted", async () => {
    const fake = makeFakes();
    const { member, thread } = inAppChat(fake);
    const id = String(thread._id);

    const blocked = await fake.inbox.blockThread(
      id,
      'Abusive language',
      ADMIN,
      {
        now: T(20),
      },
    );
    expect(blocked).toEqual({
      block: { reason: 'Abusive language', at: T(20), byLabel: 'agent' },
      gogocashUserId: String(member._id),
    });
    expect((await listed(fake))[0].block).toEqual({
      reason: 'Abusive language',
      at: T(20),
      byLabel: 'agent',
    });
    expect((await fake.inbox.getThreadPaged(id)).thread.block).toEqual({
      reason: 'Abusive language',
      at: T(20),
      byLabel: 'agent',
    });

    const refused = await fake.chat
      .send(String(member._id), SEND as never)
      .catch((error: unknown) => error);
    expect(refused).toMatchObject({
      status: 403,
      response: { code: 'SUPPORT_CHAT_PAUSED' },
    });
    // No end date and never the reason: the member learns only that it is paused.
    expect(
      JSON.stringify((refused as { response: unknown }).response),
    ).not.toMatch(/until|Abusive/);
    expect(
      fake.messages.filter((row) => row.direction === 'inbound'),
    ).toHaveLength(0);

    await expect(fake.inbox.unblockThread(id)).resolves.toEqual({
      changed: true,
      gogocashUserId: String(member._id),
    });
    await expect(fake.inbox.unblockThread(id)).resolves.toMatchObject({
      changed: false,
    });
    expect((await listed(fake))[0].block).toBeNull();
    const sent = await fake.chat.send(String(member._id), SEND as never);
    expect(sent.created).toBe(true);
  });

  it('a second block replaces the reason, the time and the admin', async () => {
    const fake = makeFakes();
    const { thread } = inAppChat(fake);
    const id = String(thread._id);
    await fake.inbox.blockThread(id, 'Spam', ADMIN, { now: T(20) });
    await fake.inbox.blockThread(
      id,
      'Threats',
      { id: 'admin-2', label: 'lead' },
      { now: T(21) },
    );
    expect((await listed(fake))[0].block).toEqual({
      reason: 'Threats',
      at: T(21),
      byLabel: 'lead',
    });
  });

  it('refuses to block or unblock a LINE or Messenger chat (409 THREAD_BLOCK_FORBIDDEN): their messages always reach the inbox', async () => {
    const fake = makeFakes();
    for (const channel of ['line_oa', 'messenger']) {
      const thread = fake.seedThread({ channel });
      for (const attempt of [
        () => fake.inbox.blockThread(String(thread._id), 'Spam', ADMIN),
        () => fake.inbox.unblockThread(String(thread._id)),
      ]) {
        const error = await attempt().catch((caught: unknown) => caught);
        expect(error).toMatchObject({
          status: 409,
          response: {
            statusCode: 409,
            code: 'THREAD_BLOCK_FORBIDDEN',
            message: ADMIN_V2_INBOX_BLOCK_FORBIDDEN_MESSAGE,
          },
        });
      }
      expect(thread.support_block).toBeUndefined();
    }
  });

  it('every new write answers an unknown chat with 404 Support thread not found.', async () => {
    const fake = makeFakes();
    const missing = String(oid());
    for (const attempt of [
      () => fake.inbox.markThreadUnread(missing),
      () => fake.inbox.setThreadFollowing(missing, true),
      () => fake.inbox.setThreadAlertsMuted(missing, true),
      () => fake.inbox.blockThread(missing, 'Spam', ADMIN),
      () => fake.inbox.unblockThread(missing),
      () => fake.inbox.markThreadUnread('not-an-id'),
    ]) {
      const error = await attempt().catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(NotFoundException);
      expect((error as NotFoundException).message).toBe(
        ADMIN_V2_INBOX_THREAD_NOT_FOUND_MESSAGE,
      );
    }
  });

  it('a chat erased between the read and the write answers 404, never 200 for a write that stored nothing', async () => {
    type Inbox = ReturnType<typeof makeFakes>['inbox'];
    const writes: Array<[string, (inbox: Inbox, id: string) => unknown]> = [
      ['block', (inbox, id) => inbox.blockThread(id, 'Spam', ADMIN)],
      ['unblock', (inbox, id) => inbox.unblockThread(id)],
      ['unread', (inbox, id) => inbox.markThreadUnread(id)],
      ['follow', (inbox, id) => inbox.setThreadFollowing(id, true)],
      ['unfollow', (inbox, id) => inbox.setThreadFollowing(id, false)],
      ['alerts off', (inbox, id) => inbox.setThreadAlertsMuted(id, true)],
      ['alerts on', (inbox, id) => inbox.setThreadAlertsMuted(id, false)],
    ];
    for (const [label, write] of writes) {
      const fake = makeFakes();
      // Another chat stays, so the write's own chat is the one checked
      // (#5295 review round 2, L3: with every chat gone, a check that counts
      // any chat at all passed too).
      const other = inAppChat(fake, { support_block: null }).thread;
      const { thread } = inAppChat(fake, { support_block: null });
      if (label === 'unblock') {
        thread.support_block = {
          reason: 'Spam',
          at: T(1),
          by_admin_id: 'admin-1',
          by_label: 'agent',
        };
      }
      const model = fake.models.threadModel;
      const updateOne = model.updateOne;
      // Account erasure deletes the chat after the service read it.
      jest
        .spyOn(model, 'updateOne')
        .mockImplementationOnce(async (filter: Row, update: Row) => {
          fake.threads.splice(fake.threads.indexOf(thread), 1);
          return updateOne(filter, update);
        });
      const error = await Promise.resolve()
        .then(() => write(fake.inbox, String(thread._id)))
        .catch((caught: unknown) => caught);
      expect([label, error]).toEqual([label, expect.any(NotFoundException)]);
      expect((error as NotFoundException).message).toBe(
        ADMIN_V2_INBOX_THREAD_NOT_FOUND_MESSAGE,
      );
      expect(fake.threads).toEqual([other]);
    }
  });

  it("joins the block to the member's data export (the reason and when), never the admin", async () => {
    const fake = makeFakes();
    const { member, thread } = inAppChat(fake);
    await fake.inbox.blockThread(
      String(thread._id),
      'Abusive language',
      ADMIN,
      {
        now: T(20),
      },
    );
    const bundle = await fake.inbox.gatherForUser(String(member._id));
    expect(bundle.supportThreads).toEqual([
      expect.objectContaining({
        block: { reason: 'Abusive language', at: T(20) },
      }),
    ]);
    expect(JSON.stringify(bundle)).not.toMatch(/admin-1|agent|by_?label/);
  });

  describe('search', () => {
    function seedSearchWorld() {
      const fake = makeFakes();
      const ploy = fake.seedUser({ market: 'TH', username: 'Ploy.S' });
      const minh = fake.seedUser({ market: 'VN', username: 'minh' });
      const somchai = fake.seedUser({ market: 'TH', username: 'somchai' });
      const ployChat = fake.seedThread({
        channel: 'in_app',
        channel_user_id: String(ploy._id),
        gogocash_user_id: ploy._id,
        last_message_at: T(9),
      });
      const minhChat = fake.seedThread({
        channel: 'in_app',
        channel_user_id: String(minh._id),
        gogocash_user_id: minh._id,
        last_message_at: T(8),
      });
      const lineLinked = fake.seedThread({
        channel: 'line_oa',
        channel_user_id: 'U-line-abc',
        gogocash_user_id: somchai._id,
        last_message_at: T(7),
      });
      const messengerUnlinked = fake.seedThread({
        channel: 'messenger',
        channel_user_id: 'PSID-77x',
        gogocash_user_id: null,
        last_message_at: null,
        last_inbound_at: T(6),
      });
      fake.seedMessage({
        thread_id: ployChat._id,
        channel: 'in_app',
        direction: 'inbound',
        body: 'old words: refund please',
        createdAt: T(1),
      });
      fake.seedMessage({
        thread_id: ployChat._id,
        channel: 'in_app',
        direction: 'inbound',
        body: 'Where is my CASHBACK (order #12)?',
        createdAt: T(2),
      });
      fake.seedMessage({
        thread_id: minhChat._id,
        channel: 'in_app',
        direction: 'inbound',
        body: 'cashback from Shopee',
        createdAt: T(3),
      });
      fake.seedMessage({
        thread_id: messengerUnlinked._id,
        channel: 'messenger',
        direction: 'outbound',
        body: 'a staff draft about cashback',
        delivery_state: 'failed',
        createdAt: T(4),
      });
      return {
        fake,
        ploy,
        minh,
        somchai,
        ployChat,
        minhChat,
        lineLinked,
        messengerUnlinked,
      };
    }
    const ids = (rows: Array<{ id: string }>) => rows.map((row) => row.id);

    it('matches the name, the User ID, the LINE or Messenger ID and the last message, without case', async () => {
      const w = seedSearchWorld();
      expect(ids(await listed(w.fake, { search: 'ploy' }))).toEqual([
        String(w.ployChat._id),
      ]);
      // Part of the User ID, in upper case. Ids made in one process share
      // their middle bytes, so the counter at the end tells them apart.
      const partOfId = String(w.somchai._id).slice(-8).toUpperCase();
      expect(ids(await listed(w.fake, { search: partOfId }))).toEqual([
        String(w.lineLinked._id),
      ]);
      expect(ids(await listed(w.fake, { search: 'u-LINE-a' }))).toEqual([
        String(w.lineLinked._id),
      ]);
      expect(ids(await listed(w.fake, { search: 'psid-77' }))).toEqual([
        String(w.messengerUnlinked._id),
      ]);
      // The last delivered message only: not older words, not a failed draft.
      expect(ids(await listed(w.fake, { search: 'cashback' }))).toEqual([
        String(w.ployChat._id),
        String(w.minhChat._id),
      ]);
      expect(await listed(w.fake, { search: 'refund' })).toEqual([]);
    });

    it('treats regular-expression characters as plain text', async () => {
      const w = seedSearchWorld();
      expect(ids(await listed(w.fake, { search: '(order #12)?' }))).toEqual([
        String(w.ployChat._id),
      ]);
      expect(await listed(w.fake, { search: '.*' })).toEqual([]);
    });

    it('applies before paging and keeps the filters', async () => {
      const w = seedSearchWorld();
      const first = await w.fake.inbox.listThreadsPaged({
        search: 'cashback',
        limit: 1,
      });
      expect(ids(first.items)).toEqual([String(w.ployChat._id)]);
      expect(first.next_cursor).not.toBeNull();
      const second = await w.fake.inbox.listThreadsPaged({
        search: 'cashback',
        limit: 1,
        cursor: first.next_cursor ?? undefined,
      });
      expect(ids(second.items)).toEqual([String(w.minhChat._id)]);
      expect(second.next_cursor).toBeNull();
      expect(
        await listed(w.fake, { search: 'cashback', channel: 'line_oa' }),
      ).toEqual([]);
    });

    it("a TH admin's search returns no row outside Thailand and no unlinked chat", async () => {
      const w = seedSearchWorld();
      expect(
        ids(await listed(w.fake, { search: 'cashback' }, TH_ONLY)),
      ).toEqual([String(w.ployChat._id)]);
      expect(await listed(w.fake, { search: 'minh' }, TH_ONLY)).toEqual([]);
      expect(await listed(w.fake, { search: 'psid' }, TH_ONLY)).toEqual([]);
      expect(await listed(w.fake, { search: 'minh' }, VN_ONLY)).toHaveLength(1);
      expect(
        await listed(w.fake, { search: 'cashback' }, EMPTY_ASSIGNMENT),
      ).toEqual([]);
    });

    it('caps a search at 5 s; the list without one is read as before', async () => {
      const w = seedSearchWorld();
      const aggregate = jest.spyOn(w.fake.models.threadModel, 'aggregate');
      await listed(w.fake, { search: 'cashback' });
      expect(aggregate.mock.calls[0]?.[1]).toEqual({ maxTimeMS: 5_000 });
      aggregate.mockClear();
      await listed(w.fake);
      expect(aggregate.mock.calls[0]?.[1]).toBeUndefined();
    });

    it('a search past its cap answers 503 with the contract words, never the search; other errors pass unchanged', async () => {
      const w = seedSearchWorld();
      const timeout = Object.assign(
        new Error('operation exceeded time limit'),
        {
          code: 50,
          codeName: 'MaxTimeMSExpired',
        },
      );
      const aggregate = jest.spyOn(w.fake.models.threadModel, 'aggregate');
      aggregate.mockRejectedValueOnce(timeout);
      const error = await listed(w.fake, { search: 'secret-needle' }).catch(
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect((error as ServiceUnavailableException).getResponse()).toEqual({
        statusCode: 503,
        error: 'Service Unavailable',
        message: ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE,
      });
      expect(JSON.stringify(error)).not.toContain('secret-needle');

      const other = new Error('connection reset');
      aggregate.mockRejectedValueOnce(other);
      await expect(listed(w.fake, { search: 'x' })).rejects.toBe(other);
      // Without a search there is no cap, so a timeout is not this one.
      aggregate.mockRejectedValueOnce(timeout);
      await expect(listed(w.fake)).rejects.toBe(timeout);
    });

    it('the side-menu counts apply the search to every count, All included, so each equals the rows its item opens', async () => {
      const w = seedSearchWorld();
      const rows = async (frame: SupportThreadListQuery) =>
        (await listed(w.fake, { ...frame, search: 'cashback' })).length;
      const { counts } = (
        await w.fake.inbox.summarizeThreadSearch(
          { search: 'cashback' },
          HQ_ACCESS,
        )
      ).response.summary;
      expect(counts).toEqual({
        all: await rows({}),
        waiting: await rows({ unanswered: true }),
        in_app: await rows({ channel: 'in_app' }),
        line_oa: await rows({ channel: 'line_oa' }),
        messenger: await rows({ channel: 'messenger' }),
      });
      expect(counts).toEqual({
        all: 2,
        waiting: 2,
        in_app: 2,
        line_oa: 0,
        messenger: 0,
      });
      // Inside the admin's markets, like the list.
      expect(
        (
          await w.fake.inbox.summarizeThreadSearch(
            { search: 'cashback' },
            TH_ONLY,
          )
        ).response.summary.counts,
      ).toMatchObject({ all: 1, in_app: 1 });
    });

    it('counts past the cap answer 503 with the contract words', async () => {
      const w = seedSearchWorld();
      jest
        .spyOn(w.fake.models.threadModel, 'aggregate')
        .mockRejectedValue(
          Object.assign(new Error('time limit'), { code: 50 }),
        );
      const error = await w.fake.inbox
        .summarizeThreadSearch({ search: 'ploy' }, HQ_ACCESS)
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect((error as ServiceUnavailableException).message).toBe(
        ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE,
      );
    });

    /*
     * #4273 slice 3 (#5295 review round 2, L1 and L2): a searched count reads
     * every chat in scope with two joins each and never stops early, so the
     * five counts are one capped pass, and that pass also names the members
     * it matched for the read row the controller writes.
     */
    describe('searched side-menu counts (#4273 slice 3)', () => {
      it('reads every chat once: one capped aggregate answers all five counts and names the members it matched', async () => {
        const w = seedSearchWorld();
        const aggregate = jest.spyOn(w.fake.models.threadModel, 'aggregate');
        const read = await w.fake.inbox.summarizeThreadSearch(
          { search: 'cashback' },
          HQ_ACCESS,
          T(30),
        );
        expect(aggregate).toHaveBeenCalledTimes(1);
        expect(aggregate.mock.calls[0]?.[1]).toEqual({ maxTimeMS: 5_000 });
        expect(read.response).toEqual({
          summary: {
            counts: { all: 2, waiting: 2, in_app: 2, line_oa: 0, messenger: 0 },
            totals: {},
            items: {},
            asOf: T(30).toISOString(),
          },
          in_app_enabled: false,
        });
        // Newest account first, as the ids sort.
        expect(read.matchedMemberIds).toEqual(
          [String(w.ploy._id), String(w.minh._id)].sort().reverse(),
        );
      });

      it.each<[string, string | undefined, boolean]>([
        ['off', '0', false],
        ['on', '1', true],
      ])(
        'a searched summary reports the in-app switch %s on the same response',
        async (_label, value, enabled) => {
          const env = 'SUPPORT_CHAT_ENABLED';
          const prior = process.env[env];
          if (value === undefined) delete process.env[env];
          else process.env[env] = value;
          try {
            const world = seedSearchWorld();
            const searched = await world.fake.inbox.summarizeThreadSearch(
              { search: 'cashback' },
              HQ_ACCESS,
              T(30),
            );
            expect(searched.response.in_app_enabled).toBe(enabled);
            expect(searched.response.summary.counts.all).toBe(2);
          } finally {
            if (prior === undefined) delete process.env[env];
            else process.env[env] = prior;
          }
        },
      );

      it('answers the same counts as the list rows each item opens', async () => {
        const w = seedSearchWorld();
        const rows = async (frame: SupportThreadListQuery) =>
          (await listed(w.fake, { ...frame, search: 'cashback' })).length;
        const read = await w.fake.inbox.summarizeThreadSearch(
          { search: 'cashback', status: 'open' },
          HQ_ACCESS,
          T(30),
        );
        expect(read.response.summary.counts).toEqual({
          all: await rows({}),
          waiting: await rows({ status: 'open', unanswered: true }),
          in_app: await rows({ status: 'open', channel: 'in_app' }),
          line_oa: await rows({ status: 'open', channel: 'line_oa' }),
          messenger: await rows({ status: 'open', channel: 'messenger' }),
        });
      });

      // Review round 1, L3: a searched count has one way in, the one that
      // names the members for the read row, so no other caller (an MCP twin,
      // an export) can get an existence check that is not logged.
      it('summarizeThreads refuses a search and reads nothing: searched counts go through summarizeThreadSearch', async () => {
        const w = seedSearchWorld();
        const aggregate = jest.spyOn(w.fake.models.threadModel, 'aggregate');
        for (const search of ['cashback', '']) {
          await expect(
            w.fake.inbox.summarizeThreads(
              { search, status: 'open' } as never,
              HQ_ACCESS,
              T(30),
            ),
          ).rejects.toThrow('summarizeThreadSearch');
        }
        expect(aggregate).not.toHaveBeenCalled();
        // Without one it counts as before.
        await expect(
          w.fake.inbox.summarizeThreads({ status: 'open' }, HQ_ACCESS, T(30)),
        ).resolves.toMatchObject({ summary: { counts: { all: 4 } } });
      });

      // Review round 1, L2 (mutant R1): the members named are those of every
      // chat the search matched, not only the open view's, so a count that
      // confirms a chat in another menu item still names its member.
      it("names the members of every chat the search matched, not only the open view's: a LINE ID searched in the In-app view names the LINE chat's member", async () => {
        const w = seedSearchWorld();
        const read = await w.fake.inbox.summarizeThreadSearch(
          { search: 'u-LINE-abc', channel: 'in_app' },
          TH_ONLY,
          T(30),
        );
        expect(read.response.summary.counts).toEqual({
          all: 1,
          waiting: 0,
          in_app: 0,
          line_oa: 1,
          messenger: 0,
        });
        expect(read.matchedMemberIds).toEqual([String(w.somchai._id)]);
      });

      it("counts and names only members inside the admin's markets, and no member for an unlinked chat", async () => {
        const w = seedSearchWorld();
        const th = await w.fake.inbox.summarizeThreadSearch(
          { search: 'cashback' },
          TH_ONLY,
          T(30),
        );
        expect(th.response.summary.counts).toMatchObject({
          all: 1,
          in_app: 1,
        });
        expect(th.matchedMemberIds).toEqual([String(w.ploy._id)]);
        const vn = await w.fake.inbox.summarizeThreadSearch(
          { search: 'ploy' },
          VN_ONLY,
          T(30),
        );
        expect(vn.response.summary.counts.all).toBe(0);
        expect(vn.matchedMemberIds).toEqual([]);
        // An unlinked Messenger chat: counted for head office, named for nobody.
        const unlinked = await w.fake.inbox.summarizeThreadSearch(
          { search: 'psid-77' },
          HQ_ACCESS,
          T(30),
        );
        expect(unlinked.response.summary.counts).toMatchObject({
          all: 1,
          messenger: 1,
        });
        expect(unlinked.matchedMemberIds).toEqual([]);
      });

      it("names at most the list's largest page of members, newest account first", async () => {
        const fake = makeFakes();
        const members = Array.from({ length: 52 }, () =>
          fake.seedUser({ market: 'TH' }),
        );
        for (const member of members) {
          const chat = fake.seedThread({
            channel: 'in_app',
            channel_user_id: String(member._id),
            gogocash_user_id: member._id,
          });
          // A second chat for the same member is still one member.
          fake.seedThread({
            channel: 'line_oa',
            gogocash_user_id: member._id,
          });
          fake.seedMessage({
            thread_id: chat._id,
            channel: 'in_app',
            direction: 'inbound',
            body: 'refund please',
            createdAt: T(1),
          });
        }
        const read = await fake.inbox.summarizeThreadSearch(
          { search: 'refund' },
          HQ_ACCESS,
          T(30),
        );
        expect(read.response.summary.counts.all).toBe(52);
        expect(read.matchedMemberIds).toEqual(
          members
            .map((member) => String(member._id))
            .sort()
            .reverse()
            .slice(0, SUPPORT_CHAT_PAGE_MAX),
        );
      });

      it('an empty country assignment counts nothing, names nobody and reads nothing', async () => {
        const w = seedSearchWorld();
        const aggregate = jest.spyOn(w.fake.models.threadModel, 'aggregate');
        const read = await w.fake.inbox.summarizeThreadSearch(
          { search: 'cashback' },
          EMPTY_ASSIGNMENT,
          T(30),
        );
        expect(read.response.summary.counts).toEqual({
          all: 0,
          waiting: 0,
          in_app: 0,
          line_oa: 0,
          messenger: 0,
        });
        expect(read.matchedMemberIds).toEqual([]);
        expect(aggregate).not.toHaveBeenCalled();
      });

      it('past the cap it answers 503 with the contract words, never the search', async () => {
        const w = seedSearchWorld();
        jest
          .spyOn(w.fake.models.threadModel, 'aggregate')
          .mockRejectedValueOnce(
            Object.assign(new Error('time limit'), { code: 50 }),
          );
        const error = await w.fake.inbox
          .summarizeThreadSearch({ search: 'secret-needle' }, HQ_ACCESS, T(30))
          .catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(ServiceUnavailableException);
        expect((error as ServiceUnavailableException).message).toBe(
          ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE,
        );
        expect(JSON.stringify(error)).not.toContain('secret-needle');
      });
    });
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
          typeof value === 'string' &&
          new RegExp(arg as string, (condition.$options as string) ?? '').test(
            value,
          )
        );
      case '$options':
        return true;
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
    // As MongoDB, a dotted path through an array matches any element.
    const candidates = pathCandidates(row, key);
    return candidates.length === 0
      ? matchesCondition(undefined, condition)
      : candidates.some((value) => matchesCondition(value, condition));
  });
}

function pathCandidates(row: Row, path: string): unknown[] {
  const [head, ...rest] = path.split('.');
  const value = row[head];
  if (rest.length === 0) return [value];
  if (Array.isArray(value)) {
    return value.flatMap((item) =>
      item && typeof item === 'object'
        ? pathCandidates(item as Row, rest.join('.'))
        : [],
    );
  }
  return value && typeof value === 'object' && !(value instanceof Date)
    ? pathCandidates(value as Row, rest.join('.'))
    : [undefined];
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
  if (isOperatorObject(expr) && '$toString' in expr) {
    const value = evalExpr(row, expr.$toString);
    return value === null || value === undefined ? null : String(value);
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
    // Options (`maxTimeMS`) are recorded by the spies and have no effect here.
    aggregate: async (pipeline: Row[], _options?: Row) => runPipeline(pipeline),
  };

  // `$unionWith` re-reads the same collection through its own pipeline;
  // `$facet` runs each of its pipelines on the rows that reached it.
  function runPipeline(
    pipeline: Row[],
    input: Row[] = store.map((row) => ({ ...row })),
  ): Row[] {
    let rows = input;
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
              } else if (innerStage.$match) {
                joined = joined.filter((other) =>
                  matches(other, innerStage.$match as Row),
                );
              } else if (innerStage.$sort) {
                joined = sortRows(
                  joined,
                  innerStage.$sort as Record<string, 1 | -1>,
                );
              } else if (innerStage.$limit !== undefined) {
                joined = joined.slice(0, innerStage.$limit as number);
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
        case '$facet': {
          // As MongoDB: one document, one array per facet.
          const out: Row = {};
          for (const [name, inner] of Object.entries(arg)) {
            out[name] = runPipeline(
              inner as Row[],
              rows.map((row) => ({ ...row })),
            );
          }
          rows = [out];
          break;
        }
        case '$group': {
          // Only the distinct form the inbox uses: `{ _id: '$field' }`.
          const by = arg._id;
          if (
            Object.keys(arg).length !== 1 ||
            typeof by !== 'string' ||
            !by.startsWith('$')
          ) {
            throw new Error('fake: unsupported $group');
          }
          const groups = new Map<unknown, unknown>();
          for (const row of rows) {
            const value = getPath(row, by.slice(1));
            const key = comparable(value ?? null);
            if (!groups.has(key)) groups.set(key, value ?? null);
          }
          rows = [...groups.values()].map((value) => ({ _id: value }));
          break;
        }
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
  const collections: Record<string, Row[]> = {
    users,
    support_messages: messages,
  };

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
  // #4273 slice 2: notes for admins, which the export and erasure include.
  const notes: Row[] = [];
  const noteModel = fakeModel(notes, collections);
  const replyModel = fakeModel([], collections);

  const inbox = new SupportInboxService(
    new MongoSupportInboxMemberAdapter(userModel as never),
    new MongoSupportInboxMemberRecordsAdapter(
      missingOrderModel as never,
      undefined as never,
      conversionModel as never,
    ),
    new MongoSupportLineAutoAckAdapter(
      threadModel as never,
      messageModel as never,
      userModel as never,
    ),
    new MongoSupportInboxListAdapter(threadModel as never, userModel as never),
    new MongoSupportInboxThreadAdapter(
      threadModel as never,
      messageModel as never,
      userModel as never,
    ),
    new MongoSupportInboxSendAdapter(
      threadModel as never,
      messageModel as never,
    ),
    new MongoSupportInboxStoreAdapter(
      threadModel as never,
      messageModel as never,
    ),
    undefined,
    new SupportInboxNotesService(
      new MongoSupportInboxNotesAdapter(
        noteModel as never,
        replyModel as never,
      ),
      new MongoSupportInboxMemberAdapter(userModel as never),
    ),
  );
  const chat = new SupportChatService(
    new MongoSupportInboxMemberAdapter(userModel as never),
    inbox,
    new SupportChatContextService(
      new MongoSupportInboxMemberRecordsAdapter(
        missingOrderModel as never,
        withdrawModel as never,
        undefined as never,
      ),
    ),
    new MongoSupportChatAdapter(threadModel as never, messageModel as never),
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
  const seedNote = (over: Row) => {
    const row: Row = {
      _id: oid(),
      author_id: 'admin-1',
      author_label: 'agent',
      createdAt: new Date(),
      ...over,
    };
    notes.push(row);
    return row;
  };

  return {
    inbox,
    chat,
    threads,
    messages,
    users,
    notes,
    models: { threadModel, messageModel, userModel, noteModel },
    seedUser,
    seedThread,
    seedMessage,
    seedNote,
  };
}
