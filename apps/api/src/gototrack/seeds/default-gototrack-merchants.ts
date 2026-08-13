export type GototrackMerchantSupplyStatus =
  'catalog_offer' | 'partner_required';

type GototrackMerchantSeed = {
  merchant_id: string;
  brand_id: string;
  brand_slug: string;
  merchant_name: string;
  android_packages: string[];
  domains: string[];
  offer_id: number;
  network_merchant_id: number;
  cashback_rate: string;
  affiliate_network: string;
  supported_platforms: string[];
  enabled: boolean;
  confidence_threshold: number;
  supply_status: GototrackMerchantSupplyStatus;
  supply_blocker: string;
};

const platforms = ['android', 'ios', 'web', 'line'];

const SHOPEE_TH_OFFER_ID = 5030;
const SHOPEE_TH_NETWORK_MERCHANT_ID = 103876;

const candidate = (
  slug: string,
  merchantName: string,
  androidPackages: string[],
  domains: string[],
  offerId = 0,
  networkMerchantId = 0,
  supplyStatus: GototrackMerchantSupplyStatus = offerId > 0
    ? 'catalog_offer'
    : 'partner_required',
  supplyBlocker = '',
): GototrackMerchantSeed => ({
  merchant_id: `merchant-${slug}`,
  brand_id: `brand-${slug}`,
  brand_slug: slug,
  merchant_name: merchantName,
  android_packages: androidPackages,
  domains,
  offer_id: offerId,
  network_merchant_id: networkMerchantId,
  cashback_rate: '',
  affiliate_network: 'involve',
  supported_platforms: platforms,
  enabled: false,
  confidence_threshold: 0.75,
  supply_status: supplyStatus,
  supply_blocker: supplyBlocker,
});

/**
 * Every `catalog_offer` row names a real catalogue `offer_id` and a
 * Play-Store-verified Android package. `network_merchant_id` and
 * `cashback_rate` stay at their placeholders on purpose —
 * `map-gototrack-merchants.ts` derives both from the offer and proves the
 * identity against Involve live, so a mistyped merchant id cannot enter through
 * this file.
 *
 * A `partner_required` row is different: its package identity is verified, but
 * GoGoCash has no payable provider relationship for it yet. The seed persists
 * the row for an auditable onboarding queue; the mapper skips it and both enable
 * paths refuse it. It never reaches the customer catalogue or detector allowlist.
 *
 * WHY THE PACKAGE NAMES ARE NOT GUESSABLE, and why every one was fetched:
 * a wrong package produces a brand that lists in the customer catalogue, reads as
 * live to operators, and silently never detects anything — no error, ever. The ids
 * below were each confirmed against a loaded Play Store listing whose title AND
 * developer match the brand. Several would have been got wrong by inference:
 * Charles & Keith is `com.project.CK`, Shein is `com.zzkko`, OPPO is
 * `com.heytap.mall`, JD Sports TH is `co.app.jd_jdsportsth`.
 *
 * ROWS ARE DISABLED UNTIL MAPPED AND VERIFIED. `enabled` is the publish switch and
 * the seed must never flip it for an unmapped row: an enabled row with a zero
 * `network_merchant_id` is matched by detection, downgraded to `manual_review` so no
 * nudge renders, and then refused by `resolveMintIdentity`. Asserted by
 * "any enabled seed row carries real Involve ids" in the two specs.
 *
 * Scope: the original 29-brand review plus the production TH catalogue refresh
 * on 2026-08-13. The refresh added provider-verified Klook supply. TikTok Shop
 * and Trip.com remain explicit partner-required rows: TikTok has no GoGoCash
 * offer, while Involve no longer returns Trip.com's local offer 4216.
 */
