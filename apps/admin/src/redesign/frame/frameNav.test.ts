import { afterEach, describe, expect, it, vi } from "vitest";

import { isNavSubItemVisible, navItems } from "@/layout/AppSidebarContent";
import type { Permission } from "@/lib/rbac";

import {
  FRAME_SECTIONS,
  frameBreadcrumbTrail,
  resolveFrameLocation,
  visibleFrameSections,
  type FrameNavSection,
} from "./frameNav";

afterEach(() => vi.unstubAllEnvs());

/** Every page today's sidebar can open: top-level links and every sub-item. */
function sidebarPaths(): string[] {
  return navItems.flatMap((item) => [
    ...(item.path ? [item.path] : []),
    ...(item.subItems ?? []).map((sub) => sub.path),
  ]);
}

function framePaths(sections: readonly FrameNavSection[]): string[] {
  return sections.flatMap((section) =>
    section.groups.flatMap((group) => group.items.map((item) => item.path)),
  );
}

function labels(sections: readonly FrameNavSection[]): string[] {
  return sections.flatMap((section) =>
    section.groups.flatMap((group) => group.items.map((item) => item.label)),
  );
}

const allowAll = () => true;

describe("FRAME_SECTIONS > coverage against today's sidebar", () => {
  it("every sidebar page appears in exactly one frame item", () => {
    const frame = framePaths(FRAME_SECTIONS);
    for (const path of sidebarPaths()) {
      expect(
        frame.filter((p) => p === path),
        `sidebar page ${path}`,
      ).toHaveLength(1);
    }
  });

  it("every frame item opens a page the sidebar already has (no invented routes)", () => {
    const sidebar = new Set(sidebarPaths());
    for (const path of framePaths(FRAME_SECTIONS)) {
      expect(sidebar.has(path), `frame item ${path}`).toBe(true);
    }
  });

  it("leaves out GoGoPass, which the board lists but no menu page backs", () => {
    expect(labels(FRAME_SECTIONS)).not.toContain("GoGoPass");
  });
});

describe("FRAME_SECTIONS > shape follows the board", () => {
  it("lists the six sections in the board's order", () => {
    expect(FRAME_SECTIONS.map((s) => [s.key, s.label])).toEqual([
      ["home", "Overview"],
      ["money", "Money"],
      ["members", "Members"],
      ["brands", "Brands and catalog"],
      ["growth", "Growth"],
      ["settings", "Settings"],
    ]);
  });

  it("groups each section as the board does", () => {
    expect(
      FRAME_SECTIONS.map((s) => [s.key, s.groups.map((g) => g.title)]),
    ).toEqual([
      ["home", ["Overview"]],
      ["money", ["Payouts", "Conversions", "Investigate"]],
      ["members", ["Members", "Plans", "Support"]],
      ["brands", ["Brands", "Commerce", "Discovery", "Partners"]],
      ["growth", ["Banners", "Engagement", "Coupons", "Referral"]],
      ["settings", ["Platform", "Access", "Compliance"]],
    ]);
  });

  it("labels the catalog's own banners and shops apart from Shopee / Lazada shops", () => {
    const commerce = FRAME_SECTIONS.find(
      (s) => s.key === "brands",
    )?.groups.find((g) => g.title === "Commerce");
    const byPath = new Map(commerce?.items.map((i) => [i.path, i.label]));
    expect(byPath.get("/shops")).toBe("Shops (Shopee / Lazada)");
    expect(byPath.get("/catalog/shops")).toBe("Catalog shops");
    expect(byPath.get("/catalog/banners")).toBe("Catalog banners");
  });
});

describe("resolveFrameLocation", () => {
  const where = (pathname: string, search = "") => {
    const hit = resolveFrameLocation(FRAME_SECTIONS, pathname, search);
    return hit ? [hit.section.key, hit.group.title, hit.item.label] : null;
  };

  it("given a tab query > then the item carrying that query wins", () => {
    expect(where("/brands", "tab=commission")).toEqual([
      "brands",
      "Brands",
      "Commission",
    ]);
    expect(where("/brands", "?tab=commission")).toEqual([
      "brands",
      "Brands",
      "Commission",
    ]);
  });

  it("given extra params beside the tab > then the tab item still wins", () => {
    expect(where("/brands", "page=2&tab=policy")?.[2]).toBe("Policy");
  });

  it("given no query or an unknown tab > then the plain item wins", () => {
    expect(where("/brands")?.[2]).toBe("Brands");
    expect(where("/brands", "tab=nope")?.[2]).toBe("Brands");
    expect(where("/conversion", "tab=created")?.[2]).toBe(
      "Created conversions",
    );
    expect(where("/conversion")?.[2]).toBe("Conversion lists");
  });

  it("given a detail page > then the longest segment prefix wins", () => {
    expect(where("/users/123")).toEqual([
      "members",
      "Members",
      "GoGoCash users",
    ]);
    expect(where("/users/mycashback/abc")?.[2]).toBe("MyCashBack users");
    expect(where("/users/mycashback/contested")?.[2]).toBe(
      "MyCashBack contested",
    );
    // Not under /brands/create-brand, and the tab items never act as prefixes.
    expect(where("/brands/652a3ed1d92d82000b8b5035")?.[2]).toBe("Brands");
  });

  it("given a path that only shares letters with an item > then nothing matches", () => {
    expect(where("/brandsx")).toBeNull();
    expect(where("/")).toBeNull();
    expect(where("/nowhere/at/all")).toBeNull();
  });
});

