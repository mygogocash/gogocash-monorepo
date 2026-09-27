import { describe, expect, it } from "vitest";

import {
  isAllowedInternalCallbackPath,
  sanitizeCallbackPath,
} from "@mobile/auth/routeGuard";

/*
 * Stress: a post-login callbackUrl can never open You're in (/welcome) or a
 * sign-in route, however it is spelled. `/welcome` greets the account a
 * sign-in just created; a callback there would greet a returning member as
 * new (Welcome & Get started D6). Everything unrecognised falls back to "/",
 * which lets the default post-login path decide.
 */

const spellings = [
  "/welcome",
  "/welcome/",
  "/welcome//",
  "/welcome?from=link",
  "/welcome#top",
  "/welcome?x=1#y",
  "welcome",
  "//welcome",
  "///welcome",
  "/WELCOME",
  "/Welcome",
  "/%77elcome",
  "/welcome%2F",
  "/./welcome",
  "/x/../welcome",
  "\\welcome",
  "/\\welcome",
  "/welcome\u0000",
  "/welcome\n",
  "https://evil.test/welcome",
  "gogocash://welcome",
  " /welcome",
];

describe("callback sanitising never lands on You're in or sign-in", () => {
  it.each(spellings)("%j is not an allowed callback and sanitises to Home", (value) => {
    expect(isAllowedInternalCallbackPath(value)).toBe(false);
    expect(sanitizeCallbackPath(value)).toBe("/");
  });

  it.each(["/login", "/login/", "/login?callbackUrl=%2Fwallet", "/register", "/auth/callback"])(
    "%j (a sign-in route) is never a callback",
    (value) => {
      expect(sanitizeCallbackPath(value)).toBe("/");
    },
  );

  it("a real protected destination still survives sanitising", () => {
    expect(sanitizeCallbackPath("/wallet?tab=history")).toBe("/wallet");
  });

  it("non-string junk falls back without throwing", () => {
    for (const value of [null, undefined, ""]) {
      expect(sanitizeCallbackPath(value)).toBe("/");
    }
    expect(sanitizeCallbackPath("/nope-not-a-route", "/fallback")).toBe("/fallback");
  });
});
