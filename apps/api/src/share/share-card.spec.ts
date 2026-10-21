import { PUBLIC_OFFER_DETAIL_FIELDS } from 'src/offer/public-offer-fields';
import { PUBLIC_QUEST_FIELDS } from 'src/point/quest-public-fields';

import {
  SHARE_OFFER_FIELDS,
  SHARE_QUEST_FIELDS,
  clipText,
  inviteCard,
  inviteCode,
  prizeBands,
  questCard,
  shareRef,
  shopCard,
} from './share-card';

const QUEST_ID = '6716f0a1b2c3d4e5f6a7b8c9';
const OFFER_ID = '6716f0a1b2c3d4e5f6a7b8ca';
const NOW = new Date('2026-10-18T03:00:00.000Z');

const LADDER = [
  { rank: 1, reward: 1500, currency: 'THB' },
  { rank: 2, reward: 1000, currency: 'THB' },
  { rank: 3, reward: 700, currency: 'THB' },
  { rank: 4, reward: 400, currency: 'THB' },
  { rank: 5, reward: 400, currency: 'THB' },
  ...[6, 7, 8, 9, 10].map((rank) => ({ rank, reward: 200, currency: 'THB' })),
];

function ggq(overrides: Record<string, unknown> = {}) {
  return {
    _id: QUEST_ID,
    start_date: new Date('2026-09-30T17:01:00.000Z'),
    // 23:59 on 31 Oct in Bangkok.
    end_date: new Date('2026-10-31T16:59:00.000Z'),
    rewards: LADDER,
    ...overrides,
  };
}

describe('share card allowlists', () => {
  it('given the quest fields > then every one is already public on the quest reads', () => {
    for (const field of SHARE_QUEST_FIELDS) {
      expect(PUBLIC_QUEST_FIELDS).toContain(field);
    }
  });

  it('given the shop fields > then every one is already public on GET /offer/:id', () => {
    for (const field of SHARE_OFFER_FIELDS) {
      expect(PUBLIC_OFFER_DETAIL_FIELDS).toContain(field);
    }
  });

  it('given either list > then it never names the operator label or anything about a member', () => {
    const named = [...SHARE_QUEST_FIELDS, ...SHARE_OFFER_FIELDS].join(' ');
    expect(named).not.toMatch(
      /\bname\b|user|member|email|phone|referr|winner|participant/i,
    );
  });
});

describe('questCard', () => {
  it('given the monthly quest > then the preview reads the prize and the round end, never a countdown', () => {
    const card = questCard(ggq(), NOW);

    expect(card).toMatchObject({
      kind: 'quest',
      id: QUEST_ID,
      title: 'GoGoQuest · Shop & Get Bonus',
      description:
        'Shop 1 baht = 1 point · top 10 win up to 1,500 baht · Round ends 31 Oct',
      endsAt: '2026-10-31T16:59:00.000Z',
      ended: false,
    });
    expect(card.description).not.toMatch(/days? left/i);
  });

  it('given a prize with satang > then the whole-baht prize is cut, never rounded up (#3106)', () => {
    const card = questCard(
      ggq({ rewards: [{ rank: 1, reward: 1499.99, currency: 'THB' }] }),
      NOW,
    );
    expect(card.description).toContain('the winner gets 1,499 baht');
  });

  it('given an end just after midnight in Bangkok > then the date is the Bangkok date', () => {
    const card = questCard(
      ggq({ end_date: new Date('2026-10-31T17:30:00.000Z') }),
      NOW,
    );
    expect(card.description).toMatch(/Round ends 1 Nov$/);
  });

  it('given a finished round > then it says it ended', () => {
    const card = questCard(ggq(), new Date('2026-11-02T00:00:00.000Z'));
    expect(card).toMatchObject({ ended: true });
    expect(card.description).toMatch(/Round ended 31 Oct$/);
  });

  it('given no prizes and no end > then it keeps only the house line', () => {
    const card = questCard(ggq({ rewards: [], end_date: null }), NOW);
    expect(card.description).toBe('Shop 1 baht = 1 point');
  });

  it('given a sponsor quest > then its own public line leads, clipped', () => {
    const card = questCard(
      ggq({
        quest_type: 'sponsor',
        description_en: 'Spend at Brand X and climb the board '.repeat(4),
        description_th: 'ช้อปแบรนด์เอ็กซ์ ลุ้นรางวัล',
      }),
      NOW,
    );
    expect(card.kind).toBe('quest');
    expect(card.title.startsWith('GoGoQuest · Spend at Brand X')).toBe(true);
    expect(card.title.endsWith('…')).toBe(true);
    if (card.kind !== 'quest') throw new Error('expected a quest card');
    expect(card.headlineTh).toBe('ช้อปแบรนด์เอ็กซ์ ลุ้นรางวัล');
  });

  it('given a monthly quest with descriptions > then the house copy is used', () => {
    const card = questCard(
      ggq({ description_en: 'Internal-ish copy', description_th: 'x' }),
      NOW,
    );
    expect(card.title).toBe('GoGoQuest · Shop & Get Bonus');
  });

  it('given no row or a malformed id > then it is the generic card', () => {
    expect(questCard(null, NOW).kind).toBe('generic');
    expect(questCard(ggq({ _id: 'aaaaaaaaaaaa' }), NOW).kind).toBe('generic');
  });
});

