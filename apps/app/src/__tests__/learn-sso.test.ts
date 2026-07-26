import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import {
  buildLearnSsoReturnUrl,
  completeLearnSsoLogout,
  getConfiguredLearnOrigin,
  isValidLearnSsoAuthorizeResponse,
  isValidLearnSsoLogoutResponse,
  learnSsoPendingStorageKey,
  normalizeLearnLocale,
  normalizeLearnReturnTo,
  parseLearnSsoLogoutRequest,
  parseLearnSsoRequest,
  resolveLearnSsoLogoutReturn,
  savePendingLearnSsoRequest,
  takePendingLearnSsoRequest,
} from "@mobile/auth/learnSso";
import { translateCopy } from "@mobile/i18n/messages";
import { sanitizeCallbackPath } from "@mobile/auth/routeGuard";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const readMobileFile = (relativePath: string) =>
  fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

const LEARN_ORIGIN = "https://learn-preview.gogocash.co";
const CALLBACK = `${LEARN_ORIGIN}/auth/learn/callback`;
const VALID = {
  state: "state-state-state-state",
  codeChallenge: "a".repeat(43),
  redirectUri: CALLBACK,
};

describe("Learn SSO customer handoff", () => {
  it("resolves explicit preview and production Learn origins", () => {
    expect(
      getConfiguredLearnOrigin("https://learn-preview.gogocash.co/path"),
    ).toBe(LEARN_ORIGIN);
    expect(getConfiguredLearnOrigin("", "production")).toBe(
      "https://learn.gogocash.co",
    );
    expect(getConfiguredLearnOrigin("", "preview")).toBe(LEARN_ORIGIN);
    expect(
      getConfiguredLearnOrigin("", "staging", "https://preview.gogocash.co"),
    ).toBe(LEARN_ORIGIN);
  });

  it("accepts a valid PKCE request bound to the exact Learn callback", () => {
    expect(parseLearnSsoRequest(VALID, LEARN_ORIGIN)).toEqual({
      ...VALID,
      promptLogin: false,
    });
  });

  it.each([
    {
      ...VALID,
      redirectUri: `${LEARN_ORIGIN}.attacker.test/auth/learn/callback`,
    },
    { ...VALID, redirectUri: `${LEARN_ORIGIN}/other` },
    { ...VALID, redirectUri: `${CALLBACK}?next=evil` },
    { ...VALID, codeChallenge: "short" },
    { ...VALID, state: "short" },
  ])("rejects malformed or non-exact requests %#", (input) => {
    expect(parseLearnSsoRequest(input, LEARN_ORIGIN)).toBeNull();
  });

  it("builds separate success and guest callbacks without customer tokens", () => {
    const request = parseLearnSsoRequest(VALID, LEARN_ORIGIN)!;
    expect(
      buildLearnSsoReturnUrl(request, {
        kind: "success",
        response: {
          code: "single-use-code",
          expiresIn: 90,
          redirectUri: CALLBACK,
          state: VALID.state,
        },
      }),
    ).toBe(`${CALLBACK}?state=state-state-state-state&code=single-use-code`);
    expect(buildLearnSsoReturnUrl(request, { kind: "guest" })).toBe(
      `${CALLBACK}?state=state-state-state-state&guest=1`,
    );
  });

  it("rejects authorization responses that are not bound to the request", () => {
    const request = parseLearnSsoRequest(VALID, LEARN_ORIGIN)!;
    const response = {
      code: "b".repeat(43),
      expiresIn: 90,
      redirectUri: CALLBACK,
      state: VALID.state,
    };
    expect(isValidLearnSsoAuthorizeResponse(response, request)).toBe(true);
    expect(
      isValidLearnSsoAuthorizeResponse(
        { ...response, state: "attacker-state-attacker-state" },
        request,
      ),
    ).toBe(false);
    expect(
      isValidLearnSsoAuthorizeResponse(
        { ...response, redirectUri: "https://evil.test/callback" },
        request,
      ),
    ).toBe(false);
  });

  it("persists a pending explicit-login request once in session storage", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      removeItem: (key: string) => values.delete(key),
      setItem: (key: string, value: string) => values.set(key, value),
    };
    const request = parseLearnSsoRequest(
      { ...VALID, prompt: "login" },
      LEARN_ORIGIN,
    )!;

    savePendingLearnSsoRequest(request, storage);
    expect(values.has(learnSsoPendingStorageKey)).toBe(true);
    expect(takePendingLearnSsoRequest(storage, LEARN_ORIGIN)).toEqual(request);
    expect(takePendingLearnSsoRequest(storage, LEARN_ORIGIN)).toBeNull();
  });

  it("allows logout return only to the configured Learn origin", () => {
    expect(
      normalizeLearnReturnTo(
        `${LEARN_ORIGIN}/cashback?loggedOut=1`,
        LEARN_ORIGIN,
      ),
    ).toBe(`${LEARN_ORIGIN}/cashback?loggedOut=1`);
    expect(
      normalizeLearnReturnTo(
        "https://learn-preview.gogocash.co.attacker.test/steal",
        LEARN_ORIGIN,
      ),
    ).toBeNull();
  });

  it("requires a one-time state and exact Learn return for logout", () => {
    const request = parseLearnSsoLogoutRequest(
      {
        state: "l".repeat(43),
        returnTo: `${LEARN_ORIGIN}/?loggedOut=1`,
      },
      LEARN_ORIGIN,
    );
    expect(request).toEqual({
      state: "l".repeat(43),
      returnTo: `${LEARN_ORIGIN}/?loggedOut=1`,
    });
    expect(
      parseLearnSsoLogoutRequest(
        {
          state: "short",
          returnTo: `${LEARN_ORIGIN}/`,
        },
        LEARN_ORIGIN,
      ),
    ).toBeNull();
    expect(
      isValidLearnSsoLogoutResponse(
        { approved: true, returnTo: `${LEARN_ORIGIN}/?loggedOut=1` },
        request!,
      ),
    ).toBe(true);
    expect(
      isValidLearnSsoLogoutResponse(
        { approved: true, returnTo: `${LEARN_ORIGIN}/attacker` },
        request!,
      ),
    ).toBe(false);
  });

  it("clears the customer session only after a valid grant response", async () => {
    const request = {
      state: "l".repeat(43),
      returnTo: `${LEARN_ORIGIN}/?loggedOut=1`,
    };
    const clearSession = vi.fn(async () => {});

    await expect(
      completeLearnSsoLogout({
        clearSession,
        consume: async () => ({
          approved: true,
          returnTo: `${LEARN_ORIGIN}/attacker`,
        }),
        request,
      }),
    ).rejects.toThrow("Invalid Learn SSO logout response");
    expect(clearSession).not.toHaveBeenCalled();

    await expect(
      completeLearnSsoLogout({
        clearSession,
        consume: async () => ({
          approved: true,
          returnTo: request.returnTo,
        }),
        request,
      }),
    ).resolves.toBe(request.returnTo);
    expect(clearSession).toHaveBeenCalledTimes(1);
  });

  // Learn revokes its own session and deletes both cookies BEFORE redirecting the
  // browser here, so by the time the app runs, logout has already happened from
  // the customer's point of view. A failed consume must therefore still land them
  // back on the validated returnTo instead of the "Connection failed" dead end —
  // and the failure must be reported, never swallowed.
  it("returns the customer to the validated Learn target when the grant cannot be consumed", async () => {
    const request = {
      state: "l".repeat(43),
      returnTo: `${LEARN_ORIGIN}/?loggedOut=1`,
    };
    const clearSession = vi.fn(async () => {});
    const onFailure = vi.fn();
    const failure = new Error("Session store unavailable");

    await expect(
      resolveLearnSsoLogoutReturn({
        clearSession,
        consume: async () => {
          throw failure;
        },
        onFailure,
        request,
      }),
    ).resolves.toBe(request.returnTo);
    expect(onFailure).toHaveBeenCalledWith(failure);
    expect(clearSession).not.toHaveBeenCalled();
  });

  it("falls back to the request's returnTo, never a target named by the response", async () => {
    const request = {
      state: "l".repeat(43),
      returnTo: `${LEARN_ORIGIN}/?loggedOut=1`,
    };
    const clearSession = vi.fn(async () => {});
    const onFailure = vi.fn();

    await expect(
      resolveLearnSsoLogoutReturn({
        clearSession,
        consume: async () => ({
          approved: true as const,
          returnTo: "https://attacker.test/steal",
        }),
        onFailure,
        request,
      }),
    ).resolves.toBe(request.returnTo);
    expect(clearSession).not.toHaveBeenCalled();
    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it("clears the session and reports nothing when the grant is consumed", async () => {
    const request = {
      state: "l".repeat(43),
      returnTo: `${LEARN_ORIGIN}/?loggedOut=1`,
    };
    const clearSession = vi.fn(async () => {});
    const onFailure = vi.fn();

    await expect(
      resolveLearnSsoLogoutReturn({
        clearSession,
        consume: async () => ({
          approved: true as const,
          returnTo: request.returnTo,
        }),
        onFailure,
        request,
      }),
    ).resolves.toBe(request.returnTo);
    expect(clearSession).toHaveBeenCalledTimes(1);
    expect(onFailure).not.toHaveBeenCalled();
  });

  it("wires the handoff screen to the reporting logout fallback", () => {
    const screen = readMobileFile("src/screens/CustomerLearnSsoScreen.tsx");
    expect(screen).toContain("resolveLearnSsoLogoutReturn");
    expect(screen).toContain("captureHandledException");
    expect(screen).toContain("const tc = useCopy()");
  });

  it("translates every customer-visible Learn handoff state to Thai", () => {
    const copy = [
      "Return to GoGoCash",
      "We couldn't connect Learn Center. Please return and try again.",
      "Securely connecting your GoGoCash account to Learn Center.",
      "Connection failed",
      "Connecting Learn Center",
    ];

    expect(copy.filter((value) => translateCopy(value, "th") === value)).toEqual(
      [],
    );
  });

  it("normalizes browser locales to the supported Learn languages", () => {
    expect(normalizeLearnLocale("th-TH")).toBe("th");
    expect(normalizeLearnLocale("zh-Hant-TW")).toBe("en");
    expect(normalizeLearnLocale("en-US")).toBe("en");
  });

  it("allows login to resume only at the internal customer handoff route", () => {
    expect(sanitizeCallbackPath("/learn-sso")).toBe("/learn-sso");
    expect(sanitizeCallbackPath("//evil.test/learn-sso")).toBe("/");
  });
});

// Railway injects a service variable into the build only when the Dockerfile
// declares a matching ARG. Without one, `expo export` inlines `undefined` and
// the documented EXPO_PUBLIC_LEARN_URL override is silently discarded, leaving
// getConfiguredLearnOrigin()'s environment guess unoverridable in the hosted
// web build.
describe("Learn SSO web deployment wiring", () => {
  it("passes the Learn origin override into the Railway Expo web export", () => {
    const dockerfile = readMobileFile("Dockerfile.web.railway");

    expect(dockerfile).toContain("ARG EXPO_PUBLIC_LEARN_URL");
    expect(dockerfile).toContain(
      "EXPO_PUBLIC_LEARN_URL=$EXPO_PUBLIC_LEARN_URL",
    );
  });

  it("documents the override in the app env example", () => {
    expect(readMobileFile(".env.example")).toContain("EXPO_PUBLIC_LEARN_URL=");
  });
});
