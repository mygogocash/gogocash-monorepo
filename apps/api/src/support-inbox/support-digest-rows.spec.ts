import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Types } from 'mongoose';

import {
  DIGEST_MAX_MESSAGES_PER_THREAD,
  UnsafeDigestRefError,
  buildSupportDigestClaimRow,
  buildSupportDigestThreadRow,
  claimWindowState,
  detectDigestLanguage,
  summarizeSupportDigestClaims,
  supportThreadDigestExclusion,
  type DigestRefFor,
  type SupportDigestClaimRow,
} from './support-digest-rows';

const DAY_MS = 24 * 60 * 60 * 1000;

const THREAD_ID = '66f1a2b3c4d5e6f7a8b9c0d1';
const MEMBER_ID = '66f1a2b3c4d5e6f7a8b9c0d2';
const LINE_USER_ID = 'U4af4980629a1b2c3d4e5f60718293a4b';
const MESSAGE_IDS = [
  '66f1a2b3c4d5e6f7a8b9c0e1',
  '66f1a2b3c4d5e6f7a8b9c0e2',
  '66f1a2b3c4d5e6f7a8b9c0e3',
  '66f1a2b3c4d5e6f7a8b9c0e4',
  '66f1a2b3c4d5e6f7a8b9c0e5',
];

/** A scheme that holds no part of the record's id: the founder picks the real one. */
const refFor: DigestRefFor = (kind) =>
  kind === 'thread' ? 'SR-2026-11-0001' : 'CR-2026-11-0001';

const window = {
  from: new Date('2026-11-02T00:00:00Z'),
  to: new Date('2026-11-03T00:00:00Z'),
};

const PII = {
  email: 'somchai.jaidee@example.com',
  phone: '081-234-5678',
  nationalId: '1-1037-00123-45-6',
  bank: 'SCB 123-4-56789-0',
  order: '2411087TABCDE',
  thaiName: 'สมชาย ใจดี',
  slip: 'https://storage.googleapis.com/gogocash-support/slips/abc123.jpg',
};

const member = {
  name: PII.thaiName,
  email: PII.email,
  phone: PII.phone,
};

function message(overrides: Record<string, unknown>) {
  return {
    _id: new Types.ObjectId(MESSAGE_IDS[0]),
    direction: 'inbound',
    kind: 'text',
    body: 'hello',
    createdAt: new Date('2026-11-02T07:32:15.123Z'),
    sender_display_name: 'Somchai Jaidee',
    provider_message_id: 'wm_7f3a9c',
    ...overrides,
  };
}

const thread = {
  _id: new Types.ObjectId(THREAD_ID),
  channel: 'line_oa',
  channel_user_id: LINE_USER_ID,
  gogocash_user_id: new Types.ObjectId(MEMBER_ID),
  status: 'open',
  last_inbound_at: new Date('2026-11-02T08:41:59Z'),
  linked_how: 'id_line',
  assigned_admin_id: 'admin-9',
};

const seededMessages = [
  message({
    _id: new Types.ObjectId(MESSAGE_IDS[0]),
    body: `สวัสดีค่ะ ชื่อ ${PII.thaiName} โทร ${PII.phone} อีเมล ${PII.email} ออเดอร์ ${PII.order}`,
    createdAt: new Date('2026-11-02T07:32:15.123Z'),
    provider_message_id: 'wm_7f3a9c',
  }),
  message({
    _id: new Types.ObjectId(MESSAGE_IDS[1]),
    body: `โอนเข้า ${PII.bank} บัตร ${PII.nationalId} สลิป ${PII.slip} เมื่อ 2026-11-02T08:41:59Z`,
    createdAt: new Date('2026-11-02T08:41:59Z'),
    provider_message_id: 'wm_7f3b00',
  }),
  message({
    _id: new Types.ObjectId(MESSAGE_IDS[2]),
    body: '[image]',
    attachment_ids: ['att-8c1d', 'att-8c1e'],
    createdAt: new Date('2026-11-02T09:05:00Z'),
    provider_message_id: 'wm_7f3c11',
  }),
  message({
    _id: new Types.ObjectId(MESSAGE_IDS[3]),
    direction: 'outbound',
    body: 'Hi Somchai, we are checking order 2411087TABCDE',
    sent_by_admin_id: 'admin-77',
    sender_display_name: 'Support Nid',
    createdAt: new Date('2026-11-02T09:30:00Z'),
  }),
  message({
    _id: new Types.ObjectId(MESSAGE_IDS[4]),
    kind: 'context',
    body: 'Shopee 1250.00 THB',
    context: {
      type: 'conversion',
      ref_id: new Types.ObjectId(MESSAGE_IDS[4]),
      snapshot: { shop_name: 'Shopee', amount_minor: 125000, currency: 'THB' },
    },
    createdAt: new Date('2026-11-02T09:10:00Z'),
  }),
  message({
    body: 'older message 0899999999',
    createdAt: new Date('2026-11-01T10:00:00Z'),
  }),
  message({
    body: 'later message 0899999998',
    createdAt: new Date('2026-11-03T01:00:00Z'),
  }),
  message({
    direction: 'outbound',
    kind: 'auto_reply',
    body: 'We got your message',
    createdAt: new Date('2026-11-02T07:33:00Z'),
  }),
];

