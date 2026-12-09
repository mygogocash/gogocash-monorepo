/**
 * #4537 mock: the brand page (`GET /admin/brand-pages/:brand/:country`) and
 * its program order save (`PUT .../order`), plus the main-link save the All
 * tab still uses (`PUT .../main-link`), so the redesigned brand page and its
 * Primary, 2nd, 3rd picker build without the API. Fixture-only;
 * `/api/backend` (real API) never reaches this module.
 *
 * Fixture brands use the Brands list mock's ids (`mockAdminV2BrandsMarketing`):
 *   Shopee (…b1001): Thailand has a saved order, Primary Shopee TH - CPS, and
 *     every program state; Singapore one live program and no saved order.
 *   Zalora (…b1006): Thailand has two live programs on two partners and no
 *     Primary yet, so the page asks for one (#3883: nothing is picked).
 *
 * The same rules as the API (`brand-pages.service.ts`, `program-order.util.ts`):
 * an order is per country (the All tab is 400); a place past the last program
 * is 400; the program that becomes Primary must be live (409 with the API's
 * words); a country with no Primary takes only a move to Primary (409).
 * Customers get the first live program in a saved order. "Partner allows
 * cashback" and failing taps are not modelled: every fixture program answered
 * Yes and taps work.
 *
 * Fixture switch: NEXT_PUBLIC_ADMIN_V2_MOCK, key `brand-page`, read on every
 * request:
 *   error           the page read answers 500 (the drawn "could not load");
 *   refused         the order save answers 403 with the API's words;
 *   primary-paused  Shopee TH - CPS is paused by the partner, so the 2nd in
 *                   Thailand's order is the one customers get.
 * "*" applies too; an exact key wins. Unset: every route answers success.
 *
 * Writes are Super Admin only, like the API: mockApiCore's fail-closed admin
 * write rule refuses any other role before this module runs. Saves are kept
 * in memory until reset.
 */
import type {
  BrandPageView,
  BrandProgramme,
  ProgrammeState,
} from "@/types/brandPages";

type MockApiInput = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
  role?: string;
};

type MockApiResult = { status: number; body: unknown };

const KEY = "brand-page";
type Drawn = "error" | "refused" | "primary-paused";

function stateFor(): Drawn | null {
  const drawn = new Map<string, Drawn>();
  for (const pair of (process.env.NEXT_PUBLIC_ADMIN_V2_MOCK ?? "").split(",")) {
    const [name = "", state = ""] = pair.split(":").map((part) => part.trim());
    if (
      name &&
      (state === "error" || state === "refused" || state === "primary-paused")
    ) {
      drawn.set(name, state);
    }
  }
  return drawn.get(KEY) ?? drawn.get("*") ?? null;
}

const ID = "665f0c0ffee00000000b";
const SHOPEE = `${ID}1001`;
const ZALORA = `${ID}1006`;
const ALL_TAB = "ALL";
/** Who the mock records a save as. */
const MOCK_ADMIN = "admin.ad";
const FEE_PERCENT = 30;

type Seed = {
  id: string;
  brand: string;
  name: string;
  partner: string;
  source: string;
  state: ProgrammeState;
  rate: number | null;
  cap: number | null;
  currency: string;
  country: string;
  days: [number, number] | null;
  stateAt: string | null;
};

function seed(
  n: string,
  brand: string,
  name: string,
  source: string,
  state: ProgrammeState,
  rate: number | null,
  country: string,
  more: Partial<Pick<Seed, "cap" | "currency" | "days" | "stateAt">> = {},
): Seed {
  const partner =
    {
      involve: "Involve Asia",
      accesstrade: "AccessTrade",
      optimise: "Optimise",
    }[source] ?? source;
  return {
    id: `${ID}${n}`,
    brand,
    name,
    partner,
    source,
    state,
    rate,
    country,
    cap: more.cap ?? null,
    currency: more.currency ?? "THB",
    days: more.days === undefined ? [30, 45] : more.days,
    stateAt: more.stateAt ?? null,
  };
}