describe("frameBreadcrumbTrail", () => {
  it("given a group named like its section > then the crumb shows once (Overview › Platform dashboard)", () => {
    const location = resolveFrameLocation(FRAME_SECTIONS, "/dashboard", "");
    expect(frameBreadcrumbTrail(location)).toEqual([
      "Overview",
      "Platform dashboard",
    ]);
  });

  it("given a group with its own name > then section, group and page (Money › Payouts › Withdraw)", () => {
    const location = resolveFrameLocation(FRAME_SECTIONS, "/withdraw", "");
    expect(frameBreadcrumbTrail(location)).toEqual([
      "Money",
      "Payouts",
      "Withdraw",
    ]);
  });

  it("given no menu location > then no crumbs", () => {
    expect(frameBreadcrumbTrail(null)).toEqual([]);
  });
});

describe("visibleFrameSections > uses the sidebar's own gates", () => {
  it("given every permission > then the whole menu shows", () => {
    expect(framePaths(visibleFrameSections(allowAll, "superadmin"))).toEqual(
      framePaths(FRAME_SECTIONS),
    );
  });

  it("given an item's permission is missing > then only that item goes", () => {
    const sections = visibleFrameSections(
      (p: Permission) => p !== "withdraw:view",
      "superadmin",
    );
    const payouts = sections
      .find((s) => s.key === "money")
      ?.groups.find((g) => g.title === "Payouts");
    expect(payouts?.items.map((i) => i.path)).not.toContain("/withdraw");
    expect(payouts?.items.map((i) => i.path)).toContain("/referral-payouts");
  });

  it("given a top-level page's own permission is missing > then its group goes", () => {
    const sections = visibleFrameSections(
      (p: Permission) => p !== "legal:view",
      "superadmin",
    );
    const settings = sections.find((s) => s.key === "settings");
    expect(settings?.groups.map((g) => g.title)).toEqual([
      "Platform",
      "Access",
    ]);
  });

  it("given no permissions at all > then only the ungated page is left", () => {
    const sections = visibleFrameSections(() => false, "viewer");
    expect(sections.map((s) => s.key)).toEqual(["home"]);
    expect(framePaths(sections)).toEqual(["/feature-status"]);
  });

  it("given a role floor item > then it follows meetsApiRoleFloor", () => {
    const contested = "/users/mycashback/contested";
    const usersOnly = (p: Permission) => p === "users:view";
    // Built-in tiers pass on rank alone.
    expect(framePaths(visibleFrameSections(usersOnly, "admin"))).toContain(
      contested,
    );
    expect(framePaths(visibleFrameSections(usersOnly, "viewer"))).not.toContain(
      contested,
    );
    // A custom role needs the item's permission.
    expect(
      framePaths(visibleFrameSections(usersOnly, "ops-lead")),
    ).not.toContain(contested);
    expect(
      framePaths(
        visibleFrameSections(
          (p) => p === "users:view" || p === "withdraw:approve",
          "ops-lead",
        ),
      ),
    ).toContain(contested);
  });

  it("given a pre-launch flag is 0 > then its pages go, then their group", () => {
    vi.stubEnv("NEXT_PUBLIC_ENABLE_GOGOPASS", "0");
    const plans = () =>
      visibleFrameSections(allowAll, "superadmin")
        .find((s) => s.key === "members")
        ?.groups.find((g) => g.title === "Plans");
    expect(plans()?.items.map((i) => i.path)).toEqual(["/credit-score"]);

    vi.stubEnv("NEXT_PUBLIC_ENABLE_CREDIT_SCORE", "0");
    expect(plans()).toBeUndefined();
  });
});

describe("isNavSubItemVisible (shared with the sidebar)", () => {
  it("given requireSuperadmin > then only the superadmin sees it", () => {
    const sub = { name: "X", path: "/x", requireSuperadmin: true };
    expect(isNavSubItemVisible(sub, allowAll, "admin")).toBe(false);
    expect(isNavSubItemVisible(sub, allowAll, "superadmin")).toBe(true);
  });

  it("given a plain permission > then it follows can()", () => {
    const sub = { name: "X", path: "/x", permission: "fee:view" as const };
    expect(isNavSubItemVisible(sub, () => false, "superadmin")).toBe(false);
    expect(isNavSubItemVisible(sub, allowAll, null)).toBe(true);
  });
});