describe('prizeBands', () => {
  it('given per-rank rewards > then equal neighbours collapse into the ladder the Quest page shows', () => {
    expect(prizeBands(LADDER)).toEqual([
      { from: 1, to: 1, amount: 1500, currency: 'THB' },
      { from: 2, to: 2, amount: 1000, currency: 'THB' },
      { from: 3, to: 3, amount: 700, currency: 'THB' },
      { from: 4, to: 5, amount: 400, currency: 'THB' },
      { from: 6, to: 10, amount: 200, currency: 'THB' },
    ]);
  });

  it('given junk rows and extra fields > then only rank, reward and currency are read', () => {
    const bands = prizeBands([
      null,
      'x',
      { rank: 0, reward: 10 },
      { rank: 2, reward: -5 },
      { rank: 1.5, reward: 10 },
      { rank: 1, reward: 500, currency: 'thb', winner_email: 'a@b.test' },
      { rank: 1, reward: 9999 },
    ]);
    expect(bands).toEqual([{ from: 1, to: 1, amount: 500, currency: 'THB' }]);
    expect(JSON.stringify(bands)).not.toContain('a@b.test');
  });

  it('given a gap in ranks > then the bands do not bridge it', () => {
    expect(
      prizeBands([
        { rank: 1, reward: 100 },
        { rank: 3, reward: 100 },
      ]),
    ).toHaveLength(2);
  });
});