const baseInput = {
  thread,
  messages: seededMessages,
  messageCount: 8,
  window,
  refFor,
  member,
};

describe('buildSupportDigestThreadRow (#4919 G1)', () => {
  it('projects a seeded thread into one redacted row', () => {
    expect(buildSupportDigestThreadRow(baseInput)).toEqual({
      sr_ref: 'SR-2026-11-0001',
      channel: 'line_oa',
      language: 'th',
      status: 'open',
      message_count: 8,
      last_inbound_hour: '2026-11-02T15:00:00+07:00',
      new_message_count: 3,
      new_messages: [
        {
          hour: '2026-11-02T14:00:00+07:00',
          text: 'สวัสดีค่ะ ชื่อ [name] โทร [phone] อีเมล [email] ออเดอร์ [order]',
        },
        {
          hour: '2026-11-02T15:00:00+07:00',
          text: 'โอนเข้า [bank] บัตร [id] สลิป [image] เมื่อ 2026-11-02T15:00:00+07:00',
        },
        { hour: '2026-11-02T16:00:00+07:00', text: '[image] [image]' },
      ],
    });
  });

  it('carries nothing personal, and no id of any kind, in the row', () => {
    const json = JSON.stringify(buildSupportDigestThreadRow(baseInput));
    for (const forbidden of [
      THREAD_ID,
      MEMBER_ID,
      LINE_USER_ID,
      ...MESSAGE_IDS,
      'wm_7f3a9c',
      'wm_7f3b00',
      'wm_7f3c11',
      'att-8c1d',
      'att-8c1e',
      'admin-77',
      'admin-9',
      'Support Nid',
      'id_line',
      'somchai',
      'jaidee',
      'example',
      '234-5678',
      '2345678',
      '56789',
      'SCB',
      '1037',
      'TABCDE',
      'สมชาย',
      'ใจดี',
      'storage.googleapis',
      'abc123.jpg',
      'gogocash-support',
      '08:41:59',
      '07:32',
      '1250',
      'Shopee',
      '0899999999',
      '0899999998',
      'checking order',
      'We got your message',
    ]) {
      expect([
        forbidden,
        json.toLowerCase().includes(forbidden.toLowerCase()),
      ]).toEqual([forbidden, false]);
    }
  });

  it('has exactly the fields the card names, whatever else the documents hold', () => {
    const poisoned = {
      ...thread,
      email: 'x@y.com',
      phone: '0812345678',
      display_name: 'Somchai',
      csat: { score: 'good', reason: 'my phone 0812345678' },
    };
    const messages = seededMessages.map((m) => ({
      ...m,
      email: 'x@y.com',
      profile_image: 'https://example.com/p.png',
    }));
    const row = buildSupportDigestThreadRow({
      ...baseInput,
      thread: poisoned,
      messages,
    });
    expect(Object.keys(row).sort()).toEqual([
      'channel',
      'language',
      'last_inbound_hour',
      'message_count',
      'new_message_count',
      'new_messages',
      'sr_ref',
      'status',
    ]);
    for (const m of row.new_messages) {
      expect(Object.keys(m).sort()).toEqual(['hour', 'text']);
    }
    expect(JSON.stringify(row)).not.toMatch(/x@y|0812345678|profile_image/);
  });

  it('shows only inbound text inside the window, oldest first', () => {
    const shuffled = [...seededMessages].reverse();
    const row = buildSupportDigestThreadRow({
      ...baseInput,
      messages: shuffled,
    });
    expect(row.new_messages.map((m) => m.hour)).toEqual([
      '2026-11-02T14:00:00+07:00',
      '2026-11-02T15:00:00+07:00',
      '2026-11-02T16:00:00+07:00',
    ]);
  });

  it('includes a message at the start of the window and not one at its end', () => {
    const row = buildSupportDigestThreadRow({
      ...baseInput,
      messages: [
        message({ body: 'at the start', createdAt: window.from }),
        message({ body: 'at the end', createdAt: window.to }),
      ],
    });
    expect(row.new_messages.map((m) => m.text)).toEqual(['at the start']);
  });

  it.each([
    ['topic'],
    ['context'],
    ['self_serve_outcome'],
    ['system'],
    ['auto_reply'],
    ['csat_prompt'],
    ['something new'],
  ])('leaves out an inbound message of kind %s', (kind) => {
    const row = buildSupportDigestThreadRow({
      ...baseInput,
      messages: [message({ kind, body: 'canned words' })],
    });
    expect(row.new_messages).toEqual([]);
    expect(row.new_message_count).toBe(0);
  });

  it('reads a legacy message with no kind as text', () => {
    const legacy = message({ body: 'legacy words' });
    delete (legacy as { kind?: string }).kind;
    const row = buildSupportDigestThreadRow({
      ...baseInput,
      messages: [legacy],
    });
    expect(row.new_messages.map((m) => m.text)).toEqual(['legacy words']);
  });

  it('shows a mark for each attachment and never an id or a link', () => {
    const row = buildSupportDigestThreadRow({
      ...baseInput,
      messages: [
        message({ body: 'see slip', attachment_ids: ['a1'] }),
        message({
          body: '',
          attachment_ids: ['a2'],
          createdAt: new Date('2026-11-02T07:33:00Z'),
        }),
        message({
          body: 'no files',
          attachment_ids: [],
          createdAt: new Date('2026-11-02T07:34:00Z'),
        }),
        message({
          body: 'odd',
          attachment_ids: [1, null, ''],
          createdAt: new Date('2026-11-02T07:35:00Z'),
        }),
      ],
    });
    expect(row.new_messages.map((m) => m.text)).toEqual([
      'see slip [image]',
      '[image]',
      'no files',
      'odd',
    ]);
  });

  it('keeps the newest messages when a thread has more than the cap', () => {
    const many = Array.from(
      { length: DIGEST_MAX_MESSAGES_PER_THREAD + 10 },
      (_, i) =>
        message({
          body: `message ${i}`,
          createdAt: new Date(window.from.getTime() + i * 60_000),
        }),
    );
    const row = buildSupportDigestThreadRow({ ...baseInput, messages: many });
    expect(row.new_message_count).toBe(DIGEST_MAX_MESSAGES_PER_THREAD + 10);
    expect(row.new_messages).toHaveLength(DIGEST_MAX_MESSAGES_PER_THREAD);
    expect(row.new_messages[0]?.text).toBe('message 10');
    expect(row.new_messages[row.new_messages.length - 1]?.text).toBe(
      `message ${DIGEST_MAX_MESSAGES_PER_THREAD + 9}`,
    );
  });

  it('orders messages by time even when their ids run the other way', () => {
    const row = buildSupportDigestThreadRow({
      ...baseInput,
      messages: [
        message({
          _id: new Types.ObjectId(MESSAGE_IDS[0]),
          body: 'second',
          createdAt: new Date('2026-11-02T09:00:00Z'),
        }),
        message({
          _id: new Types.ObjectId(MESSAGE_IDS[1]),
          body: 'first',
          createdAt: new Date('2026-11-02T08:00:00Z'),
        }),
      ],
    });
    expect(row.new_messages.map((m) => m.text)).toEqual(['first', 'second']);
  });

  it('breaks a tie in time by id, so the order is the same every run', () => {
    const at = new Date('2026-11-02T08:00:00Z');
    const a = message({
      _id: new Types.ObjectId(MESSAGE_IDS[0]),
      body: 'a',
      createdAt: at,
    });
    const b = message({
      _id: new Types.ObjectId(MESSAGE_IDS[1]),
      body: 'b',
      createdAt: at,
    });
    for (const messages of [
      [a, b],
      [b, a],
    ]) {
      expect(
        buildSupportDigestThreadRow({
          ...baseInput,
          messages,
        }).new_messages.map((m) => m.text),
      ).toEqual(['a', 'b']);
    }
  });

  it('removes a provider user id wherever the customer repeats it', () => {
    const row = buildSupportDigestThreadRow({
      ...baseInput,
      member: undefined,
      thread: { ...thread, channel_user_id: 'in-app-user-77' },
      messages: [message({ body: 'my id is in-app-user-77 ok' })],
    });
    expect(row.new_messages[0]?.text).toBe('my id is [name] ok');
  });

  it('shows at most ten attachment marks for one message', () => {
    const row = buildSupportDigestThreadRow({
      ...baseInput,
      messages: [
        message({
          body: '',
          attachment_ids: Array.from({ length: 15 }, (_, i) => `att-${i}`),
        }),
      ],
    });
    expect(row.new_messages[0]?.text).toBe(Array(10).fill('[image]').join(' '));
  });

  it('removes the display name an inbound message carries, with no cue and no member', () => {
    const row = buildSupportDigestThreadRow({
      ...baseInput,
      member: undefined,
      messages: [
        message({
          body: 'Hi this is SOMCHAI asking about my cashback',
          sender_display_name: 'Somchai Jaidee',
        }),
      ],
    });
    expect(row.new_messages[0]?.text).toBe(
      'Hi this is [name] asking about my cashback',
    );
  });

  it('pins channel and status to the contract and calls anything else unknown', () => {
    const row = buildSupportDigestThreadRow({
      ...baseInput,
      thread: { ...thread, channel: 'sms 0812345678', status: '0812345678' },
    });
    expect(row.channel).toBe('unknown');
    expect(row.status).toBe('unknown');
    expect(JSON.stringify(row)).not.toContain('0812345678');
  });

  it('counts messages from the caller and falls back to what it was given', () => {
    expect(
      buildSupportDigestThreadRow({ ...baseInput, messageCount: 41 })
        .message_count,
    ).toBe(41);
    expect(
      buildSupportDigestThreadRow({
        ...baseInput,
        messageCount: Number.NaN,
      }).message_count,
    ).toBe(seededMessages.length);
  });

  it('gives a null hour for a time it cannot read', () => {
    const row = buildSupportDigestThreadRow({
      ...baseInput,
      thread: { ...thread, last_inbound_at: 'garbage' },
    });
    expect(row.last_inbound_hour).toBeNull();
  });

  describe('the private reference', () => {
    it('asks the scheme for the thread id as text', () => {
      const spy = jest.fn(refFor);
      buildSupportDigestThreadRow({ ...baseInput, refFor: spy });
      expect(spy).toHaveBeenCalledWith('thread', THREAD_ID);
    });

    it.each([
      ['an id itself', () => THREAD_ID],
      ['an id in capitals', () => THREAD_ID.toUpperCase()],
      [
        'a reference that holds a piece of the id',
        () => `SR-${THREAD_ID.slice(0, 12)}`,
      ],
      ['an id with a prefix', () => `SR-${THREAD_ID}`],
      ['text with no dash', () => 'SR2026110001'],
      ['an empty text', () => ''],
      ['a long text', () => `SR-${'A'.repeat(60)}`],
      ['text with a space', () => 'SR-2026 11'],
      ['text that starts with a digit', () => '2026-11-0001'],
      ['a number', () => 12345 as unknown as string],
      ['nothing', () => undefined as unknown as string],
    ])('refuses %s', (_label, makeRef) => {
      expect(() =>
        buildSupportDigestThreadRow({
          ...baseInput,
          refFor: () => makeRef(),
        }),
      ).toThrow(UnsafeDigestRefError);
    });

    it('refuses a reference that holds a short id whole', () => {
      expect(() =>
        buildSupportDigestThreadRow({
          ...baseInput,
          thread: { ...thread, _id: 'abc1' },
          refFor: () => 'SR-ABC1-X',
        }),
      ).toThrow(UnsafeDigestRefError);
      expect(
        buildSupportDigestThreadRow({
          ...baseInput,
          thread: { ...thread, _id: 'abc1' },
          refFor: () => 'SR-ZZZ-9',
        }).sr_ref,
      ).toBe('SR-ZZZ-9');
    });

    it.each(['SR-2026-11-0001', 'SR-7F3K9Q2M', 'CR-ABC123', 'SR-A-B-C-D'])(
      'accepts %s',
      (ref) => {
        const row = buildSupportDigestThreadRow({
          ...baseInput,
          refFor: () => ref,
        });
        expect(row.sr_ref).toBe(ref);
      },
    );
  });
});

