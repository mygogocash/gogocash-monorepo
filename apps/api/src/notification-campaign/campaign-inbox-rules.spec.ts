import { isCampaignCtaPathAllowed } from '@gogocash/contracts';
import { Types } from 'mongoose';

import {
  campaignApprovalHash,
  campaignRequiredApprovalBeforeD5,
  campaignUpdateFieldsError,
  decodeUpdatesCursor,
  encodeUpdatesCursor,
  hasValidApproval,
  toCampaignUpdateItem,
  updatesFocusPath,
} from './campaign-inbox-rules';

const NOW = new Date('2026-09-27T03:00:00.000Z');
const DAY = 24 * 60 * 60_000;
const EN = { en: { title: 'New shops this week', body: 'Take a look.' } };

describe('isCampaignCtaPathAllowed (contracts)', () => {
  it.each([
    '/shop/lazada',
    '/brand',
    '/brand?id=abc',
    '/brand/abc',
    '/quest',
    '/coupons',
    '/wallet',
    '/missing-orders',
    // Owner decision 2026-09-27: chat lives in the Activity tab (/wallet).
    '/wallet/updates',
    '/wallet/support',
  ])('allows %s', (path) => {
    expect(isCampaignCtaPathAllowed(path)).toBe(true);
  });

  it.each([
    'https://evil.example/shop/x',
    '//evil.example/shop/x',
    '/shop/',
    '/brandnew',
    '/settings',
    '/shop/../settings',
    '/shop/%2e%2e/settings',
    '/shop/%2E./settings',
    '/wallet/./x/..',
    '/shop/a b',
    '\\shop\\x',
    '',
    'shop/x',
    // No /chat routes exist since the Activity + chat merge (2026-09-27).
    '/chat/updates',
    '/chat/support',
  ])('refuses %s', (path) => {
    expect(isCampaignCtaPathAllowed(path)).toBe(false);
  });
});

describe('campaignUpdateFieldsError', () => {
  it('leaves an existing push-only campaign alone', () => {
    expect(
      campaignUpdateFieldsError({ channels: ['push'], copy: EN }, NOW),
    ).toBeNull();
  });

  it('requires a category with the inbox channel', () => {
    expect(
      campaignUpdateFieldsError({ channels: ['inbox'], copy: EN }, NOW)?.code,
    ).toBe('CATEGORY_REQUIRED');
  });

  it('requires an expiry for promotional', () => {
    expect(
      campaignUpdateFieldsError(
        { channels: ['inbox'], category: 'promotional', copy: EN },
        NOW,
      )?.code,
    ).toBe('EXPIRY_REQUIRED');
  });

  it('refuses an expiry in the past or more than 90 days out', () => {
    for (const expires_at of [
      new Date(NOW.getTime() - 1),
      new Date(NOW.getTime() + 91 * DAY),
    ]) {
      expect(
        campaignUpdateFieldsError(
          { channels: ['inbox'], category: 'service', copy: EN, expires_at },
          NOW,
        )?.code,
      ).toBe('EXPIRY_OUT_OF_RANGE');
    }
  });

  it('counts the 90 days from a future schedule, not from now', () => {
    const scheduled_at = new Date(NOW.getTime() + 30 * DAY);
    expect(
      campaignUpdateFieldsError(
        {
          channels: ['inbox'],
          category: 'service',
          copy: EN,
          scheduled_at,
          expires_at: new Date(NOW.getTime() + 100 * DAY),
        },
        NOW,
      ),
    ).toBeNull();
    expect(
      campaignUpdateFieldsError(
        {
          channels: ['inbox'],
          category: 'service',
          copy: EN,
          scheduled_at,
          expires_at: new Date(NOW.getTime() + 10 * DAY),
        },
        NOW,
      )?.code,
    ).toBe('EXPIRY_OUT_OF_RANGE');
  });

  it('refuses a button label without a path', () => {
    expect(
      campaignUpdateFieldsError(
        {
          channels: ['inbox'],
          category: 'service',
          copy: { en: { ...EN.en, cta_label: 'Shop now' } },
        },
        NOW,
      )?.code,
    ).toBe('CTA_PATH_REQUIRED');
  });

  it('refuses an inbox path outside the allowlist', () => {
    expect(
      campaignUpdateFieldsError(
        {
          channels: ['inbox'],
          category: 'service',
          path: '/settings',
          copy: { en: { ...EN.en, cta_label: 'Open' } },
        },
        NOW,
      )?.code,
    ).toBe('CTA_PATH_NOT_ALLOWED');
  });

  it('needs a button label in every written locale when an inbox path is set', () => {
    expect(
      campaignUpdateFieldsError(
        {
          channels: ['inbox'],
          category: 'service',
          path: '/wallet',
          copy: {
            en: { ...EN.en, cta_label: 'Open wallet' },
            th: { title: 'ข่าว', body: 'ดูเลย' },
          },
        },
        NOW,
      )?.code,
    ).toBe('CTA_LABEL_REQUIRED');
  });

  it('accepts a complete service update', () => {
    expect(
      campaignUpdateFieldsError(
        {
          channels: ['inbox', 'push'],
          category: 'service',
          path: '/wallet',
          expires_at: new Date(NOW.getTime() + 5 * DAY),
          copy: { en: { ...EN.en, cta_label: 'Open wallet' } },
        },
        NOW,
      ),
    ).toBeNull();
  });
});

