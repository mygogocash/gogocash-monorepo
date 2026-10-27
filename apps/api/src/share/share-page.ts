import { createHash } from 'node:crypto';

import type { ShareCard } from './share-card';
import { escapeMarkup } from './share-escape';
import {
  OG_IMAGE_HEIGHT,
  OG_IMAGE_WIDTH,
  ogImageVersion,
} from './share-og-image';

/** One smart link, resolved: what it shows and where it sends the visitor. */
export type SharePage = {
  card: ShareCard;
  /** The smart link itself; og:url. */
  url: string;
  image: string;
  /** The customer app route the visitor is sent on to. */
  redirect: string;
};

function withRef(path: string, ref: string): string {
  return ref ? `${path}?ref=${encodeURIComponent(ref)}` : path;
}

/**
 * Resolve a card into its URLs.
 *
 * The smart link and the image live on the customer app's origin (nginx proxies
 * `/q/`, `/s/`, `/i/` and `/share/og/` to this API), so a preview names one
 * domain. `ref` — already normalised by shareRef — rides along to the app,
 * where pendingReferral picks it up on any path. An invite carries its code as
 * the ref; an unknown id lands on the app home with whatever ref it came with.
 */
export function sharePage(
  card: ShareCard,
  appOrigin: string,
  ref: string,
): SharePage {
  const version = ogImageVersion(card);
  switch (card.kind) {
    case 'quest': {
      const id = encodeURIComponent(card.id);
      return {
        card,
        url: `${appOrigin}${withRef(`/q/${id}`, ref)}`,
        image: `${appOrigin}/share/og/q/${id}.png?v=${version}`,
        redirect: `${appOrigin}${withRef(`/quest/${id}`, ref)}`,
      };
    }
    case 'shop': {
      const id = encodeURIComponent(card.id);
      return {
        card,
        url: `${appOrigin}${withRef(`/s/${id}`, ref)}`,
        image: `${appOrigin}/share/og/s/${id}.png?v=${version}`,
        redirect: `${appOrigin}${withRef(`/shop/${id}`, ref)}`,
      };
    }
    case 'invite': {
      const code = encodeURIComponent(card.code);
      return {
        card,
        url: `${appOrigin}/i/${code}`,
        image: `${appOrigin}/share/og/i.png?v=${version}`,
        redirect: `${appOrigin}${withRef('/', card.code)}`,
      };
    }
    default:
      return {
        card,
        url: `${appOrigin}/`,
        image: `${appOrigin}/share/og/generic.png?v=${version}`,
        redirect: `${appOrigin}${withRef('/', ref)}`,
      };
  }
}

/**
 * The page's only script: follow the link the page already carries. Constant
 * text, so the CSP below can allow exactly it by hash instead of opening
 * `'unsafe-inline'` on a first-party origin.
 */
const REDIRECT_SCRIPT =
  'location.replace(document.getElementById("next").href);';

/**
 * Replaces the API-wide CSP on share pages: nothing loads, nothing frames, and
 * the single inline script above runs. The meta refresh does not need a CSP
 * grant and still works where scripts are off.
 */
export const SHARE_PAGE_CSP = [
  "default-src 'none'",
  `script-src 'sha256-${createHash('sha256').update(REDIRECT_SCRIPT).digest('base64')}'`,
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/** The card as JSON, for `Accept: application/json`. */
export function sharePageJson(page: SharePage): Record<string, unknown> {
  const { card } = page;
  const body: Record<string, unknown> = {
    kind: card.kind,
    title: card.title,
    description: card.description,
    url: page.url,
    image: page.image,
    redirect: page.redirect,
  };
  if (card.kind === 'quest') {
    body.quest = {
      id: card.id,
      quest_type: card.questType,
      ends_at: card.endsAt,
      ended: card.ended,
      prize_bands: card.bands,
    };
  } else if (card.kind === 'shop') {
    body.shop = {
      id: card.id,
      name: card.name,
      cashback: card.cashback,
      logo: card.logoUrl,
    };
  } else if (card.kind === 'invite') {
    body.invite = { code: card.code };
  }
  return body;
}

/**
 * The small page a chat app's crawler reads and a person passes straight
 * through. Every interpolated value is escaped, URLs included.
 */
export function sharePageHtml(page: SharePage): string {
  const title = escapeMarkup(page.card.title);
  const description = escapeMarkup(page.card.description);
  const url = escapeMarkup(page.url);
  const image = escapeMarkup(page.image);
  const redirect = escapeMarkup(page.redirect);
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${title}</title>`,
    `<meta name="description" content="${description}">`,
    // No rel=canonical: this page is noindex, and a canonical naming another
    // page (an unknown id's names the app home) contradicts it about that page.
    '<meta name="robots" content="noindex">',
    '<meta property="og:type" content="website">',
    '<meta property="og:site_name" content="GoGoCash">',
    `<meta property="og:title" content="${title}">`,
    `<meta property="og:description" content="${description}">`,
    `<meta property="og:url" content="${url}">`,
    `<meta property="og:image" content="${image}">`,
    '<meta property="og:image:type" content="image/png">',
    `<meta property="og:image:width" content="${OG_IMAGE_WIDTH}">`,
    `<meta property="og:image:height" content="${OG_IMAGE_HEIGHT}">`,
    `<meta property="og:image:alt" content="${title}">`,
    '<meta name="twitter:card" content="summary_large_image">',
    `<meta name="twitter:title" content="${title}">`,
    `<meta name="twitter:description" content="${description}">`,
    `<meta name="twitter:image" content="${image}">`,
    `<meta http-equiv="refresh" content="0;url=${redirect}">`,
    '</head>',
    '<body>',
    `<p><a id="next" href="${redirect}">Open GoGoCash</a></p>`,
    `<script>${REDIRECT_SCRIPT}</script>`,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
