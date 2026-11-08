import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { handleMockApiRequest } from "@/lib/mockApiCore";
import { __resetMockAdminV2BrandsMarketingForTest } from "@/lib/mockAdminV2BrandsMarketing";

/**
 * #5705: the canonical brand reads the pages make (`GET /brand` for No-offer
 * brands and Group links into a brand, `GET /brand/:id` behind "Switch off
 * brand" on a brand page) answered 404 in mock mode. The mock now answers them
 * in `BrandController.list` / `findOne`'s shape, from the Brands list mock's
 * brands and links, so the ids line up with every other brand page. The API's
 * keys are read from its source, so a rename there fails here.
 */
const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const source = (path: string) => readFileSync(resolve(REPO_ROOT, path), "utf8");
const SERVICE = "apps/api/src/brand/brand.service.ts";
const PRESENTATION = "apps/api/src/brand/brand-presentation.ts";
const SCHEMA = "apps/api/src/brand/schemas/brand.schema.ts";

const ID = "665f0c0ffee00000000b";
const SHOPEE = `${ID}1001`;
const AGODA = `${ID}1003`;
/** The parent the harness opens on /brands/parent/[id]: a brand with no link. */
const AISLE = `${ID}1007`;
const GOMINING = `${ID}1008`;

type Variant = Record<string, unknown> & { _id: string; countries: string };
type Brand = Record<string, unknown> & {
  _id: string;
  brand_name: string;
  variants: Variant[];
};
type BrandList = {
  data: Brand[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
};

function call(
  method: string,
  path: string,
  query = "",
  body?: unknown,
  role = "super_admin",
) {
  return handleMockApiRequest({
    method,
    path: path.split("/"),
    searchParams: new URLSearchParams(query),
    body,
    role,
  });
}

async function list(query: string) {
  const answer = await call("GET", "brand", query);
  expect(answer.status).toBe(200);
  return answer.body as BrandList;
}

function block(text: string, start: RegExp): string {
  const match = text.match(start);
  expect(match, `${start} not found`).toBeTruthy();
  return match![1];
}

afterEach(() => {
  __resetMockAdminV2BrandsMarketingForTest();
});

describe("mock API > GET /brand (BrandController.list)", () => {
  it("answers No-offer brands' read (page=1&limit=25&without_offer=true): only brands with no link, in the API's envelope", async () => {
    const body = await list("page=1&limit=25&without_offer=true");
    expect(Object.keys(body).sort()).toEqual(
      [
        ...block(
          source(SERVICE),
          /export interface BrandListResponse \{([\s\S]*?)\n\}/,
        ).matchAll(/^\s{2}([A-Za-z_]+)[?]?:/gm),
      ]
        .map((m) => m[1])
        .sort(),
    );
    expect(body.data.map((brand) => brand._id)).toEqual([AISLE, GOMINING]);
    expect(body.data.every((brand) => brand.variants.length === 0)).toBe(true);
    expect(body).toMatchObject({
      page: 1,
      limit: 25,
      total: 2,
      totalPages: 1,
    });
  });

  it("without_offer=false lists only brands with a link; no without_offer lists both, by name", async () => {
    const withLinks = await list("without_offer=false&limit=100");
    expect(withLinks.data.length).toBeGreaterThan(0);
    expect(withLinks.data.every((brand) => brand.variants.length > 0)).toBe(
      true,
    );
    expect(withLinks.data.map((b) => b._id)).not.toContain(AISLE);

    const every = await list("limit=100");
    expect(every.total).toBe(withLinks.total + 2);
    const names = every.data.map((brand) => brand.brand_name);
    expect(names).toEqual([...names].sort());
  });

  it("answers Group links' read (limit=100): every market's brands, their links the Brands list's own ids", async () => {
    const body = await list("limit=100");
    expect(body.limit).toBe(100);
    const shopee = body.data.find((brand) => brand._id === SHOPEE);
    expect(shopee?.brand_name).toBe("Shopee");
    const brandPages = (
      await call("GET", "admin/brand-pages", "country=TH&limit=100")
    ).body as {
      data: { brand_id: string | null; programmes: { offer_id: string }[] }[];
    };
    const shopeeRow = brandPages.data.find((row) => row.brand_id === SHOPEE);
    expect(shopeeRow).toBeDefined();
    // Every Thai link on the Brands list's Shopee row is one of its variants;
    // the Singapore link is listed too, as `GET /brand` has no country here.
    const variantIds = shopee!.variants.map((variant) => variant._id);
    for (const programme of shopeeRow!.programmes) {
      expect(variantIds).toContain(programme.offer_id);
    }
    expect(shopee!.variants.map((variant) => variant.countries)).toContain(
      "SG",
    );
    // Agoda is worldwide: its links say so, and the brand is global.
    const agoda = body.data.find((brand) => brand._id === AGODA);
    expect(agoda?.is_global).toBe(true);
    expect(agoda?.variants.every((v) => v.countries === "Global")).toBe(true);
  });

  it("honours page and limit, keeping the total and counting the pages", async () => {
    const every = await list("limit=100");
    const second = await list("page=2&limit=3");
    expect(second.data.map((brand) => brand._id)).toEqual(
      every.data.slice(3, 6).map((brand) => brand._id),
    );
    expect(second).toMatchObject({
      page: 2,
      limit: 3,
      total: every.total,
      totalPages: Math.ceil(every.total / 3),
    });
    // The API's defaults (page 1, 20 a page) and its 200 cap.
    expect(await list("")).toMatchObject({ page: 1, limit: 20 });
    expect((await list("limit=500")).limit).toBe(200);
  });

  it("matches search on the brand name, any case, and a country by its links (worldwide links count everywhere)", async () => {
    expect((await list("search=SHOP")).data.map((b) => b._id)).toEqual([
      SHOPEE,
    ]);
    const singapore = await list("country=SG&limit=100");
    expect(singapore.data.map((b) => b._id).sort()).toEqual(
      [SHOPEE, AGODA].sort(),
    );
    const shopeeSg = singapore.data.find((b) => b._id === SHOPEE)!;
    expect(shopeeSg.variants.map((v) => v.countries)).toEqual(["SG"]);
  });

  it("refuses a page or limit below 1 with the pipe's words", async () => {
    const answer = await call("GET", "brand", "page=0");
    expect(answer.status).toBe(400);
    expect((answer.body as { message: string }).message).toBe(
      "page must not be less than 1",
    );
    expect(
      (
        (await call("GET", "brand", "without_offer=yes")).body as {
          message: string;
        }
      ).message,
    ).toBe("without_offer must be a boolean string");
  });

  it("is a viewer's read, as the API's @Roles('viewer')", async () => {
    expect((await call("GET", "brand", "", undefined, "viewer")).status).toBe(
      200,
    );
  });

  it("sends each variant with the list's own fields (the API's select) and the brand's presentation", async () => {
    const service = source(SERVICE);
    const listBody = service.slice(
      service.indexOf("  async list("),
      service.indexOf("  async findOne("),
    );
    const selected = block(listBody, /\.select\(\s*'([^']+)'/).split(/\s+/);
    const presented = [
      ...block(
        source(PRESENTATION),
        /return \{\s*\.\.\.safeIntegration,([\s\S]*?)\.\.\.\(canonical/,
      ).matchAll(/^\s+([a-z_]+)(?:: [a-z_]+)?,$/gm),
    ].map((m) => m[1]);
    expect(presented).toEqual(
      expect.arrayContaining(["logo", "logo_desktop", "banner_mobile"]),
    );
    const body = await list("limit=100");
    const expected = [...new Set([...selected, ...presented])].sort();
    for (const brand of body.data) {
      for (const variant of brand.variants) {
        expect(Object.keys(variant).sort()).toEqual(expected);
      }
    }
  });

  it("sends each brand with Brand fields only, and the ones the schema defaults always", async () => {
    const schema = block(source(SCHEMA), /export class Brand \{([\s\S]*?)\n\}/);
    const fields = new Set(
      [...schema.matchAll(/^\s{2}([a-z_]+)[!?]?:/gm)].map((m) => m[1]),
    );
    expect(fields.has("brand_name")).toBe(true);
    const meta = ["_id", "createdAt", "updatedAt", "__v", "variants"];
    const body = await list("limit=100");
    for (const brand of body.data) {
      const extra = Object.keys(brand).filter(
        (key) => !fields.has(key) && !meta.includes(key),
      );
      expect(extra).toEqual([]);
      for (const key of [
        "brand_name",
        "brand_slug",
        "is_global",
        "categories",
        "shop_visible",
        "fulfillment_owner",
        "disabled",
        "route_mode",
      ]) {
        expect(brand).toHaveProperty(key);
      }
      expect(brand.disabled).toBe(false);
    }
  });
});

describe("mock API > GET /brand/:id (BrandController.findOne)", () => {
  it("answers Shopee, the brand page's brand, with every link and its routes", async () => {
    const answer = await call("GET", `brand/${SHOPEE}`);
    expect(answer.status).toBe(200);
    const brand = answer.body as Brand & { routes: unknown[] };
    expect(brand._id).toBe(SHOPEE);
    expect(brand.brand_name).toBe("Shopee");
    expect(brand.routes).toEqual([]);
    const listed = (await list("limit=100")).data.find((b) => b._id === SHOPEE);
    expect(brand.variants.map((v) => v._id).sort()).toEqual(
      listed!.variants.map((v) => v._id).sort(),
    );
    expect(brand).not.toHaveProperty("switched_off");
  });

  it("answers a brand with no link too, and 404 / 400 in the API's words", async () => {
    expect((await call("GET", `brand/${AISLE}`)).status).toBe(200);
    const missing = await call("GET", `brand/${ID}9999`);
    expect(missing.status).toBe(404);
    expect((missing.body as { message: string }).message).toBe(
      "Brand not found.",
    );
    const bad = await call("GET", "brand/not-an-id");
    expect(bad.status).toBe(400);
    expect((bad.body as { message: string }).message).toBe("Invalid brand id.");
  });

  it("carries the switch-off record after PATCH /brand/:id/switch, and drops it once switched on", async () => {
    const off = await call("PATCH", `brand/${SHOPEE}/switch`, "", {
      on: false,
      reason: "Partner paused the program",
    });
    expect(off.status).toBe(200);
    const read = (await call("GET", `brand/${SHOPEE}`)).body as Brand;
    expect(read.switched_off).toMatchObject({
      reason: "Partner paused the program",
      program_count: expect.any(Number),
    });
    expect(read.disabled).toBe(false);

    await call("PATCH", `brand/${SHOPEE}/switch`, "", { on: true });
    expect((await call("GET", `brand/${SHOPEE}`)).body).not.toHaveProperty(
      "switched_off",
    );
  });

  it("leaves the brand's other reads to their own answers", async () => {
    expect(
      (await call("GET", "brand/shop-slug-check", "slug=shopee")).status,
    ).toBe(200);
  });
});