// Since D5 (#4232) every campaign that can still send needs a second admin,
// pinned in notification-campaign.service.spec.ts. The earlier rule answers
// only for a campaign that left draft before D5 (review round 1, M1).
describe('campaignRequiredApprovalBeforeD5', () => {
  it('covered promotional campaigns and in-app copy with a claim', () => {
    expect(
      campaignRequiredApprovalBeforeD5({
        channels: ['inbox'],
        category: 'promotional',
        copy: EN,
      }),
    ).toBe(true);
    expect(
      campaignRequiredApprovalBeforeD5({
        channels: ['push'],
        category: 'promotional',
        copy: EN,
      }),
    ).toBe(true);
    expect(
      campaignRequiredApprovalBeforeD5({
        channels: ['inbox'],
        category: 'service',
        copy: { en: { title: 'Earn up to 12% back', body: 'Now' } },
      }),
    ).toBe(true);
    expect(
      campaignRequiredApprovalBeforeD5({
        channels: ['inbox'],
        category: 'service',
        copy: { en: { title: 'New shops', body: 'บาท' } },
      }),
    ).toBe(true);
  });

  it('did not cover push-only or email-only campaigns, claims included', () => {
    expect(
      campaignRequiredApprovalBeforeD5({
        channels: ['push', 'email'],
        copy: { en: { title: 'Earn 12% back', body: 'Now' } },
      }),
    ).toBe(false);
    expect(
      campaignRequiredApprovalBeforeD5({
        channels: ['inbox'],
        category: 'service',
        copy: EN,
      }),
    ).toBe(false);
    expect(campaignRequiredApprovalBeforeD5({ channels: undefined })).toBe(
      false,
    );
  });
});