const PROGRAMS: Seed[] = [
  seed("0001", SHOPEE, "Shopee TH - CPS", "involve", "live", 15, "TH", {
    cap: 500,
  }),
  seed("0002", SHOPEE, "Shopee TH - App", "involve", "live", 3.5, "TH"),
  seed("0004", SHOPEE, "Shopee TH - KOL", "involve", "inactive", 12.69, "TH"),
  seed(
    "0006",
    SHOPEE,
    "Shopee TH - Coupons",
    "optimise",
    "cashback_not_allowed",
    1.4,
    "TH",
  ),
  seed(
    "0005",
    SHOPEE,
    "Shopee TH - New",
    "involve",
    "hidden_by_partner",
    5.49,
    "TH",
    { stateAt: "2026-10-08T12:00:00.000Z" },
  ),
  seed(
    "0003",
    SHOPEE,
    "Shopee TH - Mall",
    "accesstrade",
    "pending_review",
    5.6,
    "TH",
    { days: null, stateAt: "2026-10-12T08:00:00.000Z" },
  ),
  seed("0015", SHOPEE, "Shopee SG - CPS", "involve", "live", 3.2, "SG", {
    cap: 30,
    currency: "SGD",
  }),
  seed("0016", ZALORA, "Zalora TH - CPS", "involve", "live", 9, "TH"),
  seed("0017", ZALORA, "Zalora TH - App", "accesstrade", "live", 4, "TH"),
];

const BRAND_NAMES: Record<string, string> = {
  [SHOPEE]: "Shopee",
  [ZALORA]: "Zalora",
};

type SavedOrder = { ids: string[]; set_by: string; set_at: string };

/** Saved orders by `brand:country`; a country without one keeps today's rule. */
const SEEDED_ORDERS: Record<string, SavedOrder> = {
  [`${SHOPEE}:TH`]: {
    ids: ["0001", "0002", "0004", "0006", "0005", "0003"].map((n) => ID + n),
    set_by: "nok.s",
    set_at: "2026-10-10T08:02:00.000Z",
  },
};
let orders = new Map<string, SavedOrder>(Object.entries(SEEDED_ORDERS));

/** Test-only: forget the saves of this session. */
export function resetMockBrandProgramOrder(): void {
  orders = new Map(Object.entries(SEEDED_ORDERS));
}

const COUNTRY_TABS = ["TH", "SG", "MY", "ID", "PH", "VN"];

const RANK: Record<ProgrammeState, number> = {
  live: 0,
  inactive: 1,
  cashback_not_allowed: 1,
  rejected: 1,
  hidden_by_partner: 2,
  pending_review: 3,
};

const NTH = (place: number) => {
  if (place === 0) return "Primary";
  const n = place + 1;
  if (n % 100 >= 11 && n % 100 <= 13) return `${n}th`;
  return `${n}${({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th"}`;
};

const REGION_NAMES = new Intl.DisplayNames(["en"], { type: "region" });
const countryName = (code: string) => REGION_NAMES.of(code) ?? code;

function stateOf(p: Seed): ProgrammeState {
  return stateFor() === "primary-paused" && p.id === `${ID}0001`
    ? "hidden_by_partner"
    : p.state;
}

function programsOf(brand: string, country?: string): Seed[] {
  return PROGRAMS.filter(
    (p) => p.brand === brand && (!country || p.country === country),
  );
}

function defaultOrder(programs: Seed[], mainId: string | null): string[] {
  return [...programs]
    .sort(
      (a, b) =>
        Number(b.id === mainId) - Number(a.id === mainId) ||
        RANK[stateOf(a)] - RANK[stateOf(b)] ||
        (b.rate ?? -1) - (a.rate ?? -1) ||
        a.name.localeCompare(b.name),
    )
    .map((p) => p.id);
}

/** One country's order, its Primary and the program customers get. */
function countryOrder(brand: string, country: string) {
  const programs = programsOf(brand, country);
  const saved = orders.get(`${brand}:${country}`) ?? null;
  if (!saved) {
    const live = programs.filter((p) => stateOf(p) === "live");
    const main = live.length === 1 ? live[0].id : null;
    return {
      order: defaultOrder(programs, main),
      saved,
      primaryId: main,
      inUseId: main,
    };
  }
  const here = new Set(programs.map((p) => p.id));
  const kept = saved.ids.filter((id) => here.has(id));
  const keptSet = new Set(kept);
  const joined = defaultOrder(
    programs.filter((p) => !keptSet.has(p.id)),
    null,
  );
  const order = [...kept, ...joined];
  const byId = new Map(programs.map((p) => [p.id, p]));
  return {
    order,
    saved,
    primaryId: order[0] ?? null,
    inUseId:
      order.find((id) => stateOf(byId.get(id) as Seed) === "live") ?? null,
  };
}

function countriesOf(brand: string): string[] {
  const set = new Set(programsOf(brand).map((p) => p.country));
  return COUNTRY_TABS.filter((c) => set.has(c));
}

