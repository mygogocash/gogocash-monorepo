/**
 * Fixture shop-links for Admin mock mode (#4227 / tab 39). Answers
 * `/admin/shop-links*` so Marketplace shops can mount without a database.
 * Fixture-only; `/api/backend` never reaches this module.
 *
 * Fixture switch: NEXT_PUBLIC_ADMIN_V2_MOCK, same shape as #4426 / Phase 1:
 *   marketplace-shops:empty | marketplace-shops:error | marketplace-shops:refused
 * "*" applies to every keyed mock that reads it. Unset: success with sample
 * rows that cover every frame (on, off, extra rate running).
 *
 * Reads: viewer and up. Writes and Xtra import: Super Admin only, matching
 * the Nest `@Roles('superadmin')` bar on ShopLinksController.
 */

type MockApiInput = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
  role?: string;
};

type MockApiResult = { status: number; body: unknown };

type Drawn = "empty" | "error" | "refused";

const KEY = "marketplace-shops";

const FORBIDDEN_MESSAGE =
  "You don't have permission for this action. Ask an administrator if you need access.";

const SUPERADMIN_ONLY_MESSAGE =
  "Only a Super Admin can change marketplace shops.";

function isDrawn(state: string): state is Drawn {
  return state === "empty" || state === "error" || state === "refused";
}

function stateFor(key: string): Drawn | null {
  const drawn = new Map<string, Drawn>();
  for (const pair of (process.env.NEXT_PUBLIC_ADMIN_V2_MOCK ?? "").split(",")) {
    const [name = "", state = ""] = pair.split(":").map((part) => part.trim());
    if (name && isDrawn(state)) drawn.set(name, state);
  }
  return drawn.get(key) ?? drawn.get("*") ?? null;
}

const ok = (body: unknown): MockApiResult => ({ status: 200, body });
const fail = (status: number, body: unknown): MockApiResult => ({
  status,
  body,
});

type ShopMarketplace = "shopee" | "lazada";

type ShopRow = {
  id: string;
  shop_name: string;
  marketplace: ShopMarketplace;
  country: string;
  shop_url: string;
  cashback_rate: number;
  logo_url: string | null;
  programme: {
    offer_id: string;
    name: string;
    partner: string;
  } | null;
  source: "admin" | "involve_xtra";
  xtra_valid_from: string | null;
  xtra_valid_until: string | null;
  enabled: boolean;
  created_at: string | null;
  updated_at: string | null;
  orders_30d?: number | null;
  same_shop_orders_30d?: number | null;
};

type ProgrammeOption = {
  offer_id: string;
  name: string;
  partner: string;
  state: "live" | "inactive";
};

const PROGRAMMES: ProgrammeOption[] = [
  {
    offer_id: "o-shopee-th-cps",
    name: "Shopee TH - CPS",
    partner: "Involve Asia",
    state: "live",
  },
  {
    offer_id: "o-lazada-th-cps",
    name: "Lazada TH - CPS",
    partner: "Involve Asia",
    state: "live",
  },
  {
    offer_id: "o-shopee-sg-cps",
    name: "Shopee SG - CPS",
    partner: "Involve Asia",
    state: "live",
  },
];