describe('detectDigestLanguage', () => {
  it.each([
    [['ยังไม่ได้รับเงินคืนค่ะ'], 'th'],
    [['ไม่ได้รับ cashback จาก Shopee ครับ'], 'th'],
    [['I did not receive my cashback'], 'en'],
    [['Tôi chưa nhận được tiền hoàn lại'], 'vi'],
    [['Đơn hàng của tôi'], 'vi'],
    [['[phone] [email] [order]'], 'unknown'],
    [['[image]'], 'unknown'],
    [[''], 'unknown'],
    [[], 'unknown'],
    [['12345 !!'], 'unknown'],
    [['ok', 'ยังไม่ได้รับค่ะ'], 'th'],
  ])('reads %p as %s', (texts, expected) => {
    expect(detectDigestLanguage(texts)).toBe(expected);
  });

  it.each([
    [['ก hello world'], 'en'],
    [['ก'], 'unknown'],
    [['a'], 'unknown'],
    [['ab'], 'en'],
    [['Đ x'], 'unknown'],
    [['Đơ'], 'vi'],
    [['กา'], 'th'],
  ])(
    'needs two letters of a script to name it: %p is %s',
    (texts, expected) => {
      expect(detectDigestLanguage(texts)).toBe(expected);
    },
  );

  it('does not count the words of a mask as English', () => {
    expect(detectDigestLanguage(['ชื่อ [name] โทร [phone]'])).toBe('th');
  });
});

