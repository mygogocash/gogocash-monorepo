import type { AppChromeService } from '../app-chrome/app-chrome.service';
import { toMarket } from '../utils/market';

import type { ProductAccessProduct } from './can-use-product';

/**
 * Whether a country has the product switched on (`feature.spend` /
 * `feature.compare` in market_app_chrome), read exactly as the app reads it
 * (#4921). Product access decides who; this decides where. Both must say yes.
 *
 * The country goes through `toMarket`, so a missing or unreadable value counts
 * as Thailand, as everywhere else. A country with no recorded switch resolves
 * to hidden, so it is off.
 */
export async function isProductOnInCountry(
  reader: Pick<AppChromeService, 'getPublicChrome'>,
  product: ProductAccessProduct,
  country: unknown,
): Promise<boolean> {
  const chrome = await reader.getPublicChrome(toMarket(country));
  return chrome.features[product] === 'live';
}
