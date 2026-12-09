import { createHash } from 'node:crypto';

import {
  genericCard,
  inviteCard,
  questCard,
  shopCard,
  type ShareCard,
} from './share-card';
import {
  SHARE_PAGE_CSP,
  sharePage,
  sharePageHtml,
  sharePageJson,
} from './share-page';

const APP = 'https://app.example.test';
const QUEST_ID = '6716f0a1b2c3d4e5f6a7b8c9';
const OFFER_ID = '6716f0a1b2c3d4e5f6a7b8ca';
const NOW = new Date('2026-10-18T03:00:00.000Z');
const XSS = '"><script>alert(1)</script><img src=x onerror=alert(2)>';

function quest(overrides: Record<string, unknown> = {}): ShareCard {
  return questCard(
    {
      _id: QUEST_ID,
      end_date: new Date('2026-10-31T16:59:00.000Z'),
      rewards: [{ rank: 1, reward: 1500, currency: 'THB' }],
      ...overrides,
    },
    NOW,
  );
}

function metaContent(html: string, key: string): string | undefined {
  const match = new RegExp(
    `<meta (?:property|name)="${key}" content="([^"]*)">`,
  ).exec(html);
  return match?.[1];
}

describe('sharePage URLs', () => {
  it('given a quest and a ref > then the link, image and app route all line up and the ref is kept', () => {
    const page = sharePage(quest(), APP, 'K7M2QX');
    expect(page.url).toBe(`${APP}/q/${QUEST_ID}?ref=K7M2QX`);
    expect(page.image).toMatch(
      new RegExp(`^${APP}/share/og/q/${QUEST_ID}\\.png\\?v=[0-9a-f]{16}$`),
    );
    expect(page.redirect).toBe(`${APP}/quest/${QUEST_ID}?ref=K7M2QX`);
  });

  it('given a shop without a ref > then it goes to the shop page with no query', () => {
    const page = sharePage(
      shopCard({ _id: OFFER_ID, offer_name: 'Shopee' }),
      APP,
      '',
    );
    expect(page.url).toBe(`${APP}/s/${OFFER_ID}`);
    expect(page.redirect).toBe(`${APP}/shop/${OFFER_ID}`);
    expect(page.image).toMatch(/\/share\/og\/s\/[0-9a-f]{24}\.png\?v=/);
  });

  it('given an invite > then the code itself is the ref and the image is the shared one', () => {
    const page = sharePage(inviteCard('k7m2qx'), APP, 'ZZZZZZ');
    expect(page.url).toBe(`${APP}/i/K7M2QX`);
    expect(page.redirect).toBe(`${APP}/?ref=K7M2QX`);
    expect(page.image).toMatch(/\/share\/og\/i\.png\?v=/);
  });

  it('given an unknown id > then the generic card sends the person home, ref kept', () => {
    const page = sharePage(genericCard(), APP, 'K7M2QX');
    expect(page.url).toBe(`${APP}/`);
    expect(page.redirect).toBe(`${APP}/?ref=K7M2QX`);
    expect(page.image).toMatch(/\/share\/og\/generic\.png\?v=/);
  });

  it('given a changed prize > then the image URL changes, so no chat app shows the old one', () => {
    const before = sharePage(quest(), APP, '').image;
    const after = sharePage(
      quest({ rewards: [{ rank: 1, reward: 2000, currency: 'THB' }] }),
      APP,
      '',
    ).image;
    expect(after).not.toBe(before);
    expect(sharePage(quest(), APP, 'K7M2QX').image).toBe(before);
  });
});