export const defaultGototrackMerchants: GototrackMerchantSeed[] = [
  // The only fully mapped row: ids proven against Involve and live on preview.
  //
  // NOTE FOR THE FOUNDER, deliberately not actioned here: offer 5031
  // ("Shopee TH - CPS") is the general storefront programme, while 5030 is a
  // KOL-specific commission variant over the same store and the same app. If
  // GoGoCash is not enrolled as a KOL, 5031 is probably the correct owner of Shopee
  // traffic. That is a commercial-programme choice with a payout consequence, so it
  // is not being switched on a whim — 5030 stays because it is the one identity with
  // a proven mint. Both offers resolve to `com.shopee.th`, so detection cannot tell
  // them apart; exactly one may own the brand.
  {
    ...candidate(
      'shopee',
      'Shopee',
      ['com.shopee.th'],
      ['shopee.co.th'],
      SHOPEE_TH_OFFER_ID,
      SHOPEE_TH_NETWORK_MERCHANT_ID,
    ),
    enabled: true,
  },

  // ── Marketplaces ────────────────────────────────────────────────────────────
  candidate('lazada', 'Lazada', ['com.lazada.android'], ['lazada.co.th'], 4648),
  candidate(
    'tiktok-shop',
    'TikTok Shop',
    ['com.zhiliaoapp.musically'],
    ['tiktok.com'],
    0,
    0,
    'partner_required',
    'GoGoCash needs an approved TikTok Shop External Traffic partner link or provider offer.',
  ),
  candidate(
    'aliexpress',
    'AliExpress',
    ['com.alibaba.aliexpresshd'],
    ['aliexpress.com'],
    3579,
  ),
  // One global package; the id bears no resemblance to the brand. 5043 (SEA) owns
  // TH traffic rather than 4949 (USD global) — both resolve to this same package,
  // so only one may own the brand.
  candidate('shein', 'SHEIN', ['com.zzkko'], ['shein.com'], 5043),
  candidate(
    'banggood',
    'Banggood',
    ['com.banggood.client'],
    ['banggood.com'],
    2034,
  ),
  candidate(
    'stylevana',
    'Stylevana',
    ['com.stylevana.mobile'],
    ['stylevana.com'],
    5004,
  ),

  // ── Travel ──────────────────────────────────────────────────────────────────
  candidate(
    'agoda',
    'Agoda',
    ['com.agoda.mobile.consumer'],
    ['agoda.com'],
    4883,
  ),
  // Developer reads "Move Travel Sdn. Bhd." — correct entity: AirAsia's OTA arm
  // rebranded to AirAsia MOVE and kept the package id.
  candidate(
    'airasia',
    'AirAsia MOVE',
    ['com.airasia.mobile'],
    ['airasia.com'],
    3969,
  ),
  candidate(
    'traveloka',
    'Traveloka',
    ['com.traveloka.android'],
    ['traveloka.com'],
    4667,
  ),
  candidate(
    'trip-com',
    'Trip.com',
    ['ctrip.english'],
    ['trip.com'],
    4216,
    0,
    'partner_required',
    'Involve live provider lookup returned no row for local offer 4216 on 2026-08-13.',
  ),
  candidate('klook', 'Klook', ['com.klook'], ['klook.com'], 5164),
  // 3722 is the TH offer. 3719 (MY) shares this package and is deliberately not
  // seeded — one package cannot serve two market offers.
  candidate(
    'expedia',
    'Expedia',
    ['com.expedia.bookings'],
    ['expedia.co.th'],
    3722,
  ),
  candidate(
    'hotels-com',
    'Hotels.com',
    ['com.hcom.android'],
    ['hotels.com'],
    3890,
  ),
  candidate('gother', 'Gother', ['com.seo.gother'], ['gother.com'], 4942),

  // ── Thai retail ─────────────────────────────────────────────────────────────
  // Central also fulfils the B2S catalogue, so a B2S purchase can legitimately
  // happen inside the Central app. Decide which offer wins that overlap before
  // both are enabled.
  candidate(
    'central',
    'Central',
    ['com.centraldepartment.app'],
    ['central.co.th'],
    4341,
  ),
  candidate('b2s', 'B2S', ['com.b2s.production'], ['b2s.co.th'], 3337),
  candidate('lotuss', "Lotus's", ['com.lotuss.oneapp'], ['lotuss.com'], 4760),
  candidate(
    'homepro',
    'HomePro',
    ['th.co.homepro.mobileapp'],
    ['homepro.co.th'],
    4818,
  ),
  candidate(
    'power-buy',
    'Power Buy',
    ['com.powerbuy.mobile'],
    ['powerbuy.co.th'],
    5118,
  ),
  candidate(
    'supersports',
    'Supersports',
    ['th.co.supersports'],
    ['supersports.co.th'],
    5095,
  ),
  candidate(
    'thisshop',
    'Thisshop',
    ['com.thaifintech.thishop'],
    ['thisshop.com'],
    3919,
  ),

  // ── Fashion, beauty, sport ──────────────────────────────────────────────────
  // The global adidas shopping app, distributed in the TH storefront. NOT
  // com.adidas.confirmed.app (sneaker drops) or com.runtastic.android (Running).
  candidate('adidas', 'adidas', ['com.adidas.app'], ['adidas.co.th'], 4754),
  candidate(
    'charles-keith',
    'CHARLES & KEITH',
    ['com.project.CK'],
    ['charleskeith.com'],
    4713,
  ),
  candidate(
    'jd-sports',
    'JD Sports',
    ['co.app.jd_jdsportsth'],
    ['jdsports.co.th'],
    4161,
  ),
  candidate(
    'sephora',
    'Sephora',
    ['com.sephora.digital'],
    ['sephora.co.th'],
    2853,
  ),
  candidate('hbx', 'HBX', ['com.hypebeast.store'], ['hbx.com'], 2211),
  candidate('iherb', 'iHerb', ['com.iherb'], ['iherb.com'], 4344),

  // ── Electronics ─────────────────────────────────────────────────────────────
  candidate('oppo', 'OPPO', ['com.heytap.mall'], ['oppo.com'], 5130),
  candidate('xiaomi', 'Xiaomi', ['com.mi.global.shop'], ['mi.com'], 4748),

  // ── Services ────────────────────────────────────────────────────────────────
  // Consumer packages only. The merchant/partner siblings must never be
  // allowlisted: com.business.gother, com.hungryhub.partner,
  // com.hungryhub.partnerapp — matching those would fire on staff, not shoppers.
  candidate('gowabi', 'GoWabi', ['com.gowabi.gowabi'], ['gowabi.com'], 4176),
  candidate(
    'hungry-hub',
    'Hungry Hub',
    ['com.hb.hungryhub'],
    ['hungryhub.com'],
    3726,
  ),
];

