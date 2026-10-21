import { readFileSync } from 'node:fs';
import path from 'node:path';

import sharp from 'sharp';

import {
  genericCard,
  inviteImageCard,
  questCard,
  shopCard,
  type ShareCard,
} from './share-card';
import { escapeMarkup } from './share-escape';
import { ensureShareFonts } from './share-og-font';
import {
  OG_IMAGE_HEIGHT,
  OG_IMAGE_WIDTH,
  ogImageSvg,
  ogImageVersion,
  renderOgPng,
} from './share-og-image';

const NOW = new Date('2026-10-18T03:00:00.000Z');
const QUEST: ShareCard = questCard(
  {
    _id: '6716f0a1b2c3d4e5f6a7b8c9',
    end_date: new Date('2026-10-31T16:59:00.000Z'),
    rewards: [
      { rank: 1, reward: 1500, currency: 'THB' },
      { rank: 2, reward: 1000, currency: 'THB' },
    ],
  },
  NOW,
);
const SHOP: ShareCard = shopCard({
  _id: '6716f0a1b2c3d4e5f6a7b8ca',
  offer_name: 'Shopee',
  commission_store: '7',
});

describe('escapeMarkup', () => {
  it('given markup characters > then all five are entities', () => {
    expect(escapeMarkup(`<a href="x" title='y'>&</a>`)).toBe(
      '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;',
    );
  });

  it('given characters XML forbids > then they are dropped, Thai and emoji kept', () => {
    expect(escapeMarkup('ร้าน\u0000\u0007A\u001b\u0085￾\uD800B 😀\tC')).toBe(
      'ร้านAB 😀\tC',
    );
  });
});

describe('ensureShareFonts', () => {
  it('given the bundled fonts > then fontconfig is pointed at them and only them', () => {
    expect(ensureShareFonts()).toBe(true);
    const file = process.env.FONTCONFIG_FILE ?? '';
    const xml = readFileSync(file, 'utf8');
    const fontDir = path.resolve(__dirname, '../../assets/fonts');
    expect(xml).toContain(`<dir>${fontDir}</dir>`);
    expect(xml.match(/<dir>/g)).toHaveLength(1);
    expect(process.env.PANGOCAIRO_BACKEND).toBe('fontconfig');
    expect(() =>
      readFileSync(path.join(fontDir, 'Anuphan-Bold.ttf')),
    ).not.toThrow();
  });
});

describe('ogImageSvg', () => {
  it('given a shop name carrying markup > then the SVG holds it as text and still renders', async () => {
    const svg = ogImageSvg(
      shopCard({
        _id: '6716f0a1b2c3d4e5f6a7b8ca',
        offer_name: '<script>alert(1)</script>\u0000',
        commission_store: '5',
      }),
    );
    expect(svg).not.toContain('<script');
    expect(svg).toContain('&lt;script&gt;alert(1)&lt;/scr…');
    const meta = await sharp(await renderOgPng(svg)).metadata();
    expect(meta.width).toBe(OG_IMAGE_WIDTH);
  });

  it('given the quest > then the ladder and the Bangkok end date are drawn in Thai', () => {
    const svg = ogImageSvg(QUEST);
    expect(svg).toContain('อันดับ 1');
    expect(svg).toContain('฿1,500');
    expect(svg).toContain('รอบนี้ปิด 31 ต.ค.');
    expect(svg).toContain('font-family="Anuphan"');
  });

  it('given a prize with satang > then the whole-baht prize is cut, never rounded up (#3106)', () => {
    const svg = ogImageSvg(
      questCard(
        {
          _id: '6716f0a1b2c3d4e5f6a7b8c9',
          end_date: new Date('2026-10-31T16:59:00.000Z'),
          rewards: [{ rank: 1, reward: 999.99, currency: 'THB' }],
        },
        NOW,
      ),
    );
    expect(svg).toContain('฿999<');
    expect(svg).not.toContain('฿1,000');
  });

  it('given a logo > then it is embedded as a PNG data URI and nothing else is referenced', () => {
    const svg = ogImageSvg(SHOP, Buffer.from('png-bytes'));
    expect(svg).toContain(
      `href="data:image/png;base64,${Buffer.from('png-bytes').toString('base64')}"`,
    );
    expect(svg).not.toMatch(/href="(?!data:image\/png;base64,)/);
  });
});

describe('renderOgPng', () => {
  it.each([
    ['quest', QUEST],
    ['shop', SHOP],
    ['invite', inviteImageCard()],
    ['generic', genericCard()],
  ])('given the %s card > then it is a 1200×630 PNG', async (_kind, card) => {
    const png = await renderOgPng(ogImageSvg(card));
    const meta = await sharp(png).metadata();
    expect(meta).toMatchObject({
      format: 'png',
      width: OG_IMAGE_WIDTH,
      height: OG_IMAGE_HEIGHT,
    });
  });
});

describe('ogImageVersion', () => {
  it('given the same content > then the same version; given new content > then a new one', () => {
    const again = shopCard({
      _id: '6716f0a1b2c3d4e5f6a7b8ca',
      offer_name: 'Shopee',
      commission_store: '7',
    });
    const richer = shopCard({
      _id: '6716f0a1b2c3d4e5f6a7b8ca',
      offer_name: 'Shopee',
      commission_store: '8',
    });
    expect(ogImageVersion(again)).toBe(ogImageVersion(SHOP));
    expect(ogImageVersion(richer)).not.toBe(ogImageVersion(SHOP));
    expect(ogImageVersion(genericCard())).toMatch(/^[0-9a-f]{16}$/);
  });
});
