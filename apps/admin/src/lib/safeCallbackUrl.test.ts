import { describe, expect, it } from "vitest";

import {
  DEFAULT_POST_LOGIN_PATH,
  safeAppPathFromCallback,
} from "./safeCallbackUrl";

/**
 * This guard is the only thing between an attacker-supplied
 * `/signin?callbackUrl=…` and `window.location.href` (SignInForm.tsx,
 * installFirebaseStaticShims.ts). Every case below is an open-redirect attempt.
 */
describe("safeAppPathFromCallback rejects off-origin targets", () => {
  it.each([
    ["absolute http", "https://evil.com/"],
    ["protocol-relative", "//evil.com/"],
    ["backslash-relative", "/\\evil.com"],
    ["scheme without slashes", "javascript:alert(1)"],
    ["not a path at all", "evil.com"],
  ])("rejects %s", (_label, raw) => {
    expect(safeAppPathFromCallback(raw)).toBeNull();
  });

  /**
   * Browsers strip TAB, LF and CR from a URL before parsing it, so
   * `/<TAB>/evil.com` is delivered to the network stack as `//evil.com` — a
   * protocol-relative URL pointing off-origin. The string form passes a naive
   * "starts with / but not //" check, which is why it has to be rejected on
   * the raw character rather than on the shape.
   */
  it.each([
    ["tab", "/\t/evil.com"],
    ["newline", "/\n/evil.com"],
    ["carriage return", "/\r/evil.com"],
    ["tab before backslashes", "/\t\\\\evil.com"],
    ["null byte", "/\u0000/evil.com"],
  ])("rejects a %s that a browser strips back into //", (_label, raw) => {
    expect(safeAppPathFromCallback(raw)).toBeNull();
  });

  it("keeps a legitimate query-bearing path whole", () => {
    expect(safeAppPathFromCallback("/brands?status=pending_review")).toBe(
      "/brands?status=pending_review",
    );
  });

  it("keeps a plain path", () => {
    expect(safeAppPathFromCallback("/withdraw")).toBe("/withdraw");
  });

  /**
   * A browser reads `%2F` as part of a path, not as a slash, so
   * `/%2Fevil.com` stays on this site. It is kept exactly as it came: decoded
   * after the checks above it would be `//evil.com` (#5148).
   */
  it("keeps a percent-encoded slash as it came, never decoded", () => {
    expect(safeAppPathFromCallback("/%2Fevil.com")).toBe("/%2Fevil.com");
  });

  it.each([null, undefined, "", "   "])("returns null for %p", (raw) => {
    expect(safeAppPathFromCallback(raw)).toBeNull();
  });

  it("exposes a same-origin default for callers to fall back to", () => {
    expect(DEFAULT_POST_LOGIN_PATH.startsWith("/")).toBe(true);
    expect(DEFAULT_POST_LOGIN_PATH.startsWith("//")).toBe(false);
  });
});
