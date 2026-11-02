import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BrandPageView } from "@/types/brandPages";

import {
  resetMockBrandProgramOrder,
  tryMockBrandProgramOrderRequest,
} from "./mockBrandProgramOrder";

const SHOPEE = "665f0c0ffee00000000b1001";
const ZALORA = "665f0c0ffee00000000b1006";
const id = (n: string) => `665f0c0ffee00000000b${n}`;

function call(
  method: string,
  path: string,
  body?: Record<string, unknown>,
): { status: number; body: unknown } | null {
  return tryMockBrandProgramOrderRequest({
    method,
    path: path.split("/"),
    searchParams: new URLSearchParams(),
    body,
    role: "super_admin",
  });
}

const page = (r: { status: number; body: unknown } | null) =>
  r?.body as BrandPageView;
const places = (view: BrandPageView) =>
  view.programmes.map((p) => [p.name, p.place, p.is_main]);

beforeEach(() => {
  resetMockBrandProgramOrder();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("mock brand page and program order (#4537)", () => {
  it("answers Shopee's Thailand tab in its saved order, the Primary first", () => {
    const r = call("GET", `admin/brand-pages/${SHOPEE}/TH`);
    expect(r?.status).toBe(200);
    expect(places(page(r))).toEqual([
      ["Shopee TH - CPS", 0, true],
      ["Shopee TH - App", 1, false],
      ["Shopee TH - KOL", 2, false],
      ["Shopee TH - Coupons", 3, false],
      ["Shopee TH - New", 4, false],
      ["Shopee TH - Mall", 5, false],
    ]);
    expect(page(r).program_order).toMatchObject({
      country: "TH",
      saved: true,
      primary_offer_id: id("0001"),
    });
    expect(page(r).customer_rate).toBe(15);
  });

  it("moves a program and shifts the others by one", () => {
    const r = call("PUT", `admin/brand-pages/${SHOPEE}/TH/order`, {
      offer_id: id("0005"),
      place: 1,
    });
    expect(r?.status).toBe(200);
    expect(page(r).programmes.map((p) => p.name)).toEqual([
      "Shopee TH - CPS",
      "Shopee TH - New",
      "Shopee TH - App",
      "Shopee TH - KOL",
      "Shopee TH - Coupons",
      "Shopee TH - Mall",
    ]);
    expect(page(r).program_order?.set_by).toBe("admin.ad");
  });

  it("makes a live program Primary, and customers see its rate", () => {
    const r = call("PUT", `admin/brand-pages/${SHOPEE}/TH/order`, {
      offer_id: id("0002"),
      place: 0,
    });
    expect(page(r).program_order?.primary_offer_id).toBe(id("0002"));
    expect(page(r).customer_rate).toBe(3.5);
  });

  it("refuses a program that is not live as Primary, with the API's words", () => {
    const r = call("PUT", `admin/brand-pages/${SHOPEE}/TH/order`, {
      offer_id: id("0004"),
      place: 0,
    });
    expect(r?.status).toBe(409);
    expect(r?.body).toMatchObject({
      statusCode: 409,
      message: "Only a live programme can be the Primary. Switch it on first.",
    });
    expect(
      places(page(call("GET", `admin/brand-pages/${SHOPEE}/TH`)))[0],
    ).toEqual(["Shopee TH - CPS", 0, true]);
  });

  it("refuses a place past the last program, and an order on the All tab", () => {
    expect(
      call("PUT", `admin/brand-pages/${SHOPEE}/TH/order`, {
        offer_id: id("0002"),
        place: 6,
      })?.body,
    ).toMatchObject({ message: "Pick a place from Primary to 6th." });
    expect(
      call("PUT", `admin/brand-pages/${SHOPEE}/ALL/order`, {
        offer_id: id("0002"),
        place: 0,
      })?.status,
    ).toBe(400);
  });

  it("asks for a Primary first where a country has none (Zalora, two partners)", () => {
    const view = page(call("GET", `admin/brand-pages/${ZALORA}/TH`));
    expect(view.program_order).toMatchObject({
      saved: false,
      primary_offer_id: null,
    });
    expect(view.countries_without_main).toEqual(["TH"]);
    expect(
      call("PUT", `admin/brand-pages/${ZALORA}/TH/order`, {
        offer_id: id("0016"),
        place: 1,
      })?.body,
    ).toMatchObject({
      message:
        "Choose the Primary in Thailand first. Then set 2nd, 3rd and so on.",
    });
    const picked = call("PUT", `admin/brand-pages/${ZALORA}/TH/order`, {
      offer_id: id("0017"),
      place: 0,
    });
    expect(page(picked).program_order).toMatchObject({
      saved: true,
      primary_offer_id: id("0017"),
    });
  });

  it("makes the first program listed Primary where a country has none, as the API (#4537 review)", () => {
    const view = page(call("GET", `admin/brand-pages/${ZALORA}/TH`));
    // Today's order lists the best rate first.
    expect(view.programmes[0].offer_id).toBe(id("0016"));
    const picked = call("PUT", `admin/brand-pages/${ZALORA}/TH/order`, {
      offer_id: id("0016"),
      place: 0,
    });
    expect(page(picked).program_order).toMatchObject({
      saved: true,
      primary_offer_id: id("0016"),
    });
    expect(page(picked).countries_without_main).toEqual([]);
  });

  it("saves an order not saved yet as shown, and leaves a saved one alone", () => {
    const sg = page(call("GET", `admin/brand-pages/${SHOPEE}/SG`));
    expect(sg.program_order).toMatchObject({
      saved: false,
      primary_offer_id: id("0015"),
    });
    const kept = call("PUT", `admin/brand-pages/${SHOPEE}/SG/order`, {
      offer_id: id("0015"),
      place: 0,
    });
    expect(page(kept).program_order).toMatchObject({
      saved: true,
      primary_offer_id: id("0015"),
      set_by: "admin.ad",
    });

    const th = call("PUT", `admin/brand-pages/${SHOPEE}/TH/order`, {
      offer_id: id("0002"),
      place: 1,
    });
    expect(page(th).program_order?.set_by).toBe("nok.s");
  });

  it("draws the Primary paused, with the 2nd in use", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "brand-page:primary-paused");
    const view = page(call("GET", `admin/brand-pages/${SHOPEE}/TH`));
    expect(places(view).slice(0, 2)).toEqual([
      ["Shopee TH - CPS", 0, false],
      ["Shopee TH - App", 1, true],
    ]);
    expect(view.programmes[0].state).toBe("hidden_by_partner");
    // The 2nd is in use in Thailand; the Primary is still the Primary.
    expect(view.programmes[0].primary_in).toEqual(["TH"]);
    expect(view.programmes[1]).toMatchObject({
      main_in: ["TH"],
      primary_in: [],
    });
  });

  it("draws the read failing and the save refused", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "brand-page:error");
    expect(call("GET", `admin/brand-pages/${SHOPEE}/TH`)?.status).toBe(500);
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "brand-page:refused");
    expect(
      call("PUT", `admin/brand-pages/${SHOPEE}/TH/order`, {
        offer_id: id("0002"),
        place: 0,
      })?.status,
    ).toBe(403);
  });

  it("leaves other brands and routes to the other mocks", () => {
    expect(call("GET", "admin/brand-pages/summary")).toBeNull();
    expect(call("GET", `admin/brand-pages/${id("9999")}/TH`)).toBeNull();
  });
});
