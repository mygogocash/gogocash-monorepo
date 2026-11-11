import mongoose from 'mongoose';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';

import { XTRA_CLICK_SOURCE } from './schemas/deeplink.schema';

/**
 * #2835 — the Shopee shop behind an Involve Shopee TH order.
 *
 * Shopee TH (Involve offer 5031 / merchant 103877) sends `adv_sub5` as
 * `<shop id> | <shop type> | <attribution>`, for example
 * `123456789 | PREFERRED_CB | ORDERED_IN_SAME_SHOP`. A read-only count of the
 * stored rows of the last 120 days (29 Oct 2026) found this shape on 5,706 of
 * 5,721 and an empty field on the rest. The shop id never varies between the
 * lines of one order. `adv_sub3` is a category label and `adv_sub4` a
 * constant, so neither names the shop.
 *
 * Ingest copies the three parts onto the order once (`stampProviderShop`),
 * and the backfill fills older orders from their stored `adv_sub5`. The admin
 * Shops page counts orders per shop from them. Bookkeeping only: no status,
 * hold, payout, rate or withdrawal path reads these fields.
 */

/** The Shopee TH programme pair `product-deeplink-policy.ts` names too. */
const SHOPEE_TH_OFFER_ID = 5031;
const SHOPEE_TH_MERCHANT_ID = 103877;

/** Digits only, the bound `shop-link.rules.ts` accepts in a `/shop/<id>` link. */
const SHOP_ID = /^\d{1,20}$/;
/** A shop type or attribution word, e.g. `PREFERRED_NON_CB`. */
const WORD = /^[A-Z][A-Z0-9_]{0,63}$/;
const SAME_SHOP = 'ORDERED_IN_SAME_SHOP';
const DIFFERENT_SHOP = 'ORDERED_IN_DIFFERENT_SHOP';

/** Written by ingest and the backfill only; a feed can never set them. */
export const PROVIDER_SHOP_FIELDS = [
  'provider_shop_id',
  'provider_shop_type',
  'provider_same_shop',
] as const;

/** Involve Shopee TH rows as stored; a missing `source` reads as Involve. */
export const INVOLVE_SHOPEE_TH_FILTER = {
  $or: [
    { offer_id: SHOPEE_TH_OFFER_ID },
    { merchant_id: SHOPEE_TH_MERCHANT_ID },
  ],
  source: mongoose.trusted({ $in: ['involve', null] }),
};

export type ProviderShopFields = {
  provider_shop_id: string;
  provider_shop_type: string;
  /** Absent when the attribution word is neither of the two known words. */
  provider_same_shop?: boolean;
};

function isInvolveShopeeTh(row: Record<string, unknown>): boolean {
  const source = row.source;
  if (source !== undefined && source !== null && source !== 'involve') {
    return false;
  }
  return (
    Number(row.offer_id) === SHOPEE_TH_OFFER_ID ||
    Number(row.merchant_id) === SHOPEE_TH_MERCHANT_ID
  );
}

/**
 * Shopee TH's KOL programme (Involve offer 5030 / merchant 103876): the same
 * store and app, under the same Shopee TH terms. GoGoTrack minted its links
 * until 1 Sep 2026 (default-gototrack-merchants.ts), so members still have
 * rows on it. Link rows only: the order bookkeeping above stays on 5031.
 */
const SHOPEE_TH_KOL_OFFER_ID = 5030;
const SHOPEE_TH_KOL_MERCHANT_ID = 103876;

/** Shopee's Thai storefront host; its share links live on `s.shopee.co.th`. */
const SHOPEE_TH_HOST = 'shopee.co.th';

/** A page on shopee.co.th or one of its subdomains. */
function isShopeeThPage(value: unknown): boolean {
  const safe = safeTrackingUrlOrNull(value);
  if (!safe) return false;
  const host = new URL(safe).hostname.toLowerCase().replace(/\.$/, '');
  return host === SHOPEE_TH_HOST || host.endsWith(`.${SHOPEE_TH_HOST}`);
}