describe('supportThreadDigestExclusion (#4919 G1)', () => {
  const now = new Date('2026-11-10T00:00:00Z');
  const healthy = {
    channel: 'line_oa',
    support_blocked_until: null,
    support_block: null,
    staff_alerts_muted: null,
    retain_until: new Date('2028-10-01T00:00:00Z'),
    last_message_at: new Date('2026-11-09T00:00:00Z'),
    last_inbound_at: new Date('2026-11-09T00:00:00Z'),
  };
  const ctx = { now, inAppEnabled: true };

  it('keeps a healthy thread', () => {
    expect(supportThreadDigestExclusion(healthy, ctx)).toBeNull();
  });

  it.each(['line_oa', 'messenger', 'in_app'])(
    'keeps a %s thread',
    (channel) => {
      expect(
        supportThreadDigestExclusion({ ...healthy, channel }, ctx),
      ).toBeNull();
    },
  );

  it('leaves out an in-app thread while in-app chat is off', () => {
    const thread = { ...healthy, channel: 'in_app' };
    expect(
      supportThreadDigestExclusion(thread, { now, inAppEnabled: false }),
    ).toBe('in_app_disabled');
    expect(
      supportThreadDigestExclusion(
        { ...healthy, channel: 'line_oa' },
        { now, inAppEnabled: false },
      ),
    ).toBeNull();
  });

  it.each([['sms'], [undefined], [null], [42]])(
    'leaves out a thread on channel %p',
    (channel) => {
      expect(supportThreadDigestExclusion({ ...healthy, channel }, ctx)).toBe(
        'channel_unsupported',
      );
    },
  );

  it('leaves out a muted thread until the mute ends', () => {
    expect(
      supportThreadDigestExclusion(
        { ...healthy, support_blocked_until: new Date('2026-11-11T00:00:00Z') },
        ctx,
      ),
    ).toBe('muted');
    expect(
      supportThreadDigestExclusion(
        { ...healthy, support_blocked_until: new Date('2026-11-09T00:00:00Z') },
        ctx,
      ),
    ).toBeNull();
  });

  it('keeps a thread at the very moment its mute ends', () => {
    expect(
      supportThreadDigestExclusion(
        { ...healthy, support_blocked_until: now },
        ctx,
      ),
    ).toBeNull();
  });

  it('leaves out a blocked chat, whatever its end date', () => {
    expect(
      supportThreadDigestExclusion(
        {
          ...healthy,
          support_block: {
            reason: 'spam',
            at: now,
            by_admin_id: 'a',
            by_label: 'b',
          },
        },
        ctx,
      ),
    ).toBe('blocked');
  });

  it('leaves out a thread whose staff alerts are off', () => {
    expect(
      supportThreadDigestExclusion(
        { ...healthy, staff_alerts_muted: true },
        ctx,
      ),
    ).toBe('alerts_muted');
    expect(
      supportThreadDigestExclusion(
        { ...healthy, staff_alerts_muted: false },
        ctx,
      ),
    ).toBeNull();
  });

  it('leaves out a thread past its retention date, even by a moment', () => {
    expect(
      supportThreadDigestExclusion(
        { ...healthy, retain_until: new Date('2026-11-09T23:59:59Z') },
        ctx,
      ),
    ).toBe('past_retention');
    expect(
      supportThreadDigestExclusion({ ...healthy, retain_until: now }, ctx),
    ).toBe('past_retention');
    expect(
      supportThreadDigestExclusion(
        { ...healthy, retain_until: new Date('2026-11-10T00:00:01Z') },
        ctx,
      ),
    ).toBeNull();
  });

  it('works out retention from the last activity when a row has no date', () => {
    const old = new Date(now.getTime() - 731 * DAY_MS);
    const recent = new Date(now.getTime() - 729 * DAY_MS);
    expect(
      supportThreadDigestExclusion(
        {
          ...healthy,
          retain_until: null,
          last_message_at: old,
          last_inbound_at: old,
        },
        ctx,
      ),
    ).toBe('past_retention');
    expect(
      supportThreadDigestExclusion(
        {
          ...healthy,
          retain_until: null,
          last_message_at: null,
          last_inbound_at: old,
        },
        ctx,
      ),
    ).toBe('past_retention');
    expect(
      supportThreadDigestExclusion(
        {
          ...healthy,
          retain_until: null,
          last_message_at: recent,
          last_inbound_at: recent,
        },
        ctx,
      ),
    ).toBeNull();
  });

  it('names the first reason when several apply', () => {
    expect(
      supportThreadDigestExclusion(
        {
          ...healthy,
          channel: 'in_app',
          support_blocked_until: new Date('2026-11-11T00:00:00Z'),
          retain_until: new Date('2026-01-01T00:00:00Z'),
        },
        { now, inAppEnabled: false },
      ),
    ).toBe('in_app_disabled');
  });
});

