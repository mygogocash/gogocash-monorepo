import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model } from 'mongoose';

import { OfferService } from 'src/offer/offer.service';
import { Quest } from 'src/point/schemas/quest.schema';

import {
  SHARE_OFFER_FIELDS,
  SHARE_QUEST_FIELDS,
  genericCard,
  inviteCard,
  isObjectIdHex,
  questCard,
  shopCard,
  type ShareCard,
} from './share-card';
import { allowedLogoUrl, fetchShareLogo } from './share-logo';
import { ensureShareFonts } from './share-og-font';
import { ogImageSvg, ogImageVersion, renderOgPng } from './share-og-image';

/** A card is re-read at most once a minute per id, however hot the link. */
const CARD_TTL_MS = 60_000;
const CARD_CACHE_MAX = 500;
/** Rendered PNGs. Keys carry the content hash, so entries never go stale. */
const IMAGE_CACHE_MAX = 200;

const SHARE_QUEST_SELECT = SHARE_QUEST_FIELDS.join(' ');

export type ShareImage = { png: Buffer; degraded: boolean };

/** Insertion-ordered map with a size cap: the oldest entry goes first. */
function remember<V>(map: Map<string, V>, key: string, value: V, max: number) {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/** Copy only the named fields; nothing else on the row can reach a card. */
function pick(
  row: Record<string, unknown> | null | undefined,
  fields: readonly string[],
): Record<string, unknown> | null {
  if (!row) return null;
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    if (row[field] !== undefined) out[field] = row[field];
  }
  return out;
}

/**
 * Resolves smart-link cards and renders their Open Graph images.
 *
 * Shop cards read through OfferService.findOne — the exact `GET /offer/:id`
 * answer — so a manual, unmintable, disabled or unknown offer gets the generic
 * card for the same reasons that route 404s it. Quest cards read the quest
 * collection directly with a named select, because no public read answers
 * "this quest by id"; drafts are excluded the way every public quest read
 * excludes them.
 *
 * Every failure degrades to the generic card. A preview is never worth a 500.
 */
@Injectable()
export class ShareService {
  private readonly logger = new Logger(ShareService.name);
  private readonly cards = new Map<
    string,
    { card: Promise<ShareCard>; expiresAt: number }
  >();
  private readonly images = new Map<string, Promise<ShareImage>>();

  constructor(
    @InjectModel(Quest.name) private readonly questModel: Model<Quest>,
    private readonly offers: OfferService,
  ) {
    // At boot, before any request can render: see ensureShareFonts.
    if (!ensureShareFonts()) {
      this.logger.warn(
        'Share card fonts missing (apps/api/assets/fonts): share images will render without words',
      );
    }
  }

  questCard(questId: string): Promise<ShareCard> {
    if (!isObjectIdHex(questId)) return Promise.resolve(genericCard());
    return this.cached(`q:${questId.toLowerCase()}`, async () => {
      const quest = await this.questModel
        .findOne({
          _id: questId,
          publication_status: mongoose.trusted({ $ne: 'draft' }),
        })
        .select(SHARE_QUEST_SELECT)
        .lean();
      return questCard(
        pick(
          quest as unknown as Record<string, unknown> | null,
          SHARE_QUEST_FIELDS,
        ),
        new Date(),
      );
    });
  }

  shopCard(offerId: string): Promise<ShareCard> {
    if (!isObjectIdHex(offerId)) return Promise.resolve(genericCard());
    return this.cached(`s:${offerId.toLowerCase()}`, async () => {
      const offer = await this.offers.findOne(offerId);
      return shopCard(
        pick(offer as Record<string, unknown> | null, SHARE_OFFER_FIELDS),
      );
    });
  }

  inviteCard(code: string): ShareCard {
    return inviteCard(code);
  }

  /**
   * The card's PNG, from memory when this exact content was drawn before.
   * Unknown ids all share the one generic entry, so random ids cannot grow
   * the cache.
   *
   * `degraded` means a shop's allowlisted logo could not be fetched this time,
   * so the image fell back to the shop's initial. Such a render is never kept:
   * a single slow CDN response must not pin a logo-less card in memory, and
   * the controller serves it with a short cache so chat apps re-fetch soon.
   */
  imagePng(card: ShareCard): Promise<ShareImage> {
    const id =
      card.kind === 'quest' || card.kind === 'shop' ? `:${card.id}` : '';
    const key = `${card.kind}${id}:${ogImageVersion(card)}`;
    const hit = this.images.get(key);
    if (hit) return hit;

    const render = (async (): Promise<ShareImage> => {
      const logo =
        card.kind === 'shop' ? await fetchShareLogo(card.logoUrl) : null;
      const png = await renderOgPng(ogImageSvg(card, logo));
      const degraded =
        card.kind === 'shop' && !logo && allowedLogoUrl(card.logoUrl) !== null;
      return { png, degraded };
    })();
    remember(this.images, key, render, IMAGE_CACHE_MAX);
    const forget = () => {
      if (this.images.get(key) === render) this.images.delete(key);
    };
    render.then(
      ({ degraded }) => {
        if (degraded) forget();
      },
      (error: unknown) => {
        forget();
        this.logger.warn(
          `Share image render failed (${card.kind}): ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      },
    );
    return render;
  }

  private cached(
    key: string,
    load: () => Promise<ShareCard>,
  ): Promise<ShareCard> {
    const now = Date.now();
    const hit = this.cards.get(key);
    if (hit && hit.expiresAt > now) return hit.card;

    const card = load().catch((error: unknown) => {
      this.cards.delete(key);
      this.logger.warn(
        `Share card lookup failed (${key.slice(0, 1)}): ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      return genericCard();
    });
    remember(
      this.cards,
      key,
      { card, expiresAt: now + CARD_TTL_MS },
      CARD_CACHE_MAX,
    );
    return card;
  }
}
