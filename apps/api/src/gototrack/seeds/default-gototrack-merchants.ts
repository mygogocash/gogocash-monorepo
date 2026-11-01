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

const SHOPEE_TH_OFFER_ID = 5031;
const SHOPEE_TH_NETWORK_MERCHANT_ID = 103877;

// Involve retired local offer 4216 / merchant 103062 on 2026-08-22. Live
// replacement is offer 5103 / merchant 103949. Named here (not left as the
// usual mapper placeholder) so the one-off Trip.com offer migration can derive
// its TO pair from this seed the same way Shopee's does — see #3668.
const TRIP_COM_OFFER_ID = 5103;
const TRIP_COM_NETWORK_MERCHANT_ID = 103949;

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
 * this file. Exceptions: Shopee (fully mapped) and Trip.com (known Involve
 * remap 4216→5103) name the live `network_merchant_id` so one-off offer
 * migrations can derive their TO pair from this seed.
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
 * Scope: the original 29-brand review, the production TH catalogue refresh
 * on 2026-08-13 (Klook), and the 2026-08-19 international shopping/travel
 * pass. That pass only added leftover Involve offers whose Play listing title
 * AND developer match a consumer checkout surface. TikTok Shop remains the
 * only partner-required row (no GoGoCash offer). Trip.com was re-linked on
 * 2026-08-22 to Involve live offer 5103 / merchant 103949 after Involve
 * retired local offer 4216 / merchant 103062.
 */
