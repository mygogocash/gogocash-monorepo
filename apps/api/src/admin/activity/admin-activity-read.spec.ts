import { UnauthorizedException } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  ADMIN_AGENT_HEADER,
  ADMIN_V2_DASHBOARD_NUMBERS_READ_ACTION,
  ADMIN_V2_WITHDRAWAL_DETAIL_READ_ACTION,
  ADMIN_V2_INVITE_CODE_JOURNEYS_READ_ACTION,
  ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION,
  ADMIN_V2_MEMBER_MERGE_RESULT_READ_ACTION,
  ADMIN_V2_MEMBER_MESSAGES_READ_ACTION,
  ADMIN_V2_SIGN_INS_READ_ACTION,
} from '@gogocash/contracts';

import {
  ADMIN_READ_EVENT_RETENTION_DAYS,
  buildReadMetadata,
  classifyAdminSearch,
  isAdminReadAction,
  readExpireAt,
  recordAdminRead,
  sanitizeReadMetadata,
  subjectIdsFrom,
  type AppendReadInput,
} from './admin-activity-read';

describe('admin-activity-read', () => {
  it('classifyAdminSearch > given nothing > then kind is empty and length is zero', () => {
    expect(classifyAdminSearch(undefined)).toEqual({
      query_kind: 'empty',
      query_len: 0,
    });
    expect(classifyAdminSearch('   ')).toEqual({
      query_kind: 'empty',
      query_len: 0,
    });
  });

  it('classifyAdminSearch > given a 24-hex id > then kind is objectid, never the id itself', () => {
    const id = '0123456789abcdef01234567';
    expect(classifyAdminSearch(`  ${id}  `)).toEqual({
      query_kind: 'objectid',
      query_len: 24,
    });
    expect(JSON.stringify(classifyAdminSearch(id))).not.toContain(id);
  });

  it('classifyAdminSearch > given an email > then kind is email and the address is not stored', () => {
    const email = 'alice@example.com';
    expect(classifyAdminSearch(email)).toEqual({
      query_kind: 'email',
      query_len: email.length,
    });
    expect(JSON.stringify(classifyAdminSearch(email))).not.toContain(email);
  });

  it('classifyAdminSearch > given a Thai mobile > then kind is phone and the number is not stored', () => {
    const mobile = '0812345678';
    expect(classifyAdminSearch(mobile)).toEqual({
      query_kind: 'phone',
      query_len: mobile.length,
    });
    expect(JSON.stringify(classifyAdminSearch(mobile))).not.toContain(mobile);
  });

  it('sanitizeReadMetadata > drops PII keys an implementer might stuff into metadata', () => {
    expect(
      sanitizeReadMetadata({
        email: 'alice@example.com',
        mobile: '0812345678',
        id_card: '1234567890123',
        search: 'alice@example.com',
        result_count: 2,
        query_kind: 'email',
        query_len: 17,
        subject_ids: ['aaaaaaaaaaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbbbbbbbb'],
      }),
    ).toEqual({
      result_count: 2,
      query_kind: 'email',
      query_len: 17,
      subject_ids: ['aaaaaaaaaaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbbbbbbbb'],
    });
  });

  it('subjectIdsFrom > given a real BSON ObjectId > then returns the hex and does not recurse on _id', () => {
    const id = new Types.ObjectId();
    expect(id._id).toBe(id);
    expect(subjectIdsFrom({ data: [{ _id: id }] })).toEqual([id.toHexString()]);
  });

  it('subjectIdsFrom > given a populated user_id whose nested _id is a BSON ObjectId > then keeps the hex', () => {
    const id = new Types.ObjectId();
    expect(
      subjectIdsFrom(
        {
          data: [
            {
              user_id: {
                _id: id,
                email: 'alice@example.com',
                username: 'alice',
              },
            },
          ],
        },
        'user_id',
      ),
    ).toEqual([id.toHexString()]);
  });

  it('subjectIdsFrom > reads ObjectId-like _id values and caps uniqueness', () => {
    const id = {
      toString() {
        return '0123456789abcdef01234567';
      },
    };
    expect(
      subjectIdsFrom({
        data: [{ _id: id }, { _id: id }, { _id: 'aaaaaaaaaaaaaaaaaaaaaaaa' }],
      }),
    ).toEqual(['0123456789abcdef01234567', 'aaaaaaaaaaaaaaaaaaaaaaaa']);
  });

  it('subjectIdsFrom > given withdraw rows > then uses user_id as the subject', () => {
    expect(
      subjectIdsFrom(
        {
          data: [
            {
              _id: 'aaaaaaaaaaaaaaaaaaaaaaaa',
              user_id: 'bbbbbbbbbbbbbbbbbbbbbbbb',
            },
            {
              _id: 'cccccccccccccccccccccccc',
              user_id: 'dddddddddddddddddddddddd',
            },
          ],
        },
        'user_id',
      ),
    ).toEqual(['bbbbbbbbbbbbbbbbbbbbbbbb', 'dddddddddddddddddddddddd']);
  });

  it('subjectIdsFrom > given a populated user_id object > then keeps the nested _id, not [object Object] or the email', () => {
    const email = 'alice@example.com';
    const ids = subjectIdsFrom(
      {
        data: [
          {
            _id: 'wwwwwwwwwwwwwwwwwwwwwwww',
            user_id: {
              _id: '0123456789abcdef01234567',
              username: 'alice',
              email,
              address: 'secret street',
              toString() {
                return '[object Object]';
              },
            },
          },
        ],
      },
      'user_id',
    );
    expect(ids).toEqual(['0123456789abcdef01234567']);
    expect(ids.join()).not.toContain('[object Object]');
    expect(ids.join()).not.toContain(email);
  });

  it('subjectIdsFrom > given an email string > then drops it so metadata cannot hold PII', () => {
    expect(subjectIdsFrom({ data: [{ _id: 'alice@example.com' }] })).toEqual(
      [],
    );
  });

  it('buildReadMetadata > given a list envelope and an email search > then records counts, not the term', () => {
    const metadata = buildReadMetadata({
      search: 'alice@example.com',
      result: {
        data: [
          { _id: 'aaaaaaaaaaaaaaaaaaaaaaaa' },
          { _id: 'bbbbbbbbbbbbbbbbbbbbbbbb' },
        ],
        pagination: { page: 1, limit: 10, total: 2 },
      },
    });
    expect(metadata).toEqual({
      result_count: 2,
      page: 1,
      limit: 10,
      query_kind: 'email',
      query_len: 'alice@example.com'.length,
      subject_ids: ['aaaaaaaaaaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbbbbbbbb'],
    });
    expect(JSON.stringify(metadata)).not.toContain('alice@example.com');
  });

  it('sanitizeReadMetadata > given thread_ids > then keeps hex ids only, deduped and capped, and drops anything else (#4273 call 5A)', () => {
    const hex = (n: number) => n.toString(16).padStart(24, '0');
    expect(
      sanitizeReadMetadata({
        thread_ids: [
          hex(1),
          hex(1),
          'U1234567890abcdef1234567890abcdef',
          '0812345678',
          'hello world',
          hex(2),
        ],
      }),
    ).toEqual({ thread_ids: [hex(1), hex(2)] });
    expect(
      (
        sanitizeReadMetadata({
          thread_ids: Array.from({ length: 250 }, (_, i) => hex(i + 1)),
        }).thread_ids as string[]
      ).length,
    ).toBe(200);
    expect(sanitizeReadMetadata({ thread_ids: 'not-a-list' })).toEqual({});
    expect(sanitizeReadMetadata({ thread_ids: [] })).toEqual({});
  });

  it('buildReadMetadata > given thread_ids > then records them beside the subjects, never the search words (#4273 call 5A)', () => {
    const metadata = buildReadMetadata({
      search: 'U1234567890abcdef1234567890abcdef',
      result: [{ user_id: 'aaaaaaaaaaaaaaaaaaaaaaaa' }],
      subjectField: 'user_id',
      threadIds: ['cccccccccccccccccccccccc'],
    });
    expect(metadata).toMatchObject({
      subject_ids: ['aaaaaaaaaaaaaaaaaaaaaaaa'],
      thread_ids: ['cccccccccccccccccccccccc'],
    });
    expect(JSON.stringify(metadata)).not.toContain('U1234567890abcdef');
    expect(buildReadMetadata({ result: [] })).not.toHaveProperty('thread_ids');
  });

  it('isAdminReadAction > accepts the closed list and rejects mutation actions', () => {
    expect(isAdminReadAction('user.list_viewed')).toBe(true);
    expect(isAdminReadAction('notification.email_list_viewed')).toBe(true);
    expect(isAdminReadAction('support_inbox.thread_list_viewed')).toBe(true);
    expect(isAdminReadAction('support_inbox.thread_viewed')).toBe(true);
    // #4273 slice 2: one member's notes for admins.
    expect(isAdminReadAction('support_inbox.member_notes_viewed')).toBe(true);
    // #4273 slice 3: a searched side-menu count (an existence check).
    expect(isAdminReadAction('support_inbox.summary_viewed')).toBe(true);
    // Support AI stage 3: a chat's stored AI draft.
    expect(isAdminReadAction('support_inbox.ai_draft_viewed')).toBe(true);
    expect(isAdminReadAction('support_inbox.ai_draft_requested')).toBe(false);
    expect(isAdminReadAction('support_inbox.member_note_added')).toBe(false);
    expect(isAdminReadAction('wallet.frozen')).toBe(false);
    // Inbox writes stay mutation rows (append), never read events.
    expect(isAdminReadAction('support_inbox.reply_sent')).toBe(false);
    expect(isAdminReadAction('support_inbox.thread_muted')).toBe(false);
  });

  it('isAdminReadAction > registers universal admin search (#3132)', () => {
    expect(isAdminReadAction('universal_search.viewed')).toBe(true);
  });

  it('isAdminReadAction > registers the Platform activity export (#3960)', () => {
    expect(isAdminReadAction('activity.exported')).toBe(true);
  });

  it('isAdminReadAction > registers the conversion list export (#4364)', () => {
    expect(isAdminReadAction('conversion.list_exported')).toBe(true);
    // Reading the list itself is not logged; only the export is.
    expect(isAdminReadAction('conversion.list_viewed')).toBe(false);
  });

  it('isAdminReadAction > registers the member lookup (#4363)', () => {
    expect(isAdminReadAction('member.lookup_viewed')).toBe(true);
  });

  it('isAdminReadAction > registers the command palette lookup (#5796)', () => {
    expect(isAdminReadAction('admin_lookup.viewed')).toBe(true);
  });

  it('isAdminReadAction > registers the stranded MyCashback search (#4195)', () => {
    expect(isAdminReadAction('mycashback.stranded_searched')).toBe(true);
  });

  it('isAdminReadAction > registers the Transactions search by User ID (#5303)', () => {
    expect(isAdminReadAction('transaction.member_searched')).toBe(true);
    // Reading the list without a User ID search is not logged.
    expect(isAdminReadAction('transaction.list_viewed')).toBe(false);
  });

  it('isAdminReadAction > registers the Transactions export searched for a person (#5341)', () => {
    expect(isAdminReadAction('transaction.member_exported')).toBe(true);
    // Only an export searched for a person is logged, not every export.
    expect(isAdminReadAction('transaction.list_exported')).toBe(false);
  });

  it("isAdminReadAction > registers opening one transaction that holds a person's own data (#5423)", () => {
    expect(isAdminReadAction('transaction.detail_viewed')).toBe(true);
  });

  it('isAdminReadAction > registers the MyCashback users summary (#4361)', () => {
    expect(isAdminReadAction('usermycashback.summary_viewed')).toBe(true);
  });

  it('isAdminReadAction > registers the viewer member lists (#4703)', () => {
    for (const action of [
      'credit_score.list_viewed',
      'wallet.list_viewed',
      'referral.list_viewed',
      'product_access.grant_list_viewed',
    ]) {
      expect(isAdminReadAction(action)).toBe(true);
    }
  });

  it("isAdminReadAction > registers one invited friend's journey (#5392)", () => {
    expect(isAdminReadAction('referral.friend_journey_viewed')).toBe(true);
  });

  it('isAdminReadAction > registers the #5041 viewer reads', () => {
    for (const action of [
      'missing_order.list_viewed',
      'missing_order.detail_viewed',
      'credit_score.summary_viewed',
    ]) {
      expect(isAdminReadAction(action)).toBe(true);
    }
  });

  // #5041 (#4703 delta review): an entry names at most 200 members. The cap
  // is applied in two places; each is pinned, so removing or changing either
  // turns a test red.
  const IDS_250 = Array.from({ length: 250 }, (_, i) =>
    String(i + 1).padStart(24, '0'),
  );

  it('subjectIdsFrom > given 250 rows > then keeps the first 200 ids, in order (#5041)', () => {
    expect(subjectIdsFrom({ data: IDS_250.map((_id) => ({ _id })) })).toEqual(
      IDS_250.slice(0, 200),
    );
  });

  it('sanitizeReadMetadata > given 250 subject ids > then keeps the first 200, in order (#5041)', () => {
    expect(sanitizeReadMetadata({ subject_ids: IDS_250 }).subject_ids).toEqual(
      IDS_250.slice(0, 200),
    );
  });

  it('buildReadMetadata > given a 250-row page > then the entry names the first 200 members (#5041)', () => {
    expect(
      buildReadMetadata({ result: { data: IDS_250.map((_id) => ({ _id })) } })
        .subject_ids,
    ).toEqual(IDS_250.slice(0, 200));
  });

  it('isAdminReadAction > registers the GoGoPass member reads (#4209)', () => {
    expect(isAdminReadAction('gogopass.members_viewed')).toBe(true);
    expect(isAdminReadAction('gogopass.member_viewed')).toBe(true);
    // The summary is counts only and is never logged.
    expect(isAdminReadAction('gogopass.summary_viewed')).toBe(false);
  });

  it('isAdminReadAction > registers the member merge compare read under the contract name (#4336)', () => {
    expect(ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION).toBe(
      'member.merge_preview_viewed',
    );
    expect(isAdminReadAction(ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION)).toBe(true);
    // The merge itself is a write: one Platform activity entry, not a read row.
    expect(isAdminReadAction('member.accounts_merged')).toBe(false);
  });

  it('isAdminReadAction > registers the replay of a finished merge under the contract name (#4336, #5601 follow-up 22)', () => {
    expect(ADMIN_V2_MEMBER_MERGE_RESULT_READ_ACTION).toBe(
      'member.merge_result_viewed',
    );
    expect(isAdminReadAction(ADMIN_V2_MEMBER_MERGE_RESULT_READ_ACTION)).toBe(
      true,
    );
  });

  it('isAdminReadAction > registers the member sign-ins read under the contract name (#3478)', () => {
    expect(ADMIN_V2_SIGN_INS_READ_ACTION).toBe('member.sign_ins_viewed');
    expect(isAdminReadAction(ADMIN_V2_SIGN_INS_READ_ACTION)).toBe(true);
  });

  it('isAdminReadAction > registers the member Messages read under the contract name (#5723)', () => {
    expect(ADMIN_V2_MEMBER_MESSAGES_READ_ACTION).toBe('member.messages_viewed');
    expect(isAdminReadAction(ADMIN_V2_MEMBER_MESSAGES_READ_ACTION)).toBe(true);
  });

  it('isAdminReadAction > registers the invite code search under the contract name (#4971)', () => {
    expect(ADMIN_V2_INVITE_CODE_JOURNEYS_READ_ACTION).toBe(
      'referral.invite_code_searched',
    );
    expect(isAdminReadAction(ADMIN_V2_INVITE_CODE_JOURNEYS_READ_ACTION)).toBe(
      true,
    );
    // The funnel itself is counts only and is never logged.
    expect(isAdminReadAction('referral.funnel_viewed')).toBe(false);
  });

  // #5708 S18 slice 1: every new WebMCP read is logged (card S18), so the
  // dashboard numbers an agent reads leave a trail, though they are counts.
  it('isAdminReadAction > registers the dashboard numbers read under the contract name (#5708)', () => {
    expect(ADMIN_V2_DASHBOARD_NUMBERS_READ_ACTION).toBe(
      'dashboard.numbers_viewed',
    );
    expect(isAdminReadAction(ADMIN_V2_DASHBOARD_NUMBERS_READ_ACTION)).toBe(
      true,
    );
    // The dashboard pages' own reads stay unlogged.
    expect(isAdminReadAction('dashboard.insights_viewed')).toBe(false);
  });

  it('isAdminReadAction > registers the withdrawal detail read under the contract name (#5708)', () => {
    expect(ADMIN_V2_WITHDRAWAL_DETAIL_READ_ACTION).toBe(
      'withdraw.detail_viewed',
    );
    expect(isAdminReadAction(ADMIN_V2_WITHDRAWAL_DETAIL_READ_ACTION)).toBe(
      true,
    );
  });

  it('readExpireAt > stamps a deadline ADMIN_READ_EVENT_RETENTION_DAYS from now', () => {
    const now = new Date('2026-08-31T00:00:00.000Z');
    const expire = readExpireAt(now);
    expect(expire.getTime() - now.getTime()).toBe(
      ADMIN_READ_EVENT_RETENTION_DAYS * 24 * 60 * 60 * 1000,
    );
  });

  describe('recordAdminRead > via (#5706 S17)', () => {
    const signedIn = (headers: Record<string, unknown> = {}) => ({
      user: { sub: 'admin-1', username: 'Support One' },
      headers,
    });
    const read = {
      action: 'missing_order.list_viewed',
      entity_type: 'missing_order',
      summary: 'Viewed missing order claims',
    } as const;
    const sink = () => {
      const rows: AppendReadInput[] = [];
      return {
        rows,
        appendRead: jest.fn(async (input: AppendReadInput) => {
          rows.push(input);
        }),
      };
    };

    it('given the WebMCP header > then the entry says via webmcp', async () => {
      const activity = sink();

      await recordAdminRead(
        activity,
        signedIn({ [ADMIN_AGENT_HEADER]: 'webmcp' }),
        read,
      );

      expect(activity.rows).toHaveLength(1);
      expect(activity.rows[0]).toMatchObject({
        actor_id: 'admin-1',
        action: 'missing_order.list_viewed',
        via: 'webmcp',
      });
    });

    it('given a page read with no header > then the entry carries no via', async () => {
      const activity = sink();

      await recordAdminRead(activity, signedIn(), read);

      expect(activity.rows).toHaveLength(1);
      expect(activity.rows[0]).not.toHaveProperty('via');
    });

    it.each([
      ['another agent name', 'claude'],
      ['different case', 'WebMCP'],
      ['padding', ' webmcp '],
      ['a repeated header', 'webmcp, webmcp'],
      ['a header list', ['webmcp']],
      ['an empty value', ''],
    ])(
      'given %s > then the entry carries no via (only the exact value counts)',
      async (_label, value) => {
        const activity = sink();

        await recordAdminRead(
          activity,
          signedIn({ [ADMIN_AGENT_HEADER]: value }),
          read,
        );

        expect(activity.rows[0]).not.toHaveProperty('via');
      },
    );

    it('given the header but no admin identity > then it still refuses and writes nothing', async () => {
      const activity = sink();

      await expect(
        recordAdminRead(
          activity,
          { user: {}, headers: { [ADMIN_AGENT_HEADER]: 'webmcp' } },
          read,
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(activity.appendRead).not.toHaveBeenCalled();
    });

    it('keeps the metadata allowlist: via is never a metadata key', async () => {
      const activity = sink();

      await recordAdminRead(
        activity,
        signedIn({ [ADMIN_AGENT_HEADER]: 'webmcp' }),
        { ...read, search: 'ops@example.com', result: { data: [] } },
      );

      expect(activity.rows[0].metadata).not.toHaveProperty('via');
      expect(JSON.stringify(activity.rows[0])).not.toContain('ops@example.com');
    });
  });
});