describe('sharePageHtml', () => {
  it('given a quest > then it carries every tag a link preview reads, plus the redirect', () => {
    const html = sharePageHtml(sharePage(quest(), APP, 'K7M2QX'));

    expect(metaContent(html, 'og:title')).toBe(
      'GoGoQuest · Shop &amp; Get Bonus',
    );
    expect(metaContent(html, 'og:description')).toBe(
      'Shop 1 baht = 1 point · the winner gets 1,500 baht · Round ends 31 Oct',
    );
    expect(metaContent(html, 'og:url')).toBe(`${APP}/q/${QUEST_ID}?ref=K7M2QX`);
    expect(metaContent(html, 'og:image')).toMatch(/\.png\?v=/);
    expect(metaContent(html, 'og:image:width')).toBe('1200');
    expect(metaContent(html, 'og:image:height')).toBe('630');
    expect(metaContent(html, 'twitter:card')).toBe('summary_large_image');
    expect(html).not.toContain('rel="canonical"');
    expect(html).toContain(
      `<meta http-equiv="refresh" content="0;url=${APP}/quest/${QUEST_ID}?ref=K7M2QX">`,
    );
    expect(html).toContain(
      `<a id="next" href="${APP}/quest/${QUEST_ID}?ref=K7M2QX">`,
    );
    expect(html).toContain('<meta name="robots" content="noindex">');
  });

  it('given a shop name carrying markup > then it is text everywhere and the only script is ours', () => {
    const html = sharePageHtml(
      sharePage(shopCard({ _id: OFFER_ID, offer_name: XSS }), APP, ''),
    );
    expect(html).not.toContain('<script>alert');
    expect(html).not.toContain('<img');
    expect(html).toContain('&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html.match(/<script\b[^>]*>/gi)).toHaveLength(1);
    expect(html.match(/<meta /g)?.length).toBe(
      html.match(/<meta [^>]*>/g)?.length,
    );
  });

  it('given a sponsor quest line carrying markup > then it is escaped in the title and description', () => {
    const html = sharePageHtml(
      sharePage(
        quest({ quest_type: 'sponsor', description_en: '<script>x</script>' }),
        APP,
        '',
      ),
    );
    expect(html).not.toContain('<script>x');
    expect(html).toContain('<title>GoGoQuest · &lt;script&gt;x&lt;/script&gt;');
  });

  // A canonical tells search engines "this page is that one"; noindex says
  // "leave this page out". An unknown id's page used to name the app home as
  // its canonical, so the two contradicted each other about the home page.
  it('given an unknown id > then the page stays out of search and names no canonical', () => {
    const html = sharePageHtml(sharePage(genericCard(), APP, 'K7M2QX'));
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).not.toContain('rel="canonical"');
    expect(metaContent(html, 'og:url')).toBe(`${APP}/`);
  });

  it('given the page > then the CSP allows exactly its one inline script', () => {
    const html = sharePageHtml(sharePage(genericCard(), APP, ''));
    const script = /<script\b[^>]*>([^<]*)<\/script>/i.exec(html)?.[1] ?? '';
    const hash = createHash('sha256').update(script).digest('base64');
    expect(SHARE_PAGE_CSP).toContain(`script-src 'sha256-${hash}'`);
    expect(SHARE_PAGE_CSP).toContain("default-src 'none'");
    expect(SHARE_PAGE_CSP).not.toContain('unsafe-inline');
  });
});

describe('sharePageJson', () => {
  it('given each kind > then the data names only card fields, never a member', () => {
    const cards: ShareCard[] = [
      quest(),
      shopCard({
        _id: OFFER_ID,
        offer_name: 'Shopee',
        commission_store: '5',
        logo_desktop: 'https://media.gogocash.co/x.png',
      }),
      inviteCard('K7M2QX'),
      genericCard(),
    ];
    const bodies = cards.map((card) => sharePageJson(sharePage(card, APP, '')));

    expect(bodies.map((body) => body.kind)).toEqual([
      'quest',
      'shop',
      'invite',
      'generic',
    ]);
    for (const body of bodies) {
      expect(Object.keys(body)).toEqual(
        expect.arrayContaining([
          'title',
          'description',
          'url',
          'image',
          'redirect',
        ]),
      );
    }
    expect(bodies[0].quest).toEqual({
      id: QUEST_ID,
      quest_type: 'ggq',
      ends_at: '2026-10-31T16:59:00.000Z',
      ended: false,
      prize_bands: [{ from: 1, to: 1, amount: 1500, currency: 'THB' }],
    });
    expect(bodies[1].shop).toEqual({
      id: OFFER_ID,
      name: 'Shopee',
      cashback: '5%',
      logo: 'https://media.gogocash.co/x.png',
    });
    expect(bodies[2].invite).toEqual({ code: 'K7M2QX' });
  });
});
