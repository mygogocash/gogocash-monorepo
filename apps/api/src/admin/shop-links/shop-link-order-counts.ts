import mongoose from 'mongoose';
/**
 * #2835 — orders per shop link over the last 30 days, for the admin Shops page.
 *
 * Ingest stores Shopee's own shop id on each Involve Shopee TH order (read
 * from `adv_sub5`, see `involve-shopee-shop.ts`). A shop link names that id
 * only when it is a `shopee.co.th/shop/<id>` link. A username link
 * (`shopee.co.th/<name>`, which every Xtra import is) names none, and
 * Involve's Xtra shop id (`involve_shop_id`) is a different number: on
 * 29 Oct 2026 none of the 4,875 Thai Xtra ids matched any of the 2,702 shops
 * members bought from. So those links get no count (null), and nothing joins
 * on `involve_shop_id`.
 *
 * No index is added: the `$match` is bounded by `datetime_conversion`, which
 * production indexes (docs/mongo-index-baseline.md), so one page reads only
 * the last 30 days of conversions, once per admin page view.
 */
import type { PipelineStage } from 'mongoose';

export const SHOP_ORDER_WINDOW_DAYS = 30;

/** A stored Shopee TH shop key that names the shop by number. */
const SHOPEE_TH_SHOP_ID_KEY = /^shopee\.co\.th\/shop\/(\d{1,20})$/;

export type ShopOrderCounts = {
  /** Distinct orders, any status; null when the link names no shop number. */
  orders_30d: number | null;
  /** Of those, the orders Shopee reported as ordered in the same shop. */
  same_shop_orders_30d: number | null;
};

/** Shopee's shop id from a stored `shop_key`, or null for any other link. */
export function shopeeThShopIdOf(shopKey: unknown): string | null {
  if (typeof shopKey !== 'string') return null;
  const match = SHOPEE_TH_SHOP_ID_KEY.exec(shopKey);
  return match ? match[1] : null;
}

/**
 * One aggregate for a page: per shop id, the distinct orders since `since`
 * (an order is its `adv_sub1`, `checkout_id | order_id`, or the conversion id
 * when that is empty), and how many of them have a same-shop line.
 */
export function shopOrderCountsPipeline(
  shopIds: readonly string[],
  since: Date,
): PipelineStage[] {
  return [
    {
      $match: {
        provider_shop_id: mongoose.trusted({ $in: [...shopIds] }),
        datetime_conversion: mongoose.trusted({ $gte: since }),
      },
    },
    {
      $group: {
        _id: {
          shop: '$provider_shop_id',
          order: mongoose.trusted({
            $cond: [
              {
                $and: [
                  { $eq: [{ $type: '$adv_sub1' }, 'string'] },
                  { $ne: ['$adv_sub1', ''] },
                ],
              },
              '$adv_sub1',
              '$conversion_id',
            ],
          }),
        },
        same_shop: mongoose.trusted({
          $max: { $cond: [{ $eq: ['$provider_same_shop', true] }, 1, 0] },
        }),
      },
    },
    {
      $group: {
        _id: '$_id.shop',
        orders: mongoose.trusted({ $sum: 1 }),
        same_shop_orders: mongoose.trusted({ $sum: '$same_shop' }),
      },
    },
  ];
}