function programme(
  p: Seed,
  inUse: Map<string, string | null>,
  primaries: Map<string, string | null>,
  place: number | null,
  isMain: boolean,
): BrandProgramme {
  const [tracking, confirm] = p.days ?? [30, 30];
  return {
    offer_id: p.id,
    name: p.name,
    partner: p.partner,
    source: p.source,
    state: stateOf(p),
    highest_rate: p.rate,
    max_cap: p.cap,
    currency: p.currency,
    total_approval_days: tracking + confirm,
    approval_is_default: p.days === null,
    tracking_days: tracking,
    confirm_days: confirm,
    flow_type: "three_step",
    state_at:
      stateOf(p) === "hidden_by_partner"
        ? (p.stateAt ?? "2026-10-30T03:00:00.000Z")
        : stateOf(p) === "pending_review"
          ? p.stateAt
          : null,
    is_main: isMain,
    is_worldwide: false,
    countries: [p.country],
    main_in: [...inUse].filter(([, id]) => id === p.id).map(([c]) => c),
    primary_in: [...primaries].filter(([, id]) => id === p.id).map(([c]) => c),
    place,
    cashback_answered: true,
    taps_failing: false,
  };
}

function pageFor(brand: string, view: string): BrandPageView {
  const countries = countriesOf(brand);
  const inUse = new Map(
    countries.map((c) => [c, countryOrder(brand, c).inUseId]),
  );
  const primaries = new Map(
    countries.map((c) => [c, countryOrder(brand, c).primaryId]),
  );
  const isAll = view === ALL_TAB;
  const tab = isAll ? null : countryOrder(brand, view);
  const byId = new Map(programsOf(brand).map((p) => [p.id, p]));
  const mainId = tab ? tab.inUseId : (inUse.get(countries[0]) ?? null);
  const programmes = tab
    ? tab.order.map((id, place) =>
        programme(byId.get(id) as Seed, inUse, primaries, place, id === mainId),
      )
    : defaultOrder(programsOf(brand), mainId).map((id) =>
        programme(byId.get(id) as Seed, inUse, primaries, null, id === mainId),
      );
  const main = mainId ? (byId.get(mainId) ?? null) : null;
  const rate = main?.rate ?? null;
  const name = BRAND_NAMES[brand] ?? "Brand";
  return {
    brand: { _id: brand, name, slug: name.toLowerCase() },
    view,
    tabs: [
      { code: ALL_TAB, count: programsOf(brand).length },
      ...countries.map((c) => ({
        code: c,
        count: programsOf(brand, c).length,
      })),
    ],
    countries,
    link_total: programsOf(brand).length,
    media: {
      logo: "",
      cover: "",
      logo_is_brand: false,
      cover_is_brand: false,
      logo_file: null,
      cover_file: null,
    },
    info: {
      name,
      category: "Marketplace",
      offer_display_tags: {
        brand_category_enabled: true,
        brand_category_label: "Marketplace",
        extra_cashback_tag: false,
        grab_coupon_tag: false,
        expire_in_days_enabled: false,
        expire_in_days: null,
      },
      top_brands: brand === SHOPEE,
      platform: true,
      upsize: null,
      coupon: null,
    },
    programmes,
    main_link: mainId
      ? {
          offer_id: mainId,
          set_by:
            tab?.saved && mainId === tab.primaryId ? tab.saved.set_by : null,
          set_at:
            tab?.saved && mainId === tab.primaryId ? tab.saved.set_at : null,
          picked_on:
            tab?.saved && mainId === tab.primaryId ? "country" : "auto",
        }
      : null,
    program_order: tab
      ? {
          country: view,
          saved: tab.saved !== null,
          primary_offer_id: tab.primaryId,
          set_by: tab.saved?.set_by ?? null,
          set_at: tab.saved?.set_at ?? null,
        }
      : null,
    customer_rate: rate,
    partner_rate:
      rate == null
        ? null
        : Math.ceil(
            Number(((rate / (1 - FEE_PERCENT / 100)) * 100).toFixed(6)),
          ) / 100,
    fee_percent: FEE_PERCENT,
    max_cap: main?.cap ?? null,
    max_cap_currency: main ? main.currency : null,
    countries_without_main: countries.filter(
      (c) =>
        !inUse.get(c) &&
        !orders.has(`${brand}:${c}`) &&
        programsOf(brand, c).filter((p) => stateOf(p) === "live").length > 1,
    ),
    media_edit: { logo: true, cover: true },
    link_suggestions: [],
  };
}

