import { describe, expect, it } from "vitest";

import {
  buildThemePreferenceCookie,
  readThemePreferenceFromCookieHeader,
} from "../themeCookie";

describe("theme preference cookie", () => {
  it("buildThemePreferenceCookie > given gogocash hostname > then sets Domain=.gogocash.co", () => {
    const cookie = buildThemePreferenceCookie("dark", {
      hostname: "learn.gogocash.co",
      secure: true,
    });
    expect(cookie).toContain("gogocash_theme=dark");
    expect(cookie).toContain("Domain=.gogocash.co");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("Path=/");
  });

  it("buildThemePreferenceCookie > given localhost > then omits Domain", () => {
    const cookie = buildThemePreferenceCookie("system", {
      hostname: "localhost",
      secure: false,
    });
    expect(cookie).toContain("gogocash_theme=system");
    expect(cookie).not.toContain("Domain=");
    expect(cookie).not.toContain("Secure");
  });

  it("readThemePreferenceFromCookieHeader > given cookie jar > then parses preference", () => {
    expect(
      readThemePreferenceFromCookieHeader(
        "other=1; gogocash_theme=light; foo=bar",
      ),
    ).toBe("light");
    expect(readThemePreferenceFromCookieHeader("")).toBeNull();
    expect(readThemePreferenceFromCookieHeader(undefined)).toBeNull();
  });
});
