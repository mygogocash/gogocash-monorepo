import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  resolveCustomerShellVariant,
  resolveCustomerV2PrimaryItems,
} from "@mobile/navigation/customerShellVariant";
import { resolveBottomNavActiveRouteId } from "@mobile/navigation/bottomNavActiveRoute";
import { translateCopy } from "@mobile/i18n/messages";

describe("customer shell rollout", () => {
  it("fails closed for missing or unrecognized variants", () => {
    for (const value of [undefined, null, true, "V2", "enabled", {}]) {
      expect(resolveCustomerShellVariant(value)).toBe("legacy");
    }
    expect(resolveCustomerShellVariant("v2")).toBe("v2");
  });
  it("draws the GoGoLink tab's chain in bold, never Phosphor's filled link tile", () => {
    const nav = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), "../components/CustomerMobileBottomNav.tsx"),
      "utf8",
    );
    expect(nav).toMatch(/V2_ICON_WEIGHT_OVERRIDES[^=]*=\s*\{\s*golink: "bold",?\s*\}/);
    expect(nav).toContain('weight={flat ? (V2_ICON_WEIGHT_OVERRIDES[name] ?? "fill") : undefined}');
  });

  it("keeps five Gojek-pattern destinations (Home / GoGoLink / Promos / Quest / Activity) without renaming URLs", () => {
    expect(
      resolveCustomerV2PrimaryItems().map(({ label, href, icon }) => [
        label,
        href,
        icon,
      ]),
    ).toEqual([
      ["Home", "/", "home"],
      // Owner 2026-09-27: GoGoLink right of Home (the paste-a-link sheet).
      ["GoGoLink", "/golink", "golink"],
      ["Promos", "/coupons", "promos"],
      // Owner 2026-09-27: GoGoQuest right of Promos ("Quest" fits at 320dp).
      ["Quest", "/quest", "quest"],
      ["Activity", "/wallet", "activity"],
    ]);
    // Profile opens from Home's avatar, never from the bar.
    expect(
      resolveCustomerV2PrimaryItems().some((item) => item.href === "/profile"),
    ).toBe(false);
  });
  it.each([
    ["Home", "หน้าแรก", "Trang chủ"],
    ["Promos", "โปรโมชัน", "Khuyến mãi"],
    ["Activity", "กิจกรรม", "Hoạt động"],
  ])("translates the v2 bar label %s in th and vi", (english, thai, vietnamese) => {
    expect(translateCopy(english, "th")).toBe(thai);
    expect(translateCopy(english, "vi")).toBe(vietnamese);
  });
  it.each([
    ["/coupons", "coupons"],
    ["/withdraw/method", "wallet"],
    ["/quest", "home"],
    ["/services", "home"],
    ["/golink", "home"],
  ])("selects a visible v2 destination for %s", (pathname, expected) => {
    expect(
      resolveBottomNavActiveRouteId({ pathname, shellVariant: "v2" }),
    ).toBe(expected);
  });
  it.each(["/profile", "/profile/info", "/favorite", "/referral", "/language"])(
    "selects no v2 tab on Me's area %s (Me is not on the bar)",
    (pathname) => {
      expect(
        resolveBottomNavActiveRouteId({ pathname, shellVariant: "v2" }),
      ).toBeUndefined();
      // Legacy keeps its Profile tab selected there.
      expect(resolveBottomNavActiveRouteId({ pathname })).toBe("profile");
    },
  );
  it("maps a screen's pinned Profile/Favorites tab to no v2 tab, and legacy keeps it", () => {
    for (const activeRouteId of ["profile", "favorite"] as const) {
      expect(
        resolveBottomNavActiveRouteId({ activeRouteId, shellVariant: "v2" }),
      ).toBeUndefined();
      expect(resolveBottomNavActiveRouteId({ activeRouteId })).toBe(
        activeRouteId,
      );
    }
    expect(
      resolveBottomNavActiveRouteId({
        activeRouteId: "wallet",
        shellVariant: "v2",
      }),
    ).toBe("wallet");
  });
  it("selects no v2 tab while signing in for Profile", () => {
    expect(
      resolveBottomNavActiveRouteId({
        pathname: "/login",
        callbackUrl: "/profile",
        shellVariant: "v2",
      }),
    ).toBeUndefined();
  });
  it("keeps Activity selected while its login callback is pending", () => {
    expect(
      resolveBottomNavActiveRouteId({
        pathname: "/login",
        callbackUrl: "/wallet",
        shellVariant: "v2",
      }),
    ).toBe("wallet");
    expect(
      resolveBottomNavActiveRouteId({
        activeRouteId: "quest",
        pathname: "/quest",
        shellVariant: "v2",
      }),
      // Quest is its own v2 tab since 2026-09-27 (right of Promos).
    ).toBe("quest");
  });
});
