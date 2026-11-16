import { BadRequestException, Injectable } from '@nestjs/common';

import {
  parseShopUrl,
  programmeCoversShop,
  type ShopMarketplace,
} from 'src/admin/shop-links/shop-link.rules';
import type { NetworkSource } from 'src/affiliate/affiliate-provider.interface';

import {
  ShopLinksMemberPort,
  type ShopLinksProgrammeRow,
  type ShopLinksShopRow,
} from './shop-links-member.port';

/**
 * #2835 (D15): the switch that lets members read a programme's shop links.
 * Fail-closed: only the literal `1` turns it on. It is read at each request,
 * so turning it off empties the list on the next request. Links already
 * minted stay valid, and the member mint itself is unchanged.
 */
const SHOP_LINKS_MEMBER_ENABLED_ENV = 'SHOP_LINKS_MEMBER_ENABLED';

function isShopLinksMemberEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env[SHOP_LINKS_MEMBER_ENABLED_ENV] === '1';
}

/** The networks `POST /affiliate/tracking-link` mints for (CreateTrackingLinkDto). */
const MEMBER_SHOP_LINK_SOURCES: readonly NetworkSource[] = [
  'involve',
  'optimise',
  'accesstrade',
  'impact',
];

type MemberShopLink = {
  id: string;
  shop_name: string;
  marketplace: ShopMarketplace;
  country: string;
  shop_url: string;
  logo_url: string | null;
};

export type MemberShopLinksResponse = { shops: MemberShopLink[] };

function isPositiveId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/**
 * A stored shop, checked again now with the admin save rules. A shop is never
 * trusted because it was saved: the programme's countries, domains or partner
 * terms can have changed since. `shop_url` is returned in the checked form,
 * which is the deeplink the app sends to `POST /affiliate/tracking-link`.
 * `programmeCoversShop` is stricter than the mint's host rule, and
 * `parseShopUrl` refuses every Shopee product page, so a returned shop is
 * never refused by the mint's host check or the #2254 block.
 */
function memberShop(
  row: ShopLinksShopRow,
  programme: ShopLinksProgrammeRow,
): MemberShopLink | null {
  const parsed = parseShopUrl(row.shop_url, {
    marketplace: row.marketplace,
    country: row.country,
  });
  if (!parsed.ok) return null;
  const covers = programmeCoversShop(programme, row.country, parsed.host);
  if (!covers.ok) return null;
  const logo = typeof row.logo_url === 'string' ? row.logo_url.trim() : '';
  return {
    id: String(row._id),
    shop_name: row.shop_name,
    marketplace: row.marketplace,
    country: row.country,
    shop_url: parsed.url,
    logo_url: logo || null,
  };
}

/**
 * #2835: shops inside Shopee or Lazada (the admin Shops page) for members.
 * Read only. It never returns a shop's cashback rate: nothing at ingest pays a
 * per-shop rate yet, so showing one would promise money nobody pays.
 */
@Injectable()
export class ShopLinksMemberService {
  constructor(private readonly shops: ShopLinksMemberPort) {}

  async liveShopsFor(query: {
    source: string;
    offer_id: number;
    merchant_id: number;
  }): Promise<MemberShopLinksResponse> {
    if (!isShopLinksMemberEnabled()) return { shops: [] };
    if (!MEMBER_SHOP_LINK_SOURCES.includes(query.source as NetworkSource)) {
      throw new BadRequestException('Unknown partner source');
    }
    if (!isPositiveId(query.offer_id) || !isPositiveId(query.merchant_id)) {
      throw new BadRequestException({
        message: 'Affiliate mint identity is invalid',
        code: 'MINT_IDENTITY_INVALID',
      });
    }
    // The member mint's own lookup (resolveMintTarget), so a programme the
    // mint would refuse lists no shops.
    const programme = await this.shops.findLiveProgramme(query);
    if (!programme) return { shops: [] };

    const rows = await this.shops.findEnabledShops(programme._id);

    const shops: MemberShopLink[] = [];
    for (const row of rows) {
      const shop = memberShop(row, programme);
      if (shop) shops.push(shop);
    }
    return { shops };
  }
}