describe('claims (#4919 G2)', () => {
  const now = new Date('2026-11-10T00:00:00Z');
  const claim = {
    _id: new Types.ObjectId('66f1a2b3c4d5e6f7a8b9c0f1'),
    user_id: new Types.ObjectId(MEMBER_ID),
    offer_id: new Types.ObjectId('66f1a2b3c4d5e6f7a8b9c0f2'),
    customer_snapshot: {
      name: 'Somchai Jaidee',
      email: PII.email,
      phone: PII.phone,
    },
    offer_snapshot: {
      source: 'involve',
      provider_offer_id: 12345,
      name: 'Shopee TH',
    },
    order_id: PII.order,
    orderId: PII.order,
    purchase_date: new Date('2026-09-01T03:00:00Z'),
    order_amount: 1250.5,
    amount: '1250.50',
    currency: 'THB',
    remarks: `my phone ${PII.phone} and email ${PII.email}`,
    note: 'please call 0812345678',
    evidence_refs: [PII.slip],
    attachments: [PII.slip],
    notes: [
      { admin_id: 'admin-5', admin_name: 'Admin Nid', text: 'called Somchai' },
    ],
    assigned_to: 'admin-5',
    resolution_note: `Called Somchai on ${PII.phone}`,
    rejection_reason: 'Not match with advertiser report',
    status: 'rejected',
    createdAt: new Date('2026-11-02T07:32:15Z'),
    partner_submitted_to: 'Shopee TH',
    partner_record_conversion_ids: ['conv-777'],
    tap_id: new Types.ObjectId('66f1a2b3c4d5e6f7a8b9c0f3'),
    tap_partner: 'Shopee TH',
    tap_client_version: '1.0.12',
  };

  it('projects a seeded claim into one row', () => {
    expect(buildSupportDigestClaimRow({ claim, now, refFor })).toEqual({
      claim_ref: 'CR-2026-11-0001',
      partner: 'Shopee TH',
      status: 'rejected',
      claim_window: 'open',
      rejection_reason_type: 'shop_cant_find',
      created_hour: '2026-11-02T14:00:00+07:00',
    });
  });

  it('carries no order id, amount, contact, note or member identifier', () => {
    const json = JSON.stringify(
      buildSupportDigestClaimRow({ claim, now, refFor }),
    );
    for (const forbidden of [
      '66f1a2b3c4d5e6f7a8b9c0f1',
      MEMBER_ID,
      '66f1a2b3c4d5e6f7a8b9c0f2',
      '66f1a2b3c4d5e6f7a8b9c0f3',
      '12345',
      PII.order,
      'TABCDE',
      '1250',
      'THB',
      'somchai',
      'jaidee',
      'example',
      '234-5678',
      '0812345678',
      'storage.googleapis',
      'admin-5',
      'Admin Nid',
      'conv-777',
      'Not match',
      'advertiser',
      'call',
    ]) {
      expect([
        forbidden,
        json.toLowerCase().includes(forbidden.toLowerCase()),
      ]).toEqual([forbidden, false]);
    }
  });

  it('has exactly the fields the card names', () => {
    const row = buildSupportDigestClaimRow({ claim, now, refFor });
    expect(Object.keys(row).sort()).toEqual([
      'claim_ref',
      'claim_window',
      'created_hour',
      'partner',
      'rejection_reason_type',
      'status',
    ]);
  });

  it('shows only the reason type of a rejection, never what the note says', () => {
    const withText = {
      ...claim,
      rejection_reason: `Customer Somchai ${PII.phone} returned the item ${PII.order}`,
    };
    const row = buildSupportDigestClaimRow({ claim: withText, now, refFor });
    expect([
      'cancelled_or_returned',
      'another_link',
      'item_no_earn',
      'shop_cant_find',
      'repeat',
      'other',
    ]).toContain(row.rejection_reason_type);
    expect(JSON.stringify(row)).not.toMatch(/Somchai|234|TABCDE|the item/);
  });

  it.each(['pending', 'under_review', 'approved'])(
    'gives no reason type to a %s claim, whatever its note holds',
    (status) => {
      const row = buildSupportDigestClaimRow({
        claim: { ...claim, status },
        now,
        refFor,
      });
      expect(row.rejection_reason_type).toBeNull();
    },
  );

  it('gives a rejected claim with no note a type from the closed set', () => {
    const row = buildSupportDigestClaimRow({
      claim: { ...claim, rejection_reason: null },
      now,
      refFor,
    });
    expect(row.rejection_reason_type).toBe('other');
  });

  it.each([
    ['pending', 'pending'],
    ['under_review', 'under_review'],
    ['investigating', 'under_review'],
    ['approved', 'approved'],
    ['rejected', 'rejected'],
    ['0812345678', 'unknown'],
    [undefined, 'unknown'],
    ['PENDING', 'unknown'],
  ])('reads the status %p as %s', (status, expected) => {
    const row = buildSupportDigestClaimRow({
      claim: { ...claim, status },
      now,
      refFor,
    });
    expect(row.status).toBe(expected);
  });

  it('names the partner from the offer, then from where the claim was sent', () => {
    expect(
      buildSupportDigestClaimRow({
        claim: {
          ...claim,
          offer_snapshot: undefined,
          partner_submitted_to: 'Lazada TH',
        },
        now,
        refFor,
      }).partner,
    ).toBe('Lazada TH');
    expect(
      buildSupportDigestClaimRow({
        claim: {
          ...claim,
          offer_snapshot: undefined,
          partner_submitted_to: undefined,
        },
        now,
        refFor,
      }).partner,
    ).toBe('unknown');
  });

  it('masks personal data in a partner name and cuts a long one', () => {
    const row = buildSupportDigestClaimRow({
      claim: {
        ...claim,
        offer_snapshot: { name: `Shopee ${PII.phone} ${'x'.repeat(200)}` },
      },
      now,
      refFor,
    });
    expect(row.partner).not.toContain('234');
    expect(row.partner.length).toBeLessThanOrEqual(81);
  });

  it("removes the claimant's own details from the partner name", () => {
    const row = buildSupportDigestClaimRow({
      claim: { ...claim, offer_snapshot: { name: 'Somchai Jaidee Store' } },
      now,
      refFor,
    });
    expect(row.partner).toBe('[name] Store');
  });

  it('refuses a reference that holds the claim id', () => {
    expect(() =>
      buildSupportDigestClaimRow({
        claim,
        now,
        refFor: () => `CR-${String(claim._id).slice(0, 12)}`,
      }),
    ).toThrow(UnsafeDigestRefError);
  });

  describe('claimWindowState', () => {
    const ago = (days: number): Date => new Date(now.getTime() - days * DAY_MS);

    it.each([
      [0, 'open'],
      [82.9, 'open'],
      [83, 'closing'],
      [89.9, 'closing'],
      [90, 'expired'],
      [200, 'expired'],
      [-5, 'open'],
    ])('reads a purchase %s days ago as %s', (days, expected) => {
      expect(claimWindowState(ago(days), now)).toBe(expected);
    });

    it('reads a date given as text or as milliseconds', () => {
      expect(claimWindowState(ago(89).toISOString(), now)).toBe('closing');
      expect(claimWindowState(ago(95).getTime(), now)).toBe('expired');
    });

    it.each([undefined, null, '', 'soon', new Date('invalid'), {}])(
      'does not guess for %p',
      (value) => {
        expect(claimWindowState(value, now)).toBe('unknown');
      },
    );

    it('reads the older purchaseDate text of an unmigrated claim', () => {
      const legacy = {
        ...claim,
        purchase_date: undefined,
        purchaseDate: ago(95).toISOString(),
      };
      expect(
        buildSupportDigestClaimRow({ claim: legacy, now, refFor }).claim_window,
      ).toBe('expired');
    });
  });

  describe('summary', () => {
    const row = (
      partner: string,
      status: SupportDigestClaimRow['status'],
    ): SupportDigestClaimRow => ({
      claim_ref: 'CR-2026-11-0001',
      partner,
      status,
      claim_window: 'open',
      rejection_reason_type: null,
      created_hour: null,
    });

    it('counts per status and per partner, with every status present', () => {
      const summary = summarizeSupportDigestClaims([
        row('Shopee TH', 'pending'),
        row('Shopee TH', 'approved'),
        row('Shopee TH', 'approved'),
        row('Lazada TH', 'rejected'),
        row('Lazada TH', 'unknown'),
      ]);
      expect(summary.total).toBe(5);
      expect({ ...summary.by_status }).toEqual({
        pending: 1,
        under_review: 0,
        approved: 2,
        rejected: 1,
        unknown: 1,
      });
      expect({ ...summary.by_partner['Shopee TH'] }).toEqual({
        total: 3,
        pending: 1,
        under_review: 0,
        approved: 2,
        rejected: 0,
        unknown: 0,
      });
      expect(summary.by_partner['Lazada TH']?.total).toBe(2);
    });

    it('is empty and zero for no claims', () => {
      const summary = summarizeSupportDigestClaims([]);
      expect(summary.total).toBe(0);
      expect(Object.keys(summary.by_partner)).toEqual([]);
      expect(summary.by_status.pending).toBe(0);
    });

    it('cannot be polluted by a partner called __proto__', () => {
      const summary = summarizeSupportDigestClaims([
        row('__proto__', 'pending'),
      ]);
      expect(Object.keys(summary.by_partner)).toEqual(['__proto__']);
      expect(({} as Record<string, unknown>).total).toBeUndefined();
      expect(JSON.parse(JSON.stringify(summary)).total).toBe(1);
    });
  });
});

describe('read-only by construction (#4919)', () => {
  it('imports nothing that writes, sends, replies or reaches the network', () => {
    const source = readFileSync(
      join(__dirname, 'support-digest-rows.ts'),
      'utf8',
    );
    for (const forbidden of [
      'support-provider-client',
      'support-inbox.service',
      'support-chat.service',
      'support-inbox-notes',
      '@nestjs/mongoose',
      "from 'mongoose'",
      'process.env',
      'fetch(',
      'axios',
      '.save(',
      'insertOne',
      'insertMany',
      'updateOne',
      'updateMany',
      'deleteOne',
      'deleteMany',
      'findOneAndUpdate',
      'findByIdAndUpdate',
      'bulkWrite',
      '$set',
      'createIndex',
    ]) {
      expect([forbidden, source.includes(forbidden)]).toEqual([
        forbidden,
        false,
      ]);
    }
  });
});