const SAMPLE_SHOPS: ShopRow[] = [
  {
    id: "sl-on-1",
    shop_name: "Xiaomi Thailand",
    marketplace: "shopee",
    country: "TH",
    shop_url: "https://shopee.co.th/xiaomi.thailand",
    cashback_rate: 2.5,
    logo_url: null,
    programme: {
      offer_id: "o-shopee-th-cps",
      name: "Shopee TH - CPS",
      partner: "Involve Asia",
    },
    source: "admin",
    xtra_valid_from: null,
    xtra_valid_until: null,
    enabled: true,
    created_at: "2026-09-01T08:00:00.000Z",
    updated_at: "2026-10-15T08:00:00.000Z",
    orders_30d: 42,
    same_shop_orders_30d: 38,
  },
  {
    id: "sl-off-1",
    shop_name: "Uniqlo Official",
    marketplace: "lazada",
    country: "TH",
    shop_url: "https://www.lazada.co.th/shop/uniqlo",
    cashback_rate: 3,
    logo_url: null,
    programme: {
      offer_id: "o-lazada-th-cps",
      name: "Lazada TH - CPS",
      partner: "Involve Asia",
    },
    source: "involve_xtra",
    xtra_valid_from: null,
    xtra_valid_until: null,
    enabled: false,
    created_at: "2026-10-01T08:00:00.000Z",
    updated_at: "2026-10-01T08:00:00.000Z",
    orders_30d: null,
    same_shop_orders_30d: null,
  },
  {
    id: "sl-xtra-1",
    shop_name: "Samsung Official Store",
    marketplace: "shopee",
    country: "TH",
    shop_url: "https://shopee.co.th/samsung.official",
    cashback_rate: 4.5,
    logo_url: null,
    programme: {
      offer_id: "o-shopee-th-cps",
      name: "Shopee TH - CPS",
      partner: "Involve Asia",
    },
    source: "involve_xtra",
    xtra_valid_from: "2026-10-15T00:00:00.000Z",
    xtra_valid_until: "2026-11-30T00:00:00.000Z",
    enabled: true,
    created_at: "2026-10-10T08:00:00.000Z",
    updated_at: "2026-10-15T08:00:00.000Z",
    orders_30d: 12,
    same_shop_orders_30d: 10,
  },
];

let shops: ShopRow[] = SAMPLE_SHOPS.map((row) => ({ ...row }));
let seq = 100;

function isSuperAdmin(role: string | undefined): boolean {
  return role === "super_admin" || role === "superadmin";
}

