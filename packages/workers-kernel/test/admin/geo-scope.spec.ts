import { describe, expect, it } from "vitest";

import { sanitisedErrorBody } from "../../src/admin/envelope.ts";
import {
  ADMIN_GEO_GLOBAL_REFUSED,
  ADMIN_GEO_OUT_OF_SCOPE,
  assertCanMutateGlobal,
  assertInScope,
  clampRequestedCountry,
  clampRequestedMarket,
  HQ_ACCESS,
  HQ_SCOPE,
  isEmptyCountryAssignment,
  parseAdminGeoScope,
  parseMarketListFilter,
  resolveAccessFromUser,
  resolveCountrySet,
  SEA_ADMIN_REGION,
  toIso2Server,
  type AdminGeoAccess,
} from "../../src/admin/geo-scope.ts";
import { NestHttpException } from "../../src/admin/nest-exception.ts";
import { importNest, nestStringLiterals } from "./nest-source.ts";

// Cases follow apps/api/src/admin/scope/admin-geo-scope.spec.ts.
const sea = [SEA_ADMIN_REGION];

function refusal(run: () => void) {
  try {
    run();
    return null;
  } catch (error) {
    if (!(error instanceof NestHttpException)) throw error;
    return sanitisedErrorBody(error, "/admin/floating-widget/VN");
  }
}

describe("parseAdminGeoScope", () => {
  it("given a missing scope or an unknown kind > then HQ, so legacy admins keep working", () => {
    for (const value of [undefined, null, "country", 7, [], {}, { kind: "unknown" }, { kind: "HQ" }, { kind: "Country", countryCodes: ["TH"] }, { kind: null }]) {
      expect(parseAdminGeoScope(value), JSON.stringify(value)).toEqual(HQ_SCOPE);
    }
  });

  it("given an incomplete assignment > then it stays scoped with nothing in it, never HQ", () => {
    expect(parseAdminGeoScope({ kind: "country" })).toEqual({ kind: "country", countryCodes: [] });
    expect(parseAdminGeoScope({ kind: "region", regionIds: "sea" })).toEqual({ kind: "region", regionIds: [] });
  });

  it("given stored codes and region ids > then codes canonicalised and deduplicated, ids trimmed", () => {
    expect(parseAdminGeoScope({ kind: "country", countryCodes: ["th", "Vietnam", "TH", 5, " "] })).toEqual({ kind: "country", countryCodes: ["TH", "VN"] });
    expect(parseAdminGeoScope({ kind: "region", regionIds: [" sea ", "", 3] })).toEqual({ kind: "region", regionIds: ["sea"] });
  });
});

describe("resolveCountrySet and resolveAccessFromUser", () => {
  it("given each kind > then all for HQ, the region's union, the assigned codes, or empty for an unknown region", () => {
    expect(resolveCountrySet(HQ_SCOPE, sea)).toBe("all");
    expect(resolveCountrySet(null, sea)).toBe("all");
    expect(resolveCountrySet({ kind: "region", regionIds: ["sea"] }, sea)).toEqual(["TH", "VN", "PH", "LA"]);
    expect(resolveCountrySet({ kind: "country", countryCodes: ["TH"] }, sea)).toEqual(["TH"]);
    expect(resolveCountrySet({ kind: "region", regionIds: ["eu"] }, sea)).toEqual([]);
  });

  it("given request.user > then its stored scope decides; no scope is HQ", () => {
    expect(resolveAccessFromUser({}, sea)).toEqual(HQ_ACCESS);
    expect(resolveAccessFromUser(undefined, sea)).toEqual(HQ_ACCESS);
    expect(resolveAccessFromUser({ scope: { kind: "country", countryCodes: [] } }, sea)).toEqual({
      scope: { kind: "country", countryCodes: [] },
      countrySet: [],
    });
    expect(isEmptyCountryAssignment(resolveAccessFromUser({ scope: { kind: "country" } }, sea).countrySet)).toBe(true);
  });
});

