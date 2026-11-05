import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { AppChromeService } from '../app-chrome/app-chrome.service';
import { User } from '../user/schemas/user.schema';
import { DEFAULT_MARKET } from '../utils/market';

import type { ProductAccessProduct } from './can-use-product';
import { ProductAccessService } from './product-access.service';

const OBJECT_ID_HEX = /^[a-f0-9]{24}$/i;

/**
 * #4921: the two locks the Product access page describes, both held on the
 * server. Product access (Off / Allowlist / Everyone) says who; the country's
 * app menu switch (`feature.spend` / `feature.compare` in market_app_chrome)
 * says where. Both must say yes. The switch used to only hide the tab in the
 * app, so an old build, a modified client or a direct call got in wherever
 * the product was off.
 *
 * Which country a caller is in:
 * - a signed-in member: their stored `users.market`, the market the app's
 *   session reads the switch for. No market stored counts as Thailand, as the
 *   admin's member scope reads it (`marketScopeFilter`). The request cannot
 *   name another country for them.
 * - a visitor who is not signed in (only Compare's Everyone lets one in):
 *   the country on the request, Thailand when none.
 *
 * The switch is read as `GET /app-chrome` answers it, so a country with no
 * switch recorded is off. It fails closed: a subject that is not a user id,
 * a member record that is gone, or a stored market that is blank or not a
 * country code is refused, and a read that throws is an error, never a yes.
 */
@Injectable()
export class ProductAccessGate {
  constructor(
    private readonly access: ProductAccessService,
    private readonly appChrome: AppChromeService,
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
  ) {}

  async allows(
    product: ProductAccessProduct,
    userId: string | null | undefined,
    options: { allowGuestWhenEveryone?: boolean; guestCountry?: unknown } = {},
  ): Promise<boolean> {
    const { guestCountry, ...accessOptions } = options;
    if (!(await this.access.canUse(product, userId, accessOptions))) {
      return false;
    }
    // The same "signed in" test `canUseProduct` makes, so a caller is never
    // judged as a member by one check and as a visitor by the other.
    const memberId = typeof userId === 'string' ? userId.trim() : '';
    const market = memberId
      ? await this.memberMarket(memberId)
      : visitorMarket(guestCountry);
    if (market === null) return false;
    const chrome = await this.appChrome.getPublicChrome(market);
    return chrome.features[product] === 'live';
  }

  /** The member's stored market; null refuses. */
  private async memberMarket(id: string): Promise<string | null> {
    if (!OBJECT_ID_HEX.test(id)) return null;
    const row = (await this.userModel
      .findById(id)
      .select({ market: 1 })
      .lean()) as { market?: unknown } | null;
    if (!row) return null;
    if (row.market === undefined || row.market === null) return DEFAULT_MARKET;
    return typeof row.market === 'string' ? row.market : null;
  }
}

/** The country on a visitor's request, as `CompareService.rank` reads it. */
function visitorMarket(country: unknown): string {
  return typeof country === 'string' && country.trim()
    ? country
    : DEFAULT_MARKET;
}
