import { createHash } from 'node:crypto';

import sharp from 'sharp';

import {
  clipText,
  textClusters,
  type PrizeBand,
  type ShareCard,
} from './share-card';
import { escapeMarkup } from './share-escape';
import { SHARE_FONT_FAMILY } from './share-og-font';
import { cutMoney2 } from 'src/withdraw/cut-money';

/** Open Graph's large-card size; LINE, Messenger and X all crop to it. */
export const OG_IMAGE_WIDTH = 1200;
export const OG_IMAGE_HEIGHT = 630;
/** Edge of the square a shop logo is fitted into before it is embedded. */
export const OG_LOGO_SIZE = 200;

const WHITE = '#FFFFFF';
const GOLD = '#FFD666';
const DEEP = '#004D3B';
const BANGKOK = 'Asia/Bangkok';
const MAX_LADDER_ROWS = 5;

function initial(name: string): string {
  return (textClusters(name)[0] ?? '').toUpperCase();
}

/**
 * Everything an image is drawn from, and nothing else. Its hash is the image's
 * version: it keys the in-memory PNG cache and the `?v=` on `og:image`, so a
 * changed prize or cashback gets a new URL that no chat app has cached yet.
 */
function imageFacts(card: ShareCard): Record<string, unknown> {
  switch (card.kind) {
    case 'quest':
      return {
        kind: card.kind,
        headlineTh: card.headlineTh,
        bands: card.bands,
        endsAt: card.endsAt,
        ended: card.ended,
      };
    case 'shop':
      return {
        kind: card.kind,
        name: card.name,
        cashback: card.cashback,
        logoUrl: card.logoUrl,
      };
    default:
      return { kind: card.kind };
  }
}

export function ogImageVersion(card: ShareCard): string {
  return createHash('sha256')
    .update(JSON.stringify(imageFacts(card)))
    .digest('hex')
    .slice(0, 16);
}

function text(
  x: number,
  y: number,
  value: string,
  options: {
    size: number;
    bold?: boolean;
    fill?: string;
    opacity?: number;
    anchor?: 'start' | 'end' | 'middle';
  },
): string {
  const attrs = [
    `x="${x}"`,
    `y="${y}"`,
    `font-family="${SHARE_FONT_FAMILY}"`,
    `font-size="${options.size}"`,
    `font-weight="${options.bold ? 700 : 400}"`,
    `fill="${options.fill ?? WHITE}"`,
  ];
  if (options.opacity != null) attrs.push(`fill-opacity="${options.opacity}"`);
  if (options.anchor) attrs.push(`text-anchor="${options.anchor}"`);
  return `<text ${attrs.join(' ')}>${escapeMarkup(value)}</text>`;
}

/** The green band, its soft circles and the GoGoCash wordmark. */
function frame(body: string): string {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_IMAGE_WIDTH}" height="${OG_IMAGE_HEIGHT}" viewBox="0 0 ${OG_IMAGE_WIDTH} ${OG_IMAGE_HEIGHT}">`,
    '<defs>',
    '<linearGradient id="band" x1="0" y1="0" x2="1" y2="1">',
    '<stop offset="0" stop-color="#006B52"/>',
    '<stop offset="0.55" stop-color="#009D78"/>',
    '<stop offset="1" stop-color="#20C7A1"/>',
    '</linearGradient>',
    '</defs>',
    `<rect width="${OG_IMAGE_WIDTH}" height="${OG_IMAGE_HEIGHT}" fill="url(#band)"/>`,
    `<circle cx="1110" cy="70" r="230" fill="${WHITE}" fill-opacity="0.07"/>`,
    `<circle cx="1180" cy="640" r="170" fill="${GOLD}" fill-opacity="0.12"/>`,
    `<circle cx="96" cy="88" r="10" fill="${GOLD}"/>`,
    text(120, 102, 'GoGoCash', { size: 40, bold: true }),
    body,
    '</svg>',
  ].join('');
}

function pill(x: number, y: number, label: string, width: number): string {
  return [
    `<rect x="${x}" y="${y}" width="${width}" height="52" rx="26" fill="${GOLD}"/>`,
    text(x + 18, y + 36, label, { size: 28, bold: true, fill: DEEP }),
  ].join('');
}

function baht(amount: number, currency: string): string {
  // #3106: whole baht, cut and never rounded up (999.99 is 999).
  const value = Math.trunc(cutMoney2(amount)).toLocaleString('en-US');
  return currency === 'THB' ? `฿${value}` : `${value} ${currency}`;
}

function bandLabelTh(band: PrizeBand): string {
  return band.from === band.to
    ? `อันดับ ${band.from}`
    : `อันดับ ${band.from}–${band.to}`;
}

function roundDateTh(iso: string): string {
  return new Intl.DateTimeFormat('th-TH', {
    day: 'numeric',
    month: 'short',
    timeZone: BANGKOK,
  }).format(new Date(iso));
}

