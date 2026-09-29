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
import { sanitizeCallbackPath } from "@mobile/auth/routeGuard";
import {
  parseActivityHubTab,
  resolveChatEntryPoint,
} from "@mobile/screens/v2/activity/messages/activityMessagesModel";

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

  it("keeps four Gojek-pattern destinations (Home / GoGoLink / Quest / Message) without renaming URLs", () => {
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
      ["Quest", "/quest", "quest"],
      // Owner 2026-09-28: Activity became Message, and Promos moved off the
      // bar into the Message module (Messages | Promos | Activity).
      ["Message", "/wallet", "message"],
    ]);
    // Profile opens from Home's avatar, never from the bar.
    expect(
      resolveCustomerV2PrimaryItems().some((item) => item.href === "/profile"),
    ).toBe(false);
    expect(
      resolveCustomerV2PrimaryItems().some((item) => item.href === "/coupons"),
    ).toBe(false);
  });
  it("lands the Message tab on the Messages tab, while a bare /wallet stays cashback history", () => {
    const message = resolveCustomerV2PrimaryItems().find((item) => item.icon === "message");
    expect(message?.landingHref).toBe("/wallet?tab=messages&src=activity_tab");
    expect(parseActivityHubTab("messages")).toBe("messages");
    expect(parseActivityHubTab(undefined)).toBe("activity");
    // Only the Message tab lands somewhere other than its own href.
    for (const item of resolveCustomerV2PrimaryItems()) {
      if (item !== message) expect(item.landingHref).toBeUndefined();
    }
  });
  it("credits a bar press into Messages to the bar (activity_tab), through sign-in too", () => {
    const landing = resolveCustomerV2PrimaryItems().find((item) => item.icon === "message")
      ?.landingHref;
    const query = new URLSearchParams(landing?.split("?")[1]);
    // chat_hub_opened reads ?src= onto the analytics enum; a missing one is a deep link.
    expect(resolveChatEntryPoint(query.get("src"), "deep_link")).toBe("activity_tab");
    expect(resolveChatEntryPoint(null, "deep_link")).toBe("deep_link");
    expect(parseActivityHubTab(query.get("tab"))).toBe("messages");
    // The login round trip keeps both allowlisted params, unchanged.
    expect(sanitizeCallbackPath(landing)).toBe("/wallet?tab=messages&src=activity_tab");
  });
  it("names the tab Activity, with the receipt glyph and a bare /wallet, when there is no Messages tab", () => {
    // Chat flags off (production) or the market's slot or both rows off.
    expect(
      resolveCustomerV2PrimaryItems({ messages: false }).map(({ label, href, icon, landingHref }) => [
        label,
        href,
        icon,
        landingHref,
      ]),
    ).toEqual([
      ["Home", "/", "home", undefined],
      ["GoGoLink", "/golink", "golink", undefined],
      ["Quest", "/quest", "quest", undefined],
      ["Activity", "/wallet", "activity", undefined],
    ]);
    // Same identity either way: selection, re-tap and the auth guard do not move.
    expect(resolveCustomerV2PrimaryItems({ messages: false }).map((item) => item.href)).toEqual(
      resolveCustomerV2PrimaryItems({ messages: true }).map((item) => item.href),
    );
  });
  it.each([
    ["Home", "หน้าแรก", "Trang chủ"],
    ["Promos", "โปรโมชัน", "Khuyến mãi"],
    ["Activity", "กิจกรรม", "Hoạt động"],
    ["Message", "ข้อความ", "Tin nhắn"],
    ["Messages", "ข้อความ", "Tin nhắn"],
  ])("translates the v2 bar and Message module label %s in th and vi", (english, thai, vietnamese) => {
    expect(translateCopy(english, "th")).toBe(thai);
    expect(translateCopy(english, "vi")).toBe(vietnamese);
  });
  it.each([
    // v2 /coupons is the Message module on its Promos tab, so Message stays lit.
    ["/coupons", "wallet"],
    ["/wallet", "wallet"],
    ["/withdraw/method", "wallet"],
    // GoGoLink and Quest are their own v2 tabs (owner 2026-09-27).
    ["/quest", "quest"],
    ["/quest/history", "quest"],
    ["/golink", "golink"],
    ["/services", "home"],
    ["/shops", "home"],
    ["/category/fashion", "home"],
  ])("selects a visible v2 destination for %s", (pathname, expected) => {
    expect(
      resolveBottomNavActiveRouteId({ pathname, shellVariant: "v2" }),
    ).toBe(expected);
  });
  // The v2 bar always shows Quest and GoGoLink (resolveCustomerV2PrimaryItems
  // ignores the market chrome), so the admin bottom_nav_4 must not unselect them.
  it.each([
    ["favorites", "/quest", "quest"],
    ["favorites", "/quest/history", "quest"],
    ["favorites", "/golink", "golink"],
    ["favorites", "/golink/abc", "golink"],
    ["hidden", "/quest", "quest"],
    ["hidden", "/quest/history", "quest"],
    ["hidden", "/golink", "golink"],
    ["hidden", "/golink/abc", "golink"],
  ] as const)(
    "selects the v2 tab when bottomNav4 is %s for %s",
    (bottomNav4, pathname, expected) => {
      expect(
        resolveBottomNavActiveRouteId({ pathname, bottomNav4, shellVariant: "v2" }),
      ).toBe(expected);
    },
  );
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
  it("keeps legacy /coupons off the bar selection (legacy is unchanged)", () => {
    expect(resolveBottomNavActiveRouteId({ pathname: "/coupons" })).toBeUndefined();
  });
  it("keeps Message selected while its login callback is pending", () => {
    expect(
      resolveBottomNavActiveRouteId({
        pathname: "/login",
        callbackUrl: "/wallet",
        shellVariant: "v2",
      }),
    ).toBe("wallet");
    // The Message tab's own landing (Messages) keeps it lit through sign-in too.
    expect(
      resolveBottomNavActiveRouteId({
        pathname: "/login",
        callbackUrl: "/wallet?tab=messages",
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
