import { describe, expect, it } from "vitest";

import {
  bottomNavRouteIdFromHref,
  bottomNavRouteIdFromPathname,
  resolveBottomNavActiveRouteId,
} from "@mobile/navigation/bottomNavActiveRoute";

describe("bottomNavRouteIdFromHref", () => {
  it("maps configured tab hrefs to route ids", () => {
    expect(bottomNavRouteIdFromHref("/")).toBe("home");
    expect(bottomNavRouteIdFromHref("/golink")).toBe("golink");
    expect(bottomNavRouteIdFromHref("/wallet")).toBe("wallet");
    expect(bottomNavRouteIdFromHref("/quest")).toBe("quest");
    expect(bottomNavRouteIdFromHref("/favorite")).toBe("favorite");
    expect(bottomNavRouteIdFromHref("/profile")).toBe("profile");
  });
});

describe("bottomNavRouteIdFromPathname", () => {
  it("given home root > then home", () => {
    expect(bottomNavRouteIdFromPathname("/")).toBe("home");
  });

  it("given wallet / withdraw paths > then wallet", () => {
    expect(bottomNavRouteIdFromPathname("/wallet")).toBe("wallet");
    expect(bottomNavRouteIdFromPathname("/wallet/history")).toBe("wallet");
    expect(bottomNavRouteIdFromPathname("/withdraw")).toBe("wallet");
  });

  it("given quest paths > then quest when the 4th tab is Quest, else no tab", () => {
    expect(bottomNavRouteIdFromPathname("/quest")).toBe("quest");
    expect(bottomNavRouteIdFromPathname("/quest/history")).toBe("quest");
    expect(bottomNavRouteIdFromPathname("/quest", "favorites")).toBeUndefined();
    expect(
      bottomNavRouteIdFromPathname("/quest/history", "hidden"),
    ).toBeUndefined();
  });

  it("given profile-section paths > then profile", () => {
    expect(bottomNavRouteIdFromPathname("/profile")).toBe("profile");
    expect(bottomNavRouteIdFromPathname("/profile/info")).toBe("profile");
    expect(bottomNavRouteIdFromPathname("/gototrack")).toBe("profile");
    expect(bottomNavRouteIdFromPathname("/favorite")).toBe("profile");
    expect(bottomNavRouteIdFromPathname("/favorite", "quest")).toBe("profile");
    expect(bottomNavRouteIdFromPathname("/favorite", "favorites")).toBe(
      "favorite",
    );
    expect(bottomNavRouteIdFromPathname("/favorite", "hidden")).toBe("profile");
    expect(bottomNavRouteIdFromPathname("/referral")).toBe("profile");
  });

  it("given discovery / shop paths > then no tab", () => {
    expect(bottomNavRouteIdFromPathname("/brands")).toBeUndefined();
    expect(bottomNavRouteIdFromPathname("/shop/nike")).toBeUndefined();
    expect(bottomNavRouteIdFromPathname("/category/beauty")).toBeUndefined();
  });
});

describe("resolveBottomNavActiveRouteId (#992)", () => {
  it("given explicit activeRouteId > prefers the override", () => {
    expect(
      resolveBottomNavActiveRouteId({
        activeRouteId: "quest",
        pathname: "/profile",
      }),
    ).toBe("quest");
  });

  it("given /login?callbackUrl=/profile > then Profile is selected", () => {
    expect(
      resolveBottomNavActiveRouteId({
        pathname: "/login",
        callbackUrl: "/profile",
      }),
    ).toBe("profile");
  });

  it("given /login?callbackUrl=/wallet > then Wallet is selected", () => {
    expect(
      resolveBottomNavActiveRouteId({
        pathname: "/login",
        callbackUrl: "/wallet",
      }),
    ).toBe("wallet");
  });

  it("given plain /login with no callback > then no tab is selected", () => {
    expect(
      resolveBottomNavActiveRouteId({
        pathname: "/login",
      }),
    ).toBeUndefined();
  });

  it("given pathname alone > derives the tab", () => {
    expect(resolveBottomNavActiveRouteId({ pathname: "/quest" })).toBe("quest");
    expect(resolveBottomNavActiveRouteId({ pathname: "/" })).toBe("home");
  });
});