/**
 * NOT SEEDED, and why — so nobody re-adds them without new evidence.
 *
 * Other reviewed offers with a real app that still must not be mapped:
 *  - Swarovski (3523): the only listing is "Swarovski KSA, UAE, Kuwait" published by
 *    M.C.T. FZE Limited Liability, a Middle East licensee — NOT Swarovski AG, and
 *    not a Thai shopping surface.
 *  - PUMA (4330): `com.puma.ecom.app` is genuinely PUMA SE, but nothing ties it to
 *    the TH storefront — th.puma.com links no Play app at all.
 *  - Juice Store (2963): package could not be independently confirmed.
 *  - Expedia MY (3719): shares `com.expedia.bookings` with the TH offer above.
 *
 * Reviewed offers with no consumer shopping app: Boonthavorn (B2B installer tool only),
 * Bro.Game (web checkout; its "app" is NVIDIA's shared GeForce NOW client),
 * Double A (a print-kiosk utility with no cart), FusionHome AI, HP Thailand,
 * Havaianas (Brazil/Philippines store apps only), Insurverse, KTC, KTC P BERM,
 * Kinokuniya (TH storefront is web-only), LG, Megatix, PanelPlace, Pepperstone,
 * Plaud.
 *
 * Traps found while verifying, recorded because each one *looks* right:
 *  - Megatix: a package with the correct name AND the correct developer that is
 *    nonetheless the wrong surface.
 *  - LG: two impostor listings surfaced in search; the genuine LG storefront app
 *    (kr.co.lge.android) is Korea-market.
 *  - Kinokuniya: a second genuine Kinokuniya app exists (jp.co.infocity.ebook),
 *    Japan-market.
 */
