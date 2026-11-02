/**
 * Partner tracking-redirect hosts, by affiliate network (#4938, founder
 * decision D12 of 25 Oct 2026).
 *
 * One list for the API and the admin:
 * - The API trusts these hosts when it mints or classifies a partner link
 *   (apps/api/src/affiliate/tracking-link-authority.ts reads them from here),
 *   and refuses them in every free-text admin link field, because a partner
 *   link reaches a member only through GoGoCash's own minting.
 * - The admin offer form can read the same list to name the network of a
 *   pasted tracking link.
 *
 * Keys are the admin's affiliate network ids. A host matches itself and its
 * subdomains. Add a host only when the network documents it or the live
 * catalogue shows it; ops can trust one more host without a release through
 * the API's `*_TRACKING_HOSTS` settings, which stay server-side.
 */
export const PARTNER_TRACKING_HOSTS = {
  /**
   * Catalogue-evidenced Involve redirect hosts (#2155 / #2149). Counts from
   * the live 191-offer catalogue on 2026-08-29: invl.me 158, invl.us 15,
   * invl.app 12, invle.co 2, miniurl.app 2, invol.co 1, invl.io 1.
   */
  involve_asia: [
    "invol.co",
    "invl.me",
    "invl.us",
    "invl.app",
    "invle.co",
    "invl.io",
    "miniurl.app",
  ],
  /**
   * AccessTrade's documented redirect hosts: the short atth.me and the
   * regional accesstrade.in.th, accesstrade.co.id and asean-accesstrade.net.
   */
  accesstrade: [
    "atth.me",
    "accesstrade.in.th",
    "accesstrade.co.id",
    "asean-accesstrade.net",
  ],
  /** Optimise's documented tracking and short-link hosts. */
  optimise: ["omgt1.com", "omguk.com", "omgrefer.com"],
  /**
   * Impact's shared redirect hosts. A brand vanity click domain is caught on
   * the API by our account's click path instead (impact-tracking-link.ts).
   */
  impact: ["sjv.io", "pxf.io", "7eer.net", "evyy.net", "impact.com"],
} as const;