describe('approval rules', () => {
  const CONTENT = {
    market: 'TH',
    channels: ['inbox', 'push'],
    category: 'promotional',
    path: '/shop/lazada',
    expires_at: new Date('2026-10-01T00:00:00.000Z'),
    audience: { markets: ['TH'] },
    copy: {
      en: { title: 'Earn 5% back', body: 'This week', cta_label: 'Shop' },
      th: { title: 'รับเงินคืน 5%', body: 'สัปดาห์นี้', cta_label: 'ช้อป' },
    },
  };
  const approvedFor = (content: Record<string, unknown>) => ({
    approved_content_hash: campaignApprovalHash(content),
  });

  it('accepts only an approver who is neither the author nor the last editor', () => {
    expect(
      hasValidApproval({ ...CONTENT, created_by: 'a1', updated_by: 'a1' }),
    ).toBe(false);
    expect(
      hasValidApproval({
        ...CONTENT,
        ...approvedFor(CONTENT),
        created_by: 'a1',
        updated_by: 'a1',
        approved_by: 'a1',
      }),
    ).toBe(false);
    expect(
      hasValidApproval({
        ...CONTENT,
        ...approvedFor(CONTENT),
        created_by: 'a1',
        updated_by: 'a2',
        approved_by: 'a2',
      }),
    ).toBe(false);
    expect(
      hasValidApproval({
        ...CONTENT,
        ...approvedFor(CONTENT),
        created_by: 'a1',
        updated_by: 'a1',
        approved_by: 'a2',
      }),
    ).toBe(true);
  });

  // MEDIUM 5: an approval is pinned to the content hash it was given, so
  // copy that changed after sign-off (an edit racing a send, or one landing
  // between an approver's read and write) never rides the old approval.
  it('rejects an approval that carries no content hash (fail closed)', () => {
    expect(
      hasValidApproval({
        ...CONTENT,
        created_by: 'a1',
        updated_by: 'a1',
        approved_by: 'a2',
      }),
    ).toBe(false);
  });

  it.each([
    ['copy', { copy: { en: { title: 'Earn 50% back', body: 'This week' } } }],
    ['button path', { path: '/shop/shopee' }],
    ['expiry', { expires_at: new Date('2026-10-30T00:00:00.000Z') }],
    ['channels', { channels: ['inbox'] }],
    ['category', { category: 'service' }],
    ['audience', { audience: { markets: ['VN'] } }],
    ['market', { market: 'VN' }],
  ])(
    'voids the approval when the %s changed after sign-off',
    (_what, change) => {
      expect(
        hasValidApproval({
          ...CONTENT,
          ...change,
          ...approvedFor(CONTENT),
          created_by: 'a1',
          updated_by: 'a1',
          approved_by: 'a2',
        }),
      ).toBe(false);
    },
  );

  it('hashes content, not key or list order', () => {
    const reordered = {
      copy: { th: CONTENT.copy.th, en: CONTENT.copy.en },
      audience: { markets: ['TH'] },
      expires_at: new Date(CONTENT.expires_at.getTime()),
      path: '/shop/lazada',
      category: 'promotional',
      channels: ['push', 'inbox'],
      market: 'TH',
    };
    expect(campaignApprovalHash(reordered)).toBe(campaignApprovalHash(CONTENT));
    expect(campaignApprovalHash(CONTENT)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('updatesFocusPath', () => {
  it('lands a push tap on the update card, not the destination', () => {
    expect(updatesFocusPath('abc')).toBe('/wallet/updates?focus=abc');
    expect(isCampaignCtaPathAllowed(updatesFocusPath('abc'))).toBe(true);
  });
});

describe('toCampaignUpdateItem', () => {
  const campaignId = new Types.ObjectId();
  const deliveredAt = new Date(NOW.getTime() - DAY);
  const base = {
    _id: campaignId,
    status: 'sent',
    channels: ['inbox'],
    category: 'promotional',
    path: '/wallet',
    copy: {
      en: { title: 'EN title', body: 'EN body', cta_label: 'Open' },
      th: { title: 'TH title', body: 'TH body', cta_label: 'เปิด' },
    },
  };

  const render = (overrides: Record<string, unknown>, extra = {}) =>
    toCampaignUpdateItem({
      campaign: { ...base, ...overrides } as never,
      deliveredAt,
      readThrough: null,
      locale: 'th',
      now: NOW,
      ...extra,
    });

  it('resolves copy and the button server-side', () => {
    expect(render({})).toEqual({
      id: String(campaignId),
      category: 'promotional',
      title: 'TH title',
      body: 'TH body',
      cta: { label: 'เปิด', path: '/wallet' },
      sent_at: deliveredAt.toISOString(),
      expires_at: null,
      state: 'active',
      unread: true,
    });
  });

  it('falls back to English whole-message', () => {
    expect(render({ copy: { en: base.copy.en } })).toMatchObject({
      title: 'EN title',
      body: 'EN body',
      cta: { label: 'Open', path: '/wallet' },
    });
  });

  it('hides cancelled, draft and retracted campaigns', () => {
    expect(render({ status: 'cancelled' })).toBeNull();
    expect(render({ status: 'draft' })).toBeNull();
    expect(render({ retracted_at: new Date() })).toBeNull();
  });

  it('shows a sending campaign', () => {
    expect(render({ status: 'sending' })).not.toBeNull();
  });

  it('dims an expired update for 7 days, then hides it', () => {
    const expired = render({ expires_at: new Date(NOW.getTime() - DAY) });
    expect(expired).toMatchObject({ state: 'expired', cta: null });
    expect(
      render({ expires_at: new Date(NOW.getTime() - 7 * DAY - 1) }),
    ).toBeNull();
  });

  it('drops a button whose path no longer passes the allowlist', () => {
    expect(render({ path: '/settings' })).toMatchObject({ cta: null });
  });

  it('marks items at or before the read cursor as read', () => {
    expect(render({}, { readThrough: deliveredAt })?.unread).toBe(false);
    expect(
      render({}, { readThrough: new Date(deliveredAt.getTime() - 1) })?.unread,
    ).toBe(true);
  });
});

describe('updates cursor', () => {
  it('round-trips and stays within 64 characters', () => {
    const id = new Types.ObjectId();
    const at = new Date('2026-09-27T01:02:03.456Z');
    const cursor = encodeUpdatesCursor(at, id);
    expect(cursor.length).toBeLessThanOrEqual(64);
    const decoded = decodeUpdatesCursor(cursor);
    expect(decoded?.createdAt.toISOString()).toBe(at.toISOString());
    expect(String(decoded?.id)).toBe(String(id));
  });

  it.each([
    '',
    'abc',
    'x'.repeat(65),
    Buffer.from('1:zz').toString('base64url'),
  ])('rejects a malformed cursor %p', (cursor) => {
    expect(decodeUpdatesCursor(cursor)).toBeNull();
  });
});