function questBody(card: Extract<ShareCard, { kind: 'quest' }>): string {
  const parts: string[] = [pill(72, 168, 'GoGoQuest', 196)];
  parts.push(text(72, 300, card.headlineTh, { size: 56, bold: true }));
  const topRank = card.bands.length ? card.bands[card.bands.length - 1].to : 0;
  parts.push(
    text(
      72,
      364,
      topRank
        ? `ติดอันดับ 1–${topRank} รับเงินรางวัล`
        : 'สะสมคะแนน ลุ้นเงินรางวัล',
      { size: 34, opacity: 0.92 },
    ),
  );
  if (card.endsAt) {
    const date = roundDateTh(card.endsAt);
    parts.push(
      text(
        72,
        520,
        card.ended ? `รอบนี้ปิดแล้ว ${date}` : `รอบนี้ปิด ${date}`,
        {
          size: 34,
          bold: true,
          fill: GOLD,
        },
      ),
    );
  }
  parts.push(text(72, 570, 'Shop & Get Bonus', { size: 28, opacity: 0.85 }));

  // Prize ladder panel.
  const px = 690;
  const py = 150;
  const pw = 440;
  const rows = card.bands.slice(0, MAX_LADDER_ROWS);
  const ph = rows.length ? 110 + rows.length * 62 : 200;
  parts.push(
    `<rect x="${px}" y="${py}" width="${pw}" height="${ph}" rx="32" fill="${WHITE}" fill-opacity="0.13" stroke="${WHITE}" stroke-opacity="0.28" stroke-width="2"/>`,
  );
  parts.push(
    text(px + 36, py + 66, 'รางวัลตามอันดับ', { size: 32, bold: true }),
  );
  if (rows.length) {
    rows.forEach((band, index) => {
      const y = py + 132 + index * 62;
      parts.push(text(px + 36, y, bandLabelTh(band), { size: 30 }));
      parts.push(
        text(px + pw - 36, y, baht(band.amount, band.currency), {
          size: 34,
          bold: true,
          fill: GOLD,
          anchor: 'end',
        }),
      );
    });
  } else {
    parts.push(
      text(px + 36, py + 140, 'ลุ้นรับเงินรางวัล', {
        size: 34,
        bold: true,
        fill: GOLD,
      }),
    );
  }
  return parts.join('');
}

function shopBody(
  card: Extract<ShareCard, { kind: 'shop' }>,
  logoPng: Buffer | null,
): string {
  const tile = 260;
  const tx = 72;
  const ty = 176;
  const parts: string[] = [
    `<rect x="${tx}" y="${ty}" width="${tile}" height="${tile}" rx="40" fill="${WHITE}"/>`,
  ];
  if (logoPng) {
    const inset = (tile - OG_LOGO_SIZE) / 2;
    parts.push(
      `<image x="${tx + inset}" y="${ty + inset}" width="${OG_LOGO_SIZE}" height="${OG_LOGO_SIZE}" href="data:image/png;base64,${logoPng.toString('base64')}"/>`,
    );
  } else {
    parts.push(
      text(tx + tile / 2, ty + tile / 2 + 44, initial(card.name), {
        size: 128,
        bold: true,
        fill: '#009D78',
        anchor: 'middle',
      }),
    );
  }

  const x = 390;
  parts.push(text(x, 250, clipText(card.name, 22), { size: 56, bold: true }));
  if (card.cashback) {
    parts.push(text(x, 320, 'รับเงินคืนสูงสุด', { size: 34, opacity: 0.92 }));
    parts.push(
      text(x, 448, card.cashback, { size: 128, bold: true, fill: GOLD }),
    );
  } else {
    parts.push(
      text(x, 340, 'รับเงินคืนทุกออเดอร์', {
        size: 44,
        bold: true,
        fill: GOLD,
      }),
    );
  }
  parts.push(
    text(72, 560, 'ช้อปผ่าน GoGoCash รับเงินคืนทุกออเดอร์', {
      size: 32,
      opacity: 0.9,
    }),
  );
  return parts.join('');
}

function inviteBody(): string {
  return [
    pill(72, 168, 'สมัครฟรี', 150),
    text(72, 300, 'เพื่อนชวนคุณมาใช้ GoGoCash', { size: 64, bold: true }),
    text(72, 372, 'ช้อปออนไลน์ ได้เงินคืนเต็มจำนวน ไม่ลดลง', {
      size: 38,
      fill: GOLD,
      bold: true,
    }),
    text(
      72,
      560,
      'A friend invited you to GoGoCash · keep your full cashback',
      {
        size: 28,
        opacity: 0.85,
      },
    ),
  ].join('');
}

function genericBody(): string {
  return [
    text(72, 290, 'ช้อปออนไลน์', { size: 72, bold: true }),
    text(72, 380, 'ได้เงินคืนทุกออเดอร์', { size: 72, bold: true, fill: GOLD }),
    text(72, 560, 'Shop online, get cashback · gogocash.co', {
      size: 30,
      opacity: 0.85,
    }),
  ].join('');
}

/**
 * The card as a 1200×630 SVG. Every word goes through escapeMarkup; the only
 * embedded image is a logo the caller has already fetched from an allowlisted
 * host and re-encoded as PNG.
 */
export function ogImageSvg(
  card: ShareCard,
  logoPng: Buffer | null = null,
): string {
  switch (card.kind) {
    case 'quest':
      return frame(questBody(card));
    case 'shop':
      return frame(shopBody(card, logoPng));
    case 'invite':
      return frame(inviteBody());
    default:
      return frame(genericBody());
  }
}

export async function renderOgPng(svg: string): Promise<Buffer> {
  return sharp(Buffer.from(svg), { density: 72 })
    .resize(OG_IMAGE_WIDTH, OG_IMAGE_HEIGHT, { fit: 'fill' })
    .png({ compressionLevel: 9, palette: false })
    .toBuffer();
}