export const defaultGototrackMerchants: GototrackMerchantSeed[] = [
  // The only fully mapped row: ids proven against Involve and live on preview.
  //
  // Switched from 5030 to 5031 on founder decision, 2026-09-01.
  //
  // 5031 ("Shopee TH - CPS") is the general storefront programme; 5030 is a
  // KOL-specific variant over the same store and the same app. GoGoCash is not
  // enrolled as a KOL, so 5030's rate was never actually earnable — it was an
  // attractive number we could not collect on. Both offers resolve to
  // `com.shopee.th`, so detection cannot tell them apart and exactly one may
  // own the brand.
  //
  // The payout consequence is large and was accepted knowingly: production
  // `commission_store` is 18.13 on 5030 against 0.29 on 5031, and
  // `deriveCashbackRate` shows the member rate, `commission_store` (since #3129
  // it never reads the partner's `commissions[]`, which are "-" here). Customer
  // cashback therefore drops from roughly 12.7% to roughly 0.2% at the 30%
  // platform fee. If 0.29 turns out to be a provider data defect rather than a
  // real CPS rate, this row is where to correct it.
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
  // Two TikTok apps, one brand (#3668). `com.zhiliaoapp.musically` is the
  // global app and is not sold in Thailand. Thai phones run
  // `com.ss.android.ugc.trill` (Play TH title "TikTok", developer TikTok Pte.
  // Ltd.), found on the 7 Sep 2026 Seeker test. The row stays partner_required,
  // so neither id reaches the detector until a partner link exists.
  candidate(
    'tiktok-shop',
    'TikTok Shop',
    ['com.zhiliaoapp.musically', 'com.ss.android.ugc.trill'],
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
  candidate('dhgate', 'DHGate', ['com.dhgate.buyermob'], ['dhgate.com'], 4583),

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
    TRIP_COM_OFFER_ID,
    TRIP_COM_NETWORK_MERCHANT_ID,
  ),
  candidate('klook', 'Klook', ['com.klook'], ['klook.com'], 5164),
  // Title "KKday - Everything travel", developer 酷遊天股份有限公司 / KKday.
  // Not com.kkday.mobile — that id does not exist on Play.
  candidate('kkday', 'KKday', ['com.kkday.member'], ['kkday.com'], 4217),
  // Package bears no brand. Developer is Encounters Pte Ltd, website pelago.com.
  candidate('pelago', 'Pelago', ['com.travellermobile'], ['pelago.com'], 4362),
  candidate('tiqets', 'Tiqets', ['com.tiqets.tiqetsapp'], ['tiqets.com'], 1662),
  // Same class of unguessable id as Charles & Keith. Developer is Airpaz Limited.
  candidate(
    'airpaz',
    'Airpaz',
    ['com.atnetwork.airpazdev'],
    ['airpaz.com'],
    4535,
  ),
  // Accor South Asia CPS (4485) owns the hotel-booking app. ALL Accor+ (5001)
  // is a membership checkout on accorplus.com and is not seeded — one package
  // cannot serve both offers.
  candidate('accor', 'Accor', ['com.accor.appli.hybrid'], ['accor.com'], 4485),
  candidate('ihg', 'IHG Hotels', ['com.ihg.apps.android'], ['ihg.com'], 4552),
  // Still ships as com.goeuro.rosie after the GoEuro → Omio rename.
  candidate('omio', 'Omio', ['com.goeuro.rosie'], ['omio.com'], 2087),
  // Still ships as com.skypicker.main after the Skypicker → Kiwi rename.
  candidate('kiwi', 'Kiwi', ['com.skypicker.main'], ['kiwi.com'], 4635),
  // Mapped in production (offer 2060 / merchant 100911) but not enabled:
  // `commission_store` is 100, so the customer label would read 100% cashback.
  // Revisit after admin publishes an honest rate.
  candidate(
    'cheapoair',
    'CheapOair',
    ['com.fp.cheapoair'],
    ['cheapoair.com'],
    2060,
  ),
  candidate(
    'zen-hotels',
    'Zen Hotels',
    ['com.zenhotels.android'],
    ['zenhotels.com'],
    4700,
  ),
  candidate(
    'malaysia-airlines',
    'Malaysia Airlines',
    ['aero.sita.lab.resmobileweb.android.mh'],
    ['malaysiaairlines.com'],
    4618,
  ),
  // MTT Now white-label, but the package suffix is Etihad-specific — unlike
  // Singapore Airlines' shared Amadeus `com.amadeus.merci.client.ui`.
  candidate(
    'etihad',
    'Etihad Airways',
    ['com.mttnow.android.etihad'],
    ['etihad.com'],
    4829,
  ),
  candidate('trainpal', 'TrainPal', ['com.pal.train'], ['trainpal.com'], 4672),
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
  // Agency-prefixed package; Play title is "Airalo: eSIM for travel & data".
  candidate('airalo', 'Airalo', ['com.mobillium.airalo'], ['airalo.com'], 4119),
  candidate(
    'simoptions',
    'SimOptions',
    ['com.simoptions.app'],
    ['simoptions.com'],
    4707,
  ),
  candidate('seagm', 'SEAGM', ['com.seagm.store'], ['seagm.com'], 3868),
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
 *  - Olive Young Global (4337): the Cafe24 package is now the US storefront
 *    (us.oliveyoung.com), not global.oliveyoung.com.
 *  - Sasa Global (4302): Play only lists SaSa MY / HK apps, not sasa.com global.
 *  - Singapore Airlines (3923): `com.amadeus.merci.client.ui` is a shared
 *    Amadeus shell — matching it would fire on other airlines.
 *  - Rakuten Travel (4286): `jp.co.rakuten.travel.andro` is the Japan-language
 *    domestic app, not travel.rakuten.com.
 *  - ALL Accor+ (5001): membership checkout on accorplus.com; the hotel app
 *    already belongs to Accor 4485.
 *  - SHEIN USD global (4949): shares `com.zzkko` with SEA 5043.
 *  - Shopee TH KOL (5030): shares `com.shopee.th` with CPS 5031, which owns the
 *    brand as of 2026-09-01. GoGoCash is not a KOL, so 5030's higher headline
 *    rate is not earnable.
 *  - Go City (2121): the Play app is a purchased-pass wallet, not checkout.
 *  - FOREO (925): device-companion app with a shop tab — same trap as
 *    adidas Running vs the adidas store.
 *
 * Reviewed offers with no consumer shopping app: Boonthavorn (B2B installer tool only),
 * Bro.Game (web checkout; its "app" is NVIDIA's shared GeForce NOW client),
 * Double A (a print-kiosk utility with no cart), FusionHome AI, HP Thailand,
 * Havaianas (Brazil/Philippines store apps only), Insurverse, KTC, KTC P BERM,
 * Kinokuniya (TH storefront is web-only), LG, Megatix, PanelPlace, Pepperstone,
 * Plaud, Unipin (web checkout only), Ninja Wifi (web checkout only), byFood
 * (no Play listing), Alibaba.com (B2B poseidon app — consumer Alibaba traffic
 * already belongs to AliExpress), Taobao (two Involve offers share taobao.com
 * and the only confirmed app is China-market com.taobao.taobao).
 *
 * Traps found while verifying, recorded because each one *looks* right:
 *  - Megatix: a package with the correct name AND the correct developer that is
 *    nonetheless the wrong surface.
 *  - LG: two impostor listings surfaced in search; the genuine LG storefront app
 *    (kr.co.lge.android) is Korea-market.
 *  - Kinokuniya: a second genuine Kinokuniya app exists (jp.co.infocity.ebook),
 *    Japan-market.
 */