function asObject(body: unknown): Record<string, unknown> {
  return body && typeof body === "object" && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

function programmeFor(offerId: string): ShopRow["programme"] {
  const found = PROGRAMMES.find((row) => row.offer_id === offerId);
  if (!found) return null;
  return {
    offer_id: found.offer_id,
    name: found.name,
    partner: found.partner,
  };
}

function listResponse(
  rows: ShopRow[],
  searchParams: URLSearchParams,
): MockApiResult {
  const marketplace = searchParams.get("marketplace");
  const country = searchParams.get("country")?.toUpperCase() ?? "";
  const search = (searchParams.get("search") ?? "").trim().toLowerCase();
  const enabled = searchParams.get("enabled");
  const page = Math.max(1, Number(searchParams.get("page") ?? "1") || 1);
  const limit = Math.min(
    100,
    Math.max(1, Number(searchParams.get("limit") ?? "20") || 20),
  );

  let filtered = rows;
  if (marketplace === "shopee" || marketplace === "lazada") {
    filtered = filtered.filter((row) => row.marketplace === marketplace);
  }
  if (country) {
    filtered = filtered.filter((row) => row.country === country);
  }
  if (search) {
    filtered = filtered.filter((row) =>
      row.shop_name.toLowerCase().includes(search),
    );
  }
  if (enabled === "true" || enabled === "false") {
    const want = enabled === "true";
    filtered = filtered.filter((row) => row.enabled === want);
  }

  const on = filtered.filter((row) => row.enabled).length;
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const start = (page - 1) * limit;
  return ok({
    data: filtered.slice(start, start + limit),
    total,
    on,
    page,
    limit,
    totalPages,
  });
}

function previewBody(country: string) {
  const planHash = "a".repeat(64);
  return {
    country,
    counts: { create: 1, update: 1, skip: 2 },
    skipped_by_reason: {
      unchanged: 1,
      admin_edited: 1,
    },
    create: [
      {
        involve_shop_id: 9001,
        shop_name: "New Xtra Shop",
        shop_url: `https://shopee.co.th/new.xtra.${country.toLowerCase()}`,
        cashback_rate: 5,
        xtra_valid_until: "2026-12-31T00:00:00.000Z",
      },
    ],
    update: [
      {
        id: "sl-xtra-1",
        involve_shop_id: 8801,
        shop_name: "Samsung Official Store",
        fields: ["cashback_rate", "xtra_valid_until"],
      },
    ],
    skip: [
      {
        involve_shop_id: 7701,
        shop_name: "Already Current Shop",
        reason: "unchanged",
        detail: "Already up to date",
      },
      {
        involve_shop_id: 7702,
        shop_name: "Admin Touched Shop",
        reason: "admin_edited",
        detail: "Edited by an admin after import",
      },
    ],
    truncated: false,
    plan_hash: planHash,
  };
}

/**
 * Answers `/admin/shop-links*`. Returns null for every other path so
 * mockApiCore can keep walking.
 */
export function tryMockShopLinksRequest(
  input: MockApiInput,
): MockApiResult | null {
  if (input.path[0] !== "admin" || input.path[1] !== "shop-links") {
    return null;
  }

  const m = input.method.toUpperCase();
  const state = stateFor(KEY);

  if (state === "error") {
    return fail(500, {
      statusCode: 500,
      message: "Internal server error",
    });
  }
  if (state === "refused") {
    return fail(403, {
      statusCode: 403,
      message: FORBIDDEN_MESSAGE,
      error: "Forbidden",
    });
  }

  const empty = state === "empty";
  const source = empty ? [] : shops;

  // GET /admin/shop-links
  if (m === "GET" && input.path.length === 2) {
    return listResponse(source, input.searchParams);
  }

  // GET /admin/shop-links/programmes
  if (
    m === "GET" &&
    input.path[2] === "programmes" &&
    input.path.length === 3
  ) {
    const marketplace = input.searchParams.get("marketplace");
    const country = (input.searchParams.get("country") ?? "").toUpperCase();
    const data = PROGRAMMES.filter((row) => {
      if (marketplace === "shopee") return row.offer_id.includes("shopee");
      if (marketplace === "lazada") return row.offer_id.includes("lazada");
      return true;
    }).filter((row) => {
      if (!country) return true;
      return row.name.toUpperCase().includes(` ${country}`);
    });
    return ok({ data });
  }

  // GET /admin/shop-links/:id
  if (m === "GET" && input.path.length === 3 && input.path[2]) {
    const found = source.find((row) => row.id === input.path[2]);
    if (!found) {
      return fail(404, { statusCode: 404, message: "Shop not found" });
    }
    return ok(found);
  }

  // Writes need Super Admin.
  if (!isSuperAdmin(input.role)) {
    return fail(403, {
      statusCode: 403,
      message: SUPERADMIN_ONLY_MESSAGE,
      error: "Forbidden",
    });
  }

  // POST /admin/shop-links/xtra-import/preview
  if (
    m === "POST" &&
    input.path[2] === "xtra-import" &&
    input.path[3] === "preview"
  ) {
    const body = asObject(input.body);
    const country = String(body.country ?? "TH").toUpperCase();
    return ok(previewBody(country));
  }

  // POST /admin/shop-links/xtra-import
  if (
    m === "POST" &&
    input.path[2] === "xtra-import" &&
    input.path.length === 3
  ) {
    const body = asObject(input.body);
    const country = String(body.country ?? "TH").toUpperCase();
    const planHash = String(body.plan_hash ?? "");
    if (planHash !== "a".repeat(64) || body.confirm !== true) {
      return fail(409, {
        statusCode: 409,
        message: "The import plan changed. Preview again.",
      });
    }
    if (!empty) {
      const created: ShopRow = {
        id: `sl-${++seq}`,
        shop_name: "New Xtra Shop",
        marketplace: "shopee",
        country,
        shop_url: `https://shopee.co.th/new.xtra.${country.toLowerCase()}`,
        cashback_rate: 5,
        logo_url: null,
        programme: programmeFor("o-shopee-th-cps"),
        source: "involve_xtra",
        xtra_valid_from: "2026-11-01T00:00:00.000Z",
        xtra_valid_until: "2026-12-31T00:00:00.000Z",
        enabled: false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      shops = [created, ...shops];
      shops = shops.map((row) =>
        row.id === "sl-xtra-1"
          ? {
              ...row,
              cashback_rate: 5,
              xtra_valid_until: "2026-12-31T00:00:00.000Z",
              updated_at: new Date().toISOString(),
            }
          : row,
      );
    }
    return ok({
      country,
      created: empty ? 0 : 1,
      updated: empty ? 0 : 1,
      skipped: 2,
      plan_hash: planHash,
    });
  }

  // POST /admin/shop-links
  if (m === "POST" && input.path.length === 2) {
    const body = asObject(input.body);
    const shopName = String(body.shop_name ?? "").trim();
    const shopUrl = String(body.shop_url ?? "").trim();
    const offerId = String(body.offer_id ?? "").trim();
    if (!shopName || !shopUrl || !offerId) {
      return fail(400, {
        statusCode: 400,
        message: "Shop name, shop link and programme are required.",
      });
    }
    const marketplace =
      body.marketplace === "lazada" ? "lazada" : ("shopee" as ShopMarketplace);
    const row: ShopRow = {
      id: `sl-${++seq}`,
      shop_name: shopName,
      marketplace,
      country: String(body.country ?? "TH").toUpperCase(),
      shop_url: shopUrl,
      cashback_rate: Number(body.cashback_rate ?? 0),
      logo_url: body.logo_url ? String(body.logo_url) : null,
      programme: programmeFor(offerId),
      source: "admin",
      xtra_valid_from: body.xtra_valid_from
        ? String(body.xtra_valid_from)
        : null,
      xtra_valid_until: body.xtra_valid_until
        ? String(body.xtra_valid_until)
        : null,
      enabled: Boolean(body.enabled),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    if (!empty) shops = [row, ...shops];
    return ok(row);
  }

  // PATCH /admin/shop-links/:id
  if (m === "PATCH" && input.path.length === 3 && input.path[2]) {
    const id = input.path[2];
    const index = shops.findIndex((row) => row.id === id);
    if (index < 0 || empty) {
      return fail(404, { statusCode: 404, message: "Shop not found" });
    }
    const body = asObject(input.body);
    const current = shops[index]!;
    const next: ShopRow = {
      ...current,
      ...(typeof body.shop_name === "string"
        ? { shop_name: body.shop_name.trim() }
        : {}),
      ...(body.marketplace === "shopee" || body.marketplace === "lazada"
        ? { marketplace: body.marketplace }
        : {}),
      ...(typeof body.country === "string"
        ? { country: body.country.toUpperCase() }
        : {}),
      ...(typeof body.shop_url === "string"
        ? { shop_url: body.shop_url.trim() }
        : {}),
      ...(typeof body.cashback_rate === "number"
        ? { cashback_rate: body.cashback_rate }
        : {}),
      ...(body.logo_url === null || typeof body.logo_url === "string"
        ? { logo_url: body.logo_url ? String(body.logo_url) : null }
        : {}),
      ...(typeof body.offer_id === "string"
        ? { programme: programmeFor(body.offer_id) }
        : {}),
      ...(body.xtra_valid_from === null ||
      typeof body.xtra_valid_from === "string"
        ? {
            xtra_valid_from: body.xtra_valid_from
              ? String(body.xtra_valid_from)
              : null,
          }
        : {}),
      ...(body.xtra_valid_until === null ||
      typeof body.xtra_valid_until === "string"
        ? {
            xtra_valid_until: body.xtra_valid_until
              ? String(body.xtra_valid_until)
              : null,
          }
        : {}),
      ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
      updated_at: new Date().toISOString(),
    };
    shops = shops.map((row, i) => (i === index ? next : row));
    return ok(next);
  }

  return fail(404, {
    message: `Mock endpoint not found: ${m} /${input.path.join("/")}`,
  });
}

/** Test helper: restore the sample set. */
export function __resetMockShopLinksForTest(): void {
  shops = SAMPLE_SHOPS.map((row) => ({ ...row }));
  seq = 100;
}