describe("clampRequestedCountry / clampRequestedMarket", () => {
  const th = ["TH"] as const;

  it("given HQ > then an explicit filter is kept and anything unparseable is ignored", () => {
    expect(clampRequestedCountry("Vietnam", "all")).toEqual({ kind: "value", value: "Vietnam" });
    expect(clampRequestedMarket(" vn ", "all")).toEqual({ kind: "value", value: "VN" });
    expect(clampRequestedMarket("Vietnam", "all")).toEqual({ kind: "unrestricted" });
    expect(clampRequestedMarket(undefined, "all")).toEqual({ kind: "unrestricted" });
  });

  it("given a TH assignment > then a VN filter cannot widen it, and a TH filter is kept", () => {
    expect(clampRequestedCountry("Vietnam", th)).toEqual({ kind: "empty" });
    expect(clampRequestedCountry("VN", th)).toEqual({ kind: "empty" });
    expect(clampRequestedCountry("Thailand", th)).toEqual({ kind: "value", value: "Thailand" });
    expect(clampRequestedMarket("VN", th)).toEqual({ kind: "empty" });
    expect(clampRequestedMarket("TH", th)).toEqual({ kind: "value", value: "TH" });
    expect(clampRequestedMarket("Thailand", th)).toEqual({ kind: "empty" });
    expect(clampRequestedMarket("  ", th)).toEqual({ kind: "unrestricted" });
    expect(clampRequestedMarket(null, [])).toEqual({ kind: "unrestricted" });
    expect(clampRequestedMarket("TH", [])).toEqual({ kind: "empty" });
  });
});

describe("assertInScope and assertCanMutateGlobal", () => {
  it("given a write outside the assignment > then 403 with the API's text", () => {
    expect(refusal(() => assertInScope(["VN"], ["TH"]))).toEqual({ statusCode: 403, message: ADMIN_GEO_OUT_OF_SCOPE, path: "/admin/floating-widget/VN" });
    expect(refusal(() => assertInScope(["TH", "VN"], ["TH"]))).toMatchObject({ statusCode: 403 });
    // Worldwide markers alone are not inside any assignment.
    expect(refusal(() => assertInScope(["GLOBAL", "International"], ["TH"]))).toMatchObject({ statusCode: 403 });
    expect(refusal(() => assertInScope([], ["TH"]))).toMatchObject({ statusCode: 403 });
    expect(refusal(() => assertInScope(["TH"], []))).toMatchObject({ statusCode: 403 });
  });

  it("given a write inside the assignment, or HQ > then it passes", () => {
    expect(refusal(() => assertInScope(["th", "GLOBAL"], ["TH"]))).toBeNull();
    expect(refusal(() => assertInScope(["Thailand"], ["TH"]))).toBeNull();
    expect(refusal(() => assertInScope(["VN"], "all"))).toBeNull();
    expect(refusal(() => assertInScope([], "all"))).toBeNull();
  });

  it("given a country team > then worldwide settings are refused; HQ and region leads pass", () => {
    const country: AdminGeoAccess = { scope: { kind: "country", countryCodes: ["TH"] }, countrySet: ["TH"] };
    expect(refusal(() => assertCanMutateGlobal(country))).toEqual({ statusCode: 403, message: ADMIN_GEO_GLOBAL_REFUSED, path: "/admin/floating-widget/VN" });
    expect(refusal(() => assertCanMutateGlobal(HQ_ACCESS))).toBeNull();
    expect(refusal(() => assertCanMutateGlobal({ scope: { kind: "region", regionIds: ["sea"] }, countrySet: ["TH", "VN"] }))).toBeNull();
  });

  it("given the helpers' source > then both texts are the API's", () => {
    const literals = nestStringLiterals("admin/scope/admin-geo-scope.ts");
    expect(literals).toContain(ADMIN_GEO_OUT_OF_SCOPE);
    expect(literals).toContain(ADMIN_GEO_GLOBAL_REFUSED);
  });
});

describe("toIso2Server and parseMarketListFilter (utils/country.ts, utils/market.ts)", () => {
  const corpus = [
    undefined,
    null,
    "",
    "  ",
    "th",
    " Th ",
    "Thailand",
    " thailand ",
    "THAILAND",
    "Vietnam",
    "Viet Nam",
    "korea, republic of",
    "Hong Kong",
    "united states of america",
    "International",
    "GLOBAL",
    "tha",
    "T",
    "constructor",
    "toString",
    "x1",
    "1x",
    "ไทย",
  ];

  it("given the API's own functions > then the same canonical codes", async () => {
    const country = await importNest<{ toIso2Server(value: string | null | undefined): string }>("utils/country.ts");
    const market = await importNest<{ parseMarketListFilter(value: unknown): string | undefined }>("utils/market.ts");
    for (const value of corpus) {
      expect(toIso2Server(value), String(value)).toBe(country.toIso2Server(value));
      expect(parseMarketListFilter(value), String(value)).toBe(market.parseMarketListFilter(value));
    }
    for (const value of [7, {}, ["TH"]]) expect(parseMarketListFilter(value)).toBe(market.parseMarketListFilter(value));
  });

  it("given the compiled region > then SEA is the API's compiled launch countries", () => {
    expect(SEA_ADMIN_REGION).toEqual({ slug: "sea", label: "Southeast Asia", countryCodes: ["TH", "VN", "PH", "LA"] });
  });
});