describe('shopCard', () => {
  it('given a live offer > then it shows the display name, logo and the live customer rate', () => {
    const card = shopCard({
      _id: OFFER_ID,
      offer_name: 'shopee_th',
      offer_name_display: 'Shopee',
      commission_store: '7',
      logo_desktop: 'https://media.gogocash.co/brands/shopee.png',
    });
    expect(card).toEqual({
      kind: 'shop',
      id: OFFER_ID,
      name: 'Shopee',
      cashback: '7%',
      logoUrl: 'https://media.gogocash.co/brands/shopee.png',
      title: 'Shopee · up to 7% cashback | GoGoCash',
      description:
        'Shop Shopee through GoGoCash and get up to 7% cashback on your order.',
    });
  });

  it('#3129 > given only partner commissions > then the card shows no figure, never partner x 70%', () => {
    const card = shopCard({
      _id: OFFER_ID,
      offer_name: 'Lazada',
      commissions: [{ rate: '10%' }],
    });
    expect(card).toMatchObject({
      kind: 'shop',
      cashback: '',
      title: 'Lazada | GoGoCash',
      description:
        'Shop Lazada through GoGoCash and get cashback on your order.',
    });
    expect(JSON.stringify(card)).not.toMatch(/7%|10%/);
  });

  it('#3129 > given member product-type rows > then the card shows the highest member row', () => {
    const card = shopCard({
      _id: OFFER_ID,
      offer_name: 'Lazada',
      commission_store: 0,
      commissions: [{ rate: '13.37%' }],
      product_type: [
        { name: 'Electronics', pay_in: 'cashback', commission_info: '4.44' },
        { name: 'Fashion', pay_in: 'cashback', commission_info: '6.66' },
      ],
    });
    expect(card).toMatchObject({
      cashback: '6.66%',
      title: 'Lazada · up to 6.66% cashback | GoGoCash',
    });
  });

  it('#3129 > the card reads the member fields, not the partner terms', () => {
    expect(SHARE_OFFER_FIELDS).toContain('commission_store');
    expect(SHARE_OFFER_FIELDS).toContain('product_type');
    expect(SHARE_OFFER_FIELDS).not.toContain('commissions');
  });

  it('given no usable rate > then it promises cashback without a number', () => {
    const card = shopCard({ _id: OFFER_ID, offer_name: 'Lazada' });
    expect(card).toMatchObject({ cashback: '', title: 'Lazada | GoGoCash' });
  });

  it('given no offer, no name or a malformed id > then it is the generic card', () => {
    expect(shopCard(null).kind).toBe('generic');
    expect(shopCard({ _id: OFFER_ID, offer_name: '  ' }).kind).toBe('generic');
    expect(shopCard({ _id: 'nope', offer_name: 'X' }).kind).toBe('generic');
  });
});

describe('invite codes', () => {
  it('given a well-formed code in any case or with look-alikes > then it is the stored shape', () => {
    expect(inviteCode('k7m2qx')).toBe('K7M2QX');
    expect(inviteCode('K7M-2QO')).toBe('K7M2Q0');
    expect(inviteCode('k7m2qo')).toBe('K7M2Q0');
  });

  it('given the wrong length or a letter Crockford leaves out > then it is not a code', () => {
    expect(inviteCode('K7M2Q')).toBe('');
    expect(inviteCode('K7M2QXX')).toBe('');
    expect(inviteCode('K7M2QU')).toBe('');
    expect(inviteCode(undefined)).toBe('');
  });

  it('given a code > then the card is the same for everyone and names nobody', () => {
    const card = inviteCard('k7m2qx');
    expect(card).toMatchObject({
      kind: 'invite',
      code: 'K7M2QX',
      title: 'A friend invited you to GoGoCash',
    });
    expect(card.description).toMatch(/full cashback/);
    // The normaliser alone would read this as the code SCR1PT.
    expect(inviteCard('<script>').kind).toBe('generic');
  });
});

describe('shareRef', () => {
  it('given a code or a member link id > then it is carried in the funnel shape', () => {
    expect(shareRef(' k7m2qx ')).toBe('K7M2QX');
    expect(shareRef('507F1F77BCF86CD799439011')).toBe(
      '507f1f77bcf86cd799439011',
    );
    expect(shareRef(['k7m2qx', 'ZZZZZZ'])).toBe('K7M2QX');
  });

  it('given anything else > then it is dropped', () => {
    expect(shareRef('"><script>')).toBe('');
    expect(shareRef('<script>')).toBe('');
    expect(shareRef('K7M 2QX')).toBe('');
    expect(shareRef('ABC')).toBe('');
    expect(shareRef(undefined)).toBe('');
    expect(shareRef({ $ne: '' })).toBe('');
  });
});

describe('clipText', () => {
  it('given Thai text > then a cut never strands a tone mark', () => {
    const clipped = clipText('ช้อปแล้วได้เงินคืน', 4);
    expect(clipped).toBe('ช้อป…');
  });
});
