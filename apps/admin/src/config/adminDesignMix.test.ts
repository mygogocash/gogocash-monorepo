import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN_DESIGN_MIX_PIECES,
  isAdminDesignMixOn,
  resolveAdminDesignMix,
} from "./adminDesignMix";

// Fail-closed, unlike the customer app's design mix: an unset value must keep
// every lane on the old admin until the owner turns a piece on.

afterEach(() => vi.unstubAllEnvs());

describe("resolveAdminDesignMix", () => {
  it.each([undefined, "", "   ", "none", "NONE", " none "])(
    "given %j > then nothing is on",
    (value) => {
      expect(resolveAdminDesignMix(value).size).toBe(0);
    },
  );

  it('given "all" > then every piece is on', () => {
    expect([...resolveAdminDesignMix("all")]).toEqual([
      ...ADMIN_DESIGN_MIX_PIECES,
    ]);
  });

  it("given a piece name with stray whitespace and case > then it is on", () => {
    expect(resolveAdminDesignMix(" Frame ").has("frame")).toBe(true);
    expect(resolveAdminDesignMix("ALL").has("frame")).toBe(true);
  });

  it("given a comma list with unknown names > then only known pieces are on", () => {
    const mix = resolveAdminDesignMix("table, frame ,nope");
    expect([...mix]).toEqual(["frame"]);
  });

  it("given the redesign's pages > then each has exactly one piece", () => {
    expect([...ADMIN_DESIGN_MIX_PIECES]).toEqual([
      "frame",
      "withdraw",
      "member",
      "rewards",
      "missing",
      "brands",
      "create-brand",
      "dashboard",
      "fee",
      "merge",
      "executive-overview",
      "platform-activity",
      "customer-inbox",
      "referral-payouts",
      "contested",
      "cash-flow",
      "transactions",
      "held",
      "untagged",
      "rejection-notes",
      "conversions",
      "created-conversions",
      "refresh",
      "linked-records",
      "unclaimed",
      "coupon-insight",
      "shop-orders-watch",
      "test-orders",
      "add-conversion",
      "mycashback-users",
      "credit-score",
      "membership",
      "subscription",
      "gogopass",
      "product-access",
      "no-offer-brands",
      "top-brands",
      "landing-rails",
      "category",
      "discover",
      "search-rules",
      "commission",
      "program-rules",
      "terms",
      "marketplace-shops",
      "tracking-links",
      "stuck-links",
      "tracking-liveness",
      "bulk-attach",
      "referral-program",
      "referral-offer",
      "invite-funnel",
      "invite-claims",
      "coupons",
      "fee-coupons",
      "campaigns",
      "flash-sale",
      "home-banner",
      "page-banners",
      "popups",
      "popup-status",
      "floating-widget",
      "quest-home",
      "quest-list",
      "create-quest",
      "edit-quest",
      "quest-tasks",
      "quest-winners",
      "rank-prizes",
      "give-points",
      "sponsors",
      "store-overview",
      "store-banners",
      "store-shops",
      "store-products",
      "store-inventory",
      "store-orders",
      "markets",
      "sign-in-options",
      "legal",
      "feature-status",
      "partner-apps",
      "admin-users",
      "roles",
      "alert-routing",
      "transactional-emails",
      "admin-guide",
      "auth",
      "errors",
      "account",
      "motion-extras",
      "section-overview",
      "classic-skin",
      "loopo",
    ]);
    expect([...resolveAdminDesignMix("frame, withdraw")]).toEqual([
      "frame",
      "withdraw",
    ]);
  });

  it("given the registered pieces > then there are 93, all unique, lowercase kebab-case, and none is a reserved word", () => {
    const pieces: string[] = [...ADMIN_DESIGN_MIX_PIECES];
    expect(pieces).toHaveLength(93);
    expect(new Set(pieces).size).toBe(93);
    expect(pieces.filter((name) => !/^[a-z]+(-[a-z]+)*$/.test(name))).toEqual(
      [],
    );
    expect(pieces).not.toContain("all");
    expect(pieces).not.toContain("none");
  });

  it("given a v2 piece listed with a v1 piece > then both are on", () => {
    expect([...resolveAdminDesignMix("brands, top-brands")]).toEqual([
      "brands",
      "top-brands",
    ]);
  });

  it("given only unknown names > then nothing is on", () => {
    expect(resolveAdminDesignMix("table,frames").size).toBe(0);
  });

  it("given none listed beside a piece > then none wins", () => {
    expect(resolveAdminDesignMix("frame,none").size).toBe(0);
  });
});

describe("isAdminDesignMixOn", () => {
  it("given the env unset > then the frame is off", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", undefined);
    expect(isAdminDesignMixOn("frame")).toBe(false);
  });

  it('given the env "frame" > then the frame is on', () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    expect(isAdminDesignMixOn("frame")).toBe(true);
  });

  it('given the env "all" > then the frame is on', () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    expect(isAdminDesignMixOn("frame")).toBe(true);
  });

  // #5485: Create brand, Group links and Pending review (#3513) switch on
  // their own piece, so the Brands production switch keeps them classic.
  it.each([
    [undefined, false],
    ["frame,brands", false],
    ["frame,create-brand", true],
    ["all", true],
  ])('given the env %j > then "create-brand" is %s', (value, on) => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", value);
    expect(isAdminDesignMixOn("create-brand")).toBe(on);
  });
});

const ADMIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (relPath: string): string =>
  readFileSync(resolve(ADMIN_ROOT, relPath), "utf8");

describe("build wiring", () => {
  // Next inlines NEXT_PUBLIC_* at build time, and only a direct static read is
  // inlined: process.env[name] would be undefined in the browser.
  it("reads the env as a direct static property", () => {
    expect(read("src/config/adminDesignMix.ts")).toContain(
      "process.env.NEXT_PUBLIC_ADMIN_DESIGN_MIX",
    );
  });

  // Railway hands service variables only to ARGs the Dockerfile declares. The
  // ARG carries no default, so the image itself never turns a piece on.
  it("the admin Dockerfile declares the ARG and exports it as ENV", () => {
    const dockerfile = read("Dockerfile");
    expect(dockerfile).toContain("ARG NEXT_PUBLIC_ADMIN_DESIGN_MIX\n");
    expect(dockerfile).toContain(
      "ENV NEXT_PUBLIC_ADMIN_DESIGN_MIX=$NEXT_PUBLIC_ADMIN_DESIGN_MIX",
    );
  });

  it("the Railway runbook documents the variable", () => {
    expect(read("../../docs/railway-env-matrix.md")).toContain(
      "NEXT_PUBLIC_ADMIN_DESIGN_MIX",
    );
  });
});
