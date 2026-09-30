import { describe, expect, it } from "vitest";

import { resolveDefaultPostLoginPath } from "@mobile/account/myCashbackSurfaces";
import {
  buildLoginRedirectWithCallback,
  isAllowedInternalCallbackPath,
  sanitizeCallbackPath,
} from "@mobile/auth/routeGuard";
import { resolveAuthIntent } from "@mobile/screens/v2/auth/authWelcomeModel";

/*
 * Welcome & Get started (D6): after sign-up a member goes back to what they
 * were doing, or to a single "You're in" screen. Payout setup is no longer
 * the first thing a new member meets; it is asked for at first withdrawal.
 *
 * Only when the market's `feature.welcome_v2` is live. With it hidden the
 * landing is exactly today's (#957): returning → Home, new → payout setup
 * (or the fixture-only link intro).
 */

describe("resolveDefaultPostLoginPath with Welcome v2", () => {
  it("sends a newly created account to You're in when welcome_v2 is live", () => {
    expect(resolveDefaultPostLoginPath("backend", true, { welcomeV2: true })).toBe("/welcome");
    expect(resolveDefaultPostLoginPath("fixtures", true, { welcomeV2: true })).toBe("/welcome");
  });

  it("keeps returning members on Home whether or not the flag is live", () => {
    expect(resolveDefaultPostLoginPath("backend", false, { welcomeV2: true })).toBe("/");
    expect(resolveDefaultPostLoginPath("backend", false, { welcomeV2: false })).toBe("/");
  });

  it("falls back to today's funnel while the flag is hidden", () => {
    expect(resolveDefaultPostLoginPath("backend", true)).toBe("/method/create");
    expect(resolveDefaultPostLoginPath("backend", true, { welcomeV2: false })).toBe(
      "/method/create",
    );
    expect(resolveDefaultPostLoginPath("fixtures", true, { welcomeV2: false })).toBe(
      "/link-mycashback",
    );
  });
});

describe("/welcome is never a callback", () => {
  // You're in greets the account a sign-in just created. As a callbackUrl it
  // would greet a returning member as new, so it is refused like /login is.
  it("sanitizeCallbackPath refuses it, with or without a query or trailing slash", () => {
    expect(isAllowedInternalCallbackPath("/welcome")).toBe(false);
    expect(sanitizeCallbackPath("/welcome")).toBe("/");
    expect(sanitizeCallbackPath("/welcome/")).toBe("/");
    expect(sanitizeCallbackPath("/welcome?from=link")).toBe("/");
    expect(buildLoginRedirectWithCallback("/welcome")).toBe("/login?callbackUrl=%2F");
  });

  it("still accepts ordinary in-app callbacks", () => {
    expect(sanitizeCallbackPath("/wallet")).toBe("/wallet");
    expect(sanitizeCallbackPath("/shop/abc123")).toBe("/shop/abc123");
  });
});

describe("resolveAuthIntent (what the member was doing when sign-in was asked)", () => {
  it("a Shop now callback is a shop intent, including the Xtra marker", () => {
    expect(resolveAuthIntent({ callbackPath: "/shop/abc123", mode: "login" })).toEqual({
      kind: "shop",
      resumes: true,
      sourceSection: "shop_intent",
      welcomeSeen: false,
    });
    expect(
      resolveAuthIntent({
        callbackPath: "/shop/abc123?xtra=1&xtraShopId=9",
        mode: "login",
      }),
    ).toEqual({ kind: "shop", resumes: true, sourceSection: "shop_intent", welcomeSeen: false });
  });

  it("names the other intent entry points for signup_started.source_section", () => {
    expect(resolveAuthIntent({ callbackPath: "/activity", mode: "login" }).sourceSection).toBe(
      "activity_tab",
    );
    expect(resolveAuthIntent({ callbackPath: "/wallet", mode: "login" }).sourceSection).toBe(
      "activity_tab",
    );
    expect(resolveAuthIntent({ callbackPath: "/favorite", mode: "login" }).sourceSection).toBe(
      "favorite",
    );
    expect(resolveAuthIntent({ callbackPath: "/golink", mode: "login" }).sourceSection).toBe(
      "golink",
    );
    expect(
      resolveAuthIntent({ callbackPath: "/profile/info", mode: "login" }),
    ).toEqual({
      kind: "generic",
      resumes: true,
      sourceSection: "protected_route",
      welcomeSeen: false,
    });
  });

  it("a root callback is not an intent; the entry point comes from a closed source list", () => {
    expect(resolveAuthIntent({ callbackPath: "/", mode: "login" })).toEqual({
      kind: "generic",
      resumes: false,
      sourceSection: "login",
      welcomeSeen: false,
    });
    expect(resolveAuthIntent({ callbackPath: "/", mode: "register" }).sourceSection).toBe(
      "register",
    );
    expect(
      resolveAuthIntent({ callbackPath: "/", mode: "login", source: "have_account" }).sourceSection,
    ).toBe("have_account");
    expect(
      resolveAuthIntent({ callbackPath: "/", mode: "login", source: "home_card" }).sourceSection,
    ).toBe("home_card");
    // The Gojek welcome's "I'm new" (onboarding, owner call 2026-09-30).
    const fromWelcome = resolveAuthIntent({
      callbackPath: "/",
      mode: "login",
      source: "welcome_signup",
    });
    expect(fromWelcome.sourceSection).toBe("welcome_signup");
    // Both welcome exits skip the sign-in welcome; other entry points do not.
    expect(fromWelcome.welcomeSeen).toBe(true);
    expect(
      resolveAuthIntent({ callbackPath: "/", mode: "login", source: "have_account" }).welcomeSeen,
    ).toBe(true);
    expect(
      resolveAuthIntent({ callbackPath: "/", mode: "login", source: "home_card" }).welcomeSeen,
    ).toBe(false);
    // Anything outside the list is dropped, never echoed into analytics.
    expect(
      resolveAuthIntent({ callbackPath: "/", mode: "login", source: "https://evil.example" })
        .sourceSection,
    ).toBe("login");
  });

  it("a shop callback outranks a source hint", () => {
    expect(
      resolveAuthIntent({ callbackPath: "/shop/x", mode: "login", source: "home_card" }).sourceSection,
    ).toBe("shop_intent");
  });
});