/**
 * #4938 (founder decision D12, 25 Oct 2026): whether a member's link row
 * (POST /offer/my-offers) is a Shopee TH link. Shopee TH's terms forbid
 * sharing its links in chat apps, so My offers marks the row and leaves its
 * link out. True for the Involve Shopee TH programmes (CPS: offer 5031 or
 * merchant 103877; KOL: offer 5030 or merchant 103876), an Xtra click row on
 * them included, and for a row of any network whose minted page is on
 * shopee.co.th.
 */
export function isShopeeThLinkRow(row: {
  source?: unknown;
  offer_id?: unknown;
  merchant_id?: unknown;
  destination_url?: unknown;
}): boolean {
  const source = row.source;
  const involveRow =
    source === undefined ||
    source === null ||
    source === 'involve' ||
    source === XTRA_CLICK_SOURCE;
  const offerId = Number(row.offer_id);
  const merchantId = Number(row.merchant_id);
  if (
    involveRow &&
    (offerId === SHOPEE_TH_OFFER_ID ||
      merchantId === SHOPEE_TH_MERCHANT_ID ||
      offerId === SHOPEE_TH_KOL_OFFER_ID ||
      merchantId === SHOPEE_TH_KOL_MERCHANT_ID)
  ) {
    return true;
  }
  return isShopeeThPage(row.destination_url);
}

/** Exactly three `|` parts in the shapes above, or null: never a guess. */
function parseShopeeAdvSub5(value: unknown): ProviderShopFields | null {
  if (typeof value !== 'string') return null;
  const parts = value.split('|').map((part) => part.trim());
  if (parts.length !== 3) return null;
  const shopId = parts[0];
  const shopType = parts[1].toUpperCase();
  const attribution = parts[2].toUpperCase();
  if (
    !SHOP_ID.test(shopId) ||
    !WORD.test(shopType) ||
    !WORD.test(attribution)
  ) {
    return null;
  }
  const fields: ProviderShopFields = {
    provider_shop_id: shopId,
    provider_shop_type: shopType,
  };
  if (attribution === SAME_SHOP) fields.provider_same_shop = true;
  else if (attribution === DIFFERENT_SHOP) fields.provider_same_shop = false;
  return fields;
}

/**
 * The three fields for an Involve Shopee TH row whose `adv_sub5` reads
 * cleanly; null for every other row. Ingest and the backfill both use it.
 */
export function providerShopFieldsOf(
  row: Record<string, unknown>,
): ProviderShopFields | null {
  return isInvolveShopeeTh(row) ? parseShopeeAdvSub5(row.adv_sub5) : null;
}

type ProviderShopStore = {
  updateOne: (
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: { timestamps: false },
  ) => PromiseLike<unknown>;
};

/**
 * Writes the fields on the stored Involve order once. The guard on the shop
 * id being null matches a missing or null field, so a re-read, a retry or a
 * racing writer can never change or clear what was written. Nothing is
 * written for a row the parser refuses. The write runs with timestamps off,
 * so updatedAt never moves: a stamp on a settled order must not reopen the
 * #3110 re-read windows.
 */
export async function stampProviderShop(
  conversionModel: ProviderShopStore,
  conversion: Record<string, unknown>,
): Promise<'skipped' | 'stamped' | 'already_set'> {
  const fields = providerShopFieldsOf(conversion);
  const conversionId = conversion.conversion_id;
  if (!fields || conversionId === undefined || conversionId === null) {
    return 'skipped';
  }
  const result = (await conversionModel.updateOne(
    {
      conversion_id: conversionId,
      source: mongoose.trusted({ $in: ['involve', null] }),
      provider_shop_id: null,
    },
    { $set: fields },
    { timestamps: false },
  )) as { modifiedCount?: number } | null;
  return (result?.modifiedCount ?? 0) > 0 ? 'stamped' : 'already_set';
}