function envelope(status: number, message: string, path: string[]) {
  return {
    status,
    body: {
      statusCode: status,
      message,
      timestamp: new Date().toISOString(),
      path: `/${path.join("/")}`,
    },
  };
}

function save(brand: string, country: string, ids: string[]): void {
  orders.set(`${brand}:${country}`, {
    ids,
    set_by: MOCK_ADMIN,
    set_at: new Date().toISOString(),
  });
}

function moveOrder(
  path: string[],
  brand: string,
  country: string,
  offerId: string,
  place: number,
): MockApiResult {
  const program = programsOf(brand, country).find((p) => p.id === offerId);
  if (!program) {
    return envelope(
      404,
      "That programme is not part of this brand in this country.",
      path,
    );
  }
  const { order, saved, primaryId } = countryOrder(brand, country);
  if (!Number.isInteger(place) || place < 0 || place > order.length - 1) {
    return envelope(
      400,
      `Pick a place from Primary to ${NTH(order.length - 1)}.`,
      path,
    );
  }
  const from = order.indexOf(offerId);
  // As the API: a program kept in its place changes nothing once the order is
  // saved; until then it saves the order as shown (Make primary on the first
  // program listed, or Save this order).
  if (from === place && saved) {
    return { status: 200, body: pageFor(brand, country) };
  }
  if (!saved && !primaryId && place !== 0) {
    return envelope(
      409,
      `Choose the Primary in ${countryName(country)} first. Then set 2nd, 3rd and so on.`,
      path,
    );
  }
  const next = order.filter((id) => id !== offerId);
  next.splice(place, 0, offerId);
  const first = PROGRAMS.find((p) => p.id === next[0]) as Seed;
  if ((next[0] !== primaryId || !saved) && stateOf(first) !== "live") {
    const prefix =
      next[0] === offerId
        ? ""
        : next[0] === primaryId
          ? `${first.name} is the Primary. `
          : `${first.name} would be the Primary. `;
    return envelope(
      409,
      stateOf(first) === "cashback_not_allowed"
        ? `${prefix}The partner does not allow cashback on this programme, so it cannot be the Primary.`
        : `${prefix}Only a live programme can be the Primary. Switch it on first.`,
      path,
    );
  }
  save(brand, country, next);
  return { status: 200, body: pageFor(brand, country) };
}

/**
 * Answers the brand page, its order save and its main-link save for the
 * fixture brands; null for every other route.
 */
export function tryMockBrandProgramOrderRequest(
  input: MockApiInput,
): MockApiResult | null {
  const { method, path, body } = input;
  if (path[0] !== "admin" || path[1] !== "brand-pages") return null;
  if (path.length !== 4 && path.length !== 5) return null;
  const brand = path[2];
  const view = String(path[3] ?? "").toUpperCase();
  if (!BRAND_NAMES[brand]) return null;
  const drawn = stateFor();

  if (method === "GET" && path.length === 4) {
    if (drawn === "error") {
      return envelope(500, "Internal server error", path);
    }
    if (view !== ALL_TAB && !countriesOf(brand).includes(view)) {
      return envelope(
        404,
        `${BRAND_NAMES[brand]} has no programme in ${view}.`,
        path,
      );
    }
    return { status: 200, body: pageFor(brand, view) };
  }

  if (method !== "PUT" || path.length !== 5) return null;
  const offerId = String((body as { offer_id?: unknown })?.offer_id ?? "");

  if (path[4] === "order") {
    if (drawn === "refused") {
      return envelope(
        403,
        "You don't have permission for this action. Ask an administrator if you need access.",
        path,
      );
    }
    if (view === ALL_TAB) {
      return envelope(
        400,
        "Pick a country tab to set the order. Each country has its own order.",
        path,
      );
    }
    return moveOrder(
      path,
      brand,
      view,
      offerId,
      Number((body as { place?: unknown })?.place),
    );
  }

  if (path[4] === "main-link") {
    const program = programsOf(brand).find((p) => p.id === offerId);
    if (!program) {
      return envelope(404, "That programme is not part of this brand.", path);
    }
    if (stateOf(program) !== "live") {
      return envelope(
        409,
        "Only a live programme can be the main link. Switch it on first.",
        path,
      );
    }
    const country = program.country;
    const { order } = countryOrder(brand, country);
    save(brand, country, [offerId, ...order.filter((id) => id !== offerId)]);
    return { status: 200, body: pageFor(brand, view) };
  }
  return null;
}
