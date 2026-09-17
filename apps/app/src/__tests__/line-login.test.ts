import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import { runAuthProviderLifecycle } from "@mobile/auth/authProviderLifecycle";
import {
  buildLineAuthCallbackHandoffUrl,
  buildLineLinkCallbackUrl,
  buildLineLoginCallbackUrl,
  captureLineAuthReturnHref,
  exchangeLineAuth,
  getLiffId,
  getLineAuthUserMessage,
  hasLineAuthReturnParams,
  isLineLoginConfigured,
  LINE_AUTH_DEFAULT_POST_LOGIN_PATH,
  LineAuthExchangeError,
  LineLoginRedirectStartedError,
  LineLoginSessionMissingError,
  navigateAfterLineAuthSuccess,
  redirectLineAuthReturnToCallbackRoute,
  requestLineLogin,
  restoreLineAuthReturnHrefIfNeeded,
  resumeLineLogin,
} from "@mobile/auth/lineLogin";

const defaultPostLoginCallback = encodeURIComponent(
  LINE_AUTH_DEFAULT_POST_LOGIN_PATH,
);

describe("lineLogin", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each([
    "https://app-staging.gogocash.co/auth/line-callback?callbackUrl=%2Fwallet&code=abc&state=xyz",
    "https://app-staging.gogocash.co/auth/line-callback?liffClientId=2008237916&liffRedirectUri=%2F",
    "https://app-staging.gogocash.co/auth/line-callback#error=access_denied",
  ])(
    "hasLineAuthReturnParams > detects LIFF/OAuth return markers in %s",
    (href) => {
      expect(hasLineAuthReturnParams(href)).toBe(true);
    },
  );

  it("hasLineAuthReturnParams > ignores plain callback loads without provider return params", () => {
    expect(
      hasLineAuthReturnParams(
        "https://app-staging.gogocash.co/auth/line-callback?callbackUrl=%2Fwallet",
      ),
    ).toBe(false);
  });

  it("hasLineAuthReturnParams > ignores unrelated state without an actual LINE return marker", () => {
    expect(
      hasLineAuthReturnParams(
        "https://app.gogocash.co/quest?state=other-state&codeChallenge=pkce",
      ),
    ).toBe(false);
  });

  it("public bootstrap > ignores bare state without an actual LINE return marker", () => {
    const html = readFileSync(
      new URL("../../public/index.html", import.meta.url),
      "utf8",
    );

    // Must match LIFF's real param name (`liff.state`), not the `liffState` typo
    // that silently skipped genuine Mini App returns. Bare `state=` stays out —
    // Learn SSO uses it and would be misread as a LINE return.
    expect(html).toContain(
      "[?&#](code|liffClientId|liffRedirectUri|liff\\.state|error|error_description)=",
    );
    expect(html).not.toContain("|state|");
    expect(html).not.toContain("liffState");
  });

  it("public bootstrap > marker list stays in sync with the module's canonical keys", () => {
    const html = readFileSync(
      new URL("../../public/index.html", import.meta.url),
      "utf8",
    );
    const moduleSource = readFileSync(
      new URL("../auth/lineLogin.ts", import.meta.url),
      "utf8",
    );
    // Two implementations of the same handoff already drifted once; pin the
    // markers the inline bootstrap and the module must agree on.
    for (const key of [
      "code",
      "liffClientId",
      "liffRedirectUri",
      "liff.state",
    ]) {
      expect(moduleSource, `module should list ${key}`).toContain(`"${key}"`);
      expect(html, `bootstrap should match ${key}`).toContain(
        key === "liff.state" ? "liff\\.state" : key,
      );
    }
  });

  it("captureLineAuthReturnHref > snapshots the provider return URL before the SPA can strip it", () => {
    const storage = createMemoryStorage();
    const returnHref =
      "https://app-staging.gogocash.co/auth/line-callback?callbackUrl=%2Fwallet&code=abc&state=xyz";
    vi.stubGlobal("window", {
      location: { href: returnHref },
      sessionStorage: storage,
    });

    expect(captureLineAuthReturnHref()).toBe(returnHref);
    expect(storage.getItem("gogocash.line.auth.returnHref.v1")).toBe(
      returnHref,
    );
  });

  it("buildLineAuthCallbackHandoffUrl > given LIFF OAuth return on Endpoint URL > then routes to line-callback with params", () => {
    expect(
      buildLineAuthCallbackHandoffUrl(
        "https://app-staging.gogocash.co/?code=abc&state=xyz&liffClientId=2008237916",
      ),
    ).toBe(
      `https://app-staging.gogocash.co/auth/line-callback?code=abc&state=xyz&liffClientId=2008237916&callbackUrl=${defaultPostLoginCallback}`,
    );
  });

  it("buildLineAuthCallbackHandoffUrl > given OAuth return already on callback route > then returns null", () => {
    expect(
      buildLineAuthCallbackHandoffUrl(
        `https://app-staging.gogocash.co/auth/line-callback?callbackUrl=${defaultPostLoginCallback}&code=abc&state=xyz`,
      ),
    ).toBeNull();
  });

  it("buildLineAuthCallbackHandoffUrl > given plain app URL without provider return > then returns null", () => {
    expect(
      buildLineAuthCallbackHandoffUrl(
        `https://app-staging.gogocash.co/login?callbackUrl=${defaultPostLoginCallback}`,
      ),
    ).toBeNull();
  });

  it("buildLineAuthCallbackHandoffUrl > given unrelated state query > then returns null", () => {
    expect(
      buildLineAuthCallbackHandoffUrl(
        "https://app.gogocash.co/quest?state=other-state&codeChallenge=pkce",
      ),
    ).toBeNull();
  });

  it("redirectLineAuthReturnToCallbackRoute > web > hard-replaces Endpoint OAuth return onto the callback route", () => {
    const storage = createMemoryStorage();
    const locationReplace = vi.fn();
    vi.stubGlobal("window", {
      location: {
        href: "https://app-staging.gogocash.co/?code=abc&state=xyz",
        replace: locationReplace,
      },
      sessionStorage: storage,
    });

    expect(redirectLineAuthReturnToCallbackRoute()).toBe(true);
    expect(storage.getItem("gogocash.line.auth.returnHref.v1")).toContain(
      "code=abc",
    );
    expect(locationReplace).toHaveBeenCalledWith(
      `https://app-staging.gogocash.co/auth/line-callback?code=abc&state=xyz&callbackUrl=${defaultPostLoginCallback}`,
    );
  });

  it("redirectLineAuthReturnToCallbackRoute > unrelated state query > does not capture or redirect as LINE", () => {
    const storage = createMemoryStorage();
    const locationReplace = vi.fn();
    vi.stubGlobal("window", {
      location: {
        href: "https://app.gogocash.co/quest?state=other-state&codeChallenge=pkce",
        replace: locationReplace,
      },
      sessionStorage: storage,
    });

    expect(redirectLineAuthReturnToCallbackRoute()).toBe(false);
    expect(storage.getItem("gogocash.line.auth.returnHref.v1")).toBeNull();
    expect(locationReplace).not.toHaveBeenCalled();
  });

  it("restoreLineAuthReturnHrefIfNeeded > restores stripped OAuth params before LIFF init", () => {
    const storage = createMemoryStorage();
    const returnHref =
      "https://app-staging.gogocash.co/auth/line-callback?callbackUrl=%2Fwallet&code=abc&state=xyz";
    storage.setItem("gogocash.line.auth.returnHref.v1", returnHref);
    const replaceState = vi.fn();
    vi.stubGlobal("window", {
      history: { replaceState },
      location: {
        href: "https://app-staging.gogocash.co/auth/line-callback?callbackUrl=%2Fwallet",
      },
      sessionStorage: storage,
    });

    expect(restoreLineAuthReturnHrefIfNeeded()).toBe(true);
    expect(replaceState).toHaveBeenCalledWith(null, "", returnHref);
  });

  it("navigateAfterLineAuthSuccess > web > hard-replaces so the shell reloads the session", () => {
    const replaceFn = vi.fn();
    const locationReplace = vi.fn();
    vi.stubGlobal("window", {
      location: {
        href: "https://app-staging.gogocash.co/auth/line-callback",
        origin: "https://app-staging.gogocash.co",
        replace: locationReplace,
      },
    });

    navigateAfterLineAuthSuccess("/wallet", replaceFn);

    expect(locationReplace).toHaveBeenCalledWith("/wallet");
    expect(replaceFn).not.toHaveBeenCalled();
  });

  it("buildLineAuthCallbackHandoffUrl > given nested ? in LIFF query values > then URLSearchParams percent-encodes them (LIFF v2.31.1, 7 Oct 2026)", () => {
    const nestedRedirect =
      "https://app.gogocash.co/auth/line-callback?callbackUrl=/wallet";
    const nestedLiffState = "?ref=K7M2QX";
    // Unencoded `?` inside a value (the 7 Oct 2026 LIFF risk). `&` still splits
    // params; `?` does not — so URL parses the nested query as part of the value.
    const endpointReturn =
      "https://app.gogocash.co/?code=abc" +
      `&liffRedirectUri=${nestedRedirect}` +
      `&liff.state=${nestedLiffState}`;
    const naiveHandoff =
      "https://app.gogocash.co/auth/line-callback?code=abc" +
      `&liffRedirectUri=${nestedRedirect}` +
      `&liff.state=${nestedLiffState}`;

    const handoff = buildLineAuthCallbackHandoffUrl(endpointReturn);
    expect(typeof handoff).toBe("string");
    if (typeof handoff !== "string") {
      throw new Error("expected LINE callback handoff URL");
    }

    expectNoRawQuestionMarkInQueryValues(handoff);
    expect(naiveHandoff.slice(naiveHandoff.indexOf("?") + 1)).toContain("?");

    const parsedHandoff = new URL(handoff);
    expect(parsedHandoff.searchParams.get("liffRedirectUri")).toBe(
      nestedRedirect,
    );
    expect(parsedHandoff.searchParams.get("liff.state")).toBe(nestedLiffState);
    expect(parsedHandoff.searchParams.get("callbackUrl")).toBe(
      LINE_AUTH_DEFAULT_POST_LOGIN_PATH,
    );
    expect(handoff).toContain("%3F");
    expect(handoff).not.toMatch(/liffRedirectUri=[^&]*\?/);
    expect(handoff).not.toMatch(/liff\.state=[^&]*\?/);
  });

  it("LINE login/link callback URL builders > serialize via URLSearchParams and never emit a raw nested ?", () => {
    // Login/link sanitize callback paths (strip `?query`) before set, so they
    // never copy a nested URL the way handoff copies liffRedirectUri. Pin the
    // serializer anyway: a `${base}?callbackUrl=${path}` rewrite would leak a
    // second `?` if sanitization were skipped, and would skip encoding.
    const login = buildLineLoginCallbackUrl(
      "https://app-staging.gogocash.co/login?callbackUrl=%2Fwallet%3Futm%3Dx",
    );
    const link = buildLineLinkCallbackUrl(
      "https://app-staging.gogocash.co/profile/info",
      "/profile/info?next=/wallet",
    );

    expect(login).toBe(
      "https://app-staging.gogocash.co/auth/line-callback?callbackUrl=%2Fwallet",
    );
    expect(link).toBe(
      "https://app-staging.gogocash.co/auth/line-callback?callbackUrl=%2Fprofile%2Finfo&intent=link",
    );
    expectNoRawQuestionMarkInQueryValues(login);
    expectNoRawQuestionMarkInQueryValues(link);

    const moduleSource = readFileSync(
      new URL("../auth/lineLogin.ts", import.meta.url),
      "utf8",
    );
    for (const name of [
      "buildLineLoginCallbackUrl",
      "buildLineLinkCallbackUrl",
      "buildLineAuthCallbackHandoffUrl",
    ]) {
      const body = extractExportedFunction(moduleSource, name);
      expect(body, name).toContain("new URL(");
      expect(body, name).toContain("searchParams.set");
      expect(body, name).not.toMatch(/\?\$\{/);
      expect(body, name).not.toMatch(/\?callbackUrl=\$\{/);
    }
  });

  it("buildLineLoginCallbackUrl > preserves only a sanitized in-app callback on the same origin", () => {
    const callbackUrl = buildLineLoginCallbackUrl(
      "https://app-staging.gogocash.co/login?callbackUrl=%2Fwallet&code=secret#token",
    );

    expect(callbackUrl).toBe(
      "https://app-staging.gogocash.co/auth/line-callback?callbackUrl=%2Fwallet",
    );
    expect(callbackUrl).not.toContain("secret");
    expect(callbackUrl).not.toContain("token");
  });

  it("buildLineLoginCallbackUrl > uses EXPO_PUBLIC_FRONTEND_URL origin so LIFF redirectUri matches Endpoint URL", () => {
    vi.stubEnv("EXPO_PUBLIC_FRONTEND_URL", "https://app-staging.gogocash.co");

    // staging.gogocash.co is an alias host — LIFF Endpoint is app-staging, so a
    // same-origin callback on the alias fails LINE's redirectUri prefix check
    // and never establishes a GoGoCash session on the canonical host.
    expect(
      buildLineLoginCallbackUrl(
        "https://staging.gogocash.co/login?callbackUrl=%2Fprofile",
      ),
    ).toBe(
      "https://app-staging.gogocash.co/auth/line-callback?callbackUrl=%2Fprofile",
    );
  });

  it("buildLineLoginCallbackUrl > production app host > does not replace the LIFF Endpoint URL with the configured apex", () => {
    vi.stubEnv("EXPO_PUBLIC_FRONTEND_URL", "https://gogocash.co");

    expect(
      buildLineLoginCallbackUrl(
        "https://app.gogocash.co/login?callbackUrl=%2Fprofile",
      ),
    ).toBe("https://app.gogocash.co/auth/line-callback?callbackUrl=%2Fprofile");
  });

  it.each([
    "https://gogocash.co",
    "https://www.gogocash.co",
    "https://beta.gogocash.co",
  ])(
    "buildLineLoginCallbackUrl > production alias %s > returns to registered app endpoint",
    (origin) => {
      vi.stubEnv("EXPO_PUBLIC_FRONTEND_URL", "https://gogocash.co");

      expect(
        buildLineLoginCallbackUrl(`${origin}/login?callbackUrl=%2Fprofile`),
      ).toBe(
        "https://app.gogocash.co/auth/line-callback?callbackUrl=%2Fprofile",
      );
    },
  );

  it.each([
    "https://evil.example/steal",
    "//evil.example/steal",
    "/auth/callback",
    "/not-a-real-route",
  ])(
    "buildLineLoginCallbackUrl > rejects unsafe callback %s and uses the post-login default",
    (unsafeCallback) => {
      const currentUrl = new URL("https://app-staging.gogocash.co/login");
      currentUrl.searchParams.set("callbackUrl", unsafeCallback);

      expect(buildLineLoginCallbackUrl(currentUrl.toString())).toBe(
        `https://app-staging.gogocash.co/auth/line-callback?callbackUrl=${defaultPostLoginCallback}`,
      );
    },
  );

  it("requestLineLogin > redirects to the fixed callback route and preserves the caller-compatible cancellation code", async () => {
    const liff = createLiffStub({ isLoggedIn: false });
    vi.stubGlobal("window", {
      liff,
      location: {
        href: "https://app-staging.gogocash.co/login?callbackUrl=%2Fwallet&state=private",
      },
      sessionStorage: createMemoryStorage(),
    });

    const loginPromise = requestLineLogin("line-id");

    await expect(loginPromise).rejects.toBeInstanceOf(
      LineLoginRedirectStartedError,
    );
    await expect(loginPromise).rejects.toMatchObject({
      code: "auth/popup-closed-by-user",
    });
    expect(liff.init).toHaveBeenCalledWith({ liffId: "line-id" });
    expect(liff.login).toHaveBeenCalledWith({
      redirectUri:
        "https://app-staging.gogocash.co/auth/line-callback?callbackUrl=%2Fwallet",
    });
  });

  it("requestLineLogin waits for older provider cleanup before LIFF init", async () => {
    const liff = createLiffStub({ isLoggedIn: true });
    vi.stubGlobal("window", {
      liff,
      location: { href: "https://app-staging.gogocash.co/login" },
      sessionStorage: createMemoryStorage(),
    });
    let releaseCleanup!: () => void;
    const cleanupGate = new Promise<void>((resolve) => {
      releaseCleanup = resolve;
    });
    const cleanup = runAuthProviderLifecycle(() => cleanupGate);

    const login = requestLineLogin("line-id");
    await Promise.resolve();
    expect(liff.init).not.toHaveBeenCalled();

    releaseCleanup();
    await cleanup;
    await expect(login).resolves.toMatchObject({ accessToken: "line-access" });
    expect(liff.init).toHaveBeenCalledOnce();
  });

  it("resumeLineLogin > resumes the returned LIFF session without starting another redirect", async () => {
    const liff = createLiffStub({ isLoggedIn: true });
    vi.stubGlobal("window", {
      liff,
      history: { replaceState: vi.fn() },
      location: {
        href: "https://app-staging.gogocash.co/auth/line-callback?callbackUrl=%2Fwallet",
      },
      sessionStorage: createMemoryStorage(),
    });

    await expect(resumeLineLogin("line-id")).resolves.toEqual({
      accessToken: "line-access",
      profile: {
        displayName: "LINE User",
        pictureUrl: "https://img.example/avatar.png",
        userId: "U123",
      },
    });
    expect(liff.init).toHaveBeenCalledWith({ liffId: "line-id" });
    expect(liff.login).not.toHaveBeenCalled();
  });

  it("resumeLineLogin > restores stripped OAuth return params before LIFF init", async () => {
    const storage = createMemoryStorage();
    const returnHref =
      "https://app-staging.gogocash.co/auth/line-callback?callbackUrl=%2Fwallet&code=abc&state=xyz";
    storage.setItem("gogocash.line.auth.returnHref.v1", returnHref);
    const replaceState = vi.fn(() => {
      (window as { location: { href: string } }).location.href = returnHref;
    });
    const liff = createLiffStub({ isLoggedIn: true });
    vi.stubGlobal("window", {
      liff,
      history: { replaceState },
      location: {
        href: "https://app-staging.gogocash.co/auth/line-callback?callbackUrl=%2Fwallet",
      },
      sessionStorage: storage,
    });

    await expect(resumeLineLogin("line-id")).resolves.toMatchObject({
      accessToken: "line-access",
    });
    expect(replaceState).toHaveBeenCalledWith(null, "", returnHref);
    expect(liff.init.mock.invocationCallOrder[0]).toBeGreaterThan(
      replaceState.mock.invocationCallOrder[0],
    );
    expect(liff.login).not.toHaveBeenCalled();
  });

  it("resumeLineLogin > given no returned LINE session > fails without a redirect loop", async () => {
    const liff = createLiffStub({ isLoggedIn: false });
    vi.stubGlobal("window", {
      liff,
      history: { replaceState: vi.fn() },
      location: {
        href: "https://app-staging.gogocash.co/auth/line-callback",
      },
      sessionStorage: createMemoryStorage(),
    });

    await expect(resumeLineLogin("line-id")).rejects.toBeInstanceOf(
      LineLoginSessionMissingError,
    );
    expect(liff.login).not.toHaveBeenCalled();
  });

  // Regression: the "log in twice" report. liff.init() redeems the `code` and then
  // redirects to liffRedirectUri, so the page unloads and any post-init cleanup never
  // runs. If the snapshot survives, the NEXT load replays an already-redeemed code and
  // the first sign-in appears to fail. The snapshot must be single-use.
  it("resumeLineLogin > given liff.init consumes the code and redirects > then the code is not replayed on the next load", async () => {
    const storage = createMemoryStorage();
    const returnHref =
      "https://app.gogocash.co/auth/line-callback?callbackUrl=%2Fwallet&code=used-once&state=xyz";
    storage.setItem("gogocash.line.auth.returnHref.v1", returnHref);
    const liff = createLiffStub({ isLoggedIn: false });
    // Model the unload/redirect: init does not succeed on this load.
    liff.init.mockRejectedValue(new Error("liff redirecting"));
    vi.stubGlobal("window", {
      liff,
      history: { replaceState: vi.fn() },
      location: { href: returnHref },
      sessionStorage: storage,
    });

    await expect(resumeLineLogin("line-id")).rejects.toBeTruthy();

    expect(liff.init).toHaveBeenCalled();
    expect(storage.getItem("gogocash.line.auth.returnHref.v1")).toBeNull();
  });

  it("resumeLineLogin > clears the snapshot before liff.init can redeem the code", async () => {
    const storage = createMemoryStorage();
    const returnHref =
      "https://app.gogocash.co/auth/line-callback?callbackUrl=%2Fwallet&code=abc&state=xyz";
    storage.setItem("gogocash.line.auth.returnHref.v1", returnHref);
    let storedAtInit: string | null = "not-called";
    const liff = createLiffStub({ isLoggedIn: true });
    liff.init.mockImplementation(async () => {
      storedAtInit = storage.getItem("gogocash.line.auth.returnHref.v1");
    });
    vi.stubGlobal("window", {
      liff,
      history: { replaceState: vi.fn() },
      location: { href: returnHref },
      sessionStorage: storage,
    });

    await expect(resumeLineLogin("line-id")).resolves.toMatchObject({
      accessToken: "line-access",
    });
    // Already consumed by the time LIFF could redeem the code and unload the page.
    expect(storedAtInit).toBeNull();
  });

  it("isLineLoginConfigured > given EXPO_PUBLIC_LIFF_ID > then true", () => {
    vi.stubEnv("EXPO_PUBLIC_LIFF_ID", "2008237918-mpplkp5Q");
    expect(getLiffId()).toBe("2008237918-mpplkp5Q");
    expect(isLineLoginConfigured()).toBe(true);
  });

  it("isLineLoginConfigured > given empty LIFF id > then false", () => {
    vi.stubEnv("EXPO_PUBLIC_LIFF_ID", "");
    expect(isLineLoginConfigured()).toBe(false);
  });

  it("exchangeLineAuth > given a successful /auth/line-login > then maps session", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        token: "line-jwt",
        user: { _id: "u1", username: "LINE User", provider: "line" },
      }),
    });

    const session = await exchangeLineAuth({
      accessToken: "line-access",
      apiUrl: "https://api.example",
      country: "TH",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getConsentId: async () => "install-line",
      profile: {
        userId: "U123",
        displayName: "LINE User",
        pictureUrl: "https://img",
      },
    });

    expect(session).toMatchObject({
      access_token: "line-jwt",
      provider: "line",
      _id: "u1",
      username: "LINE User",
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.example/auth/line-login",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer line-access",
          "X-PDPA-Consent-ID": "install-line",
        }),
        body: JSON.stringify({
          id_line: "U123",
          username: "LINE User",
          picture_url: "https://img",
          country: "TH",
        }),
      }),
    );
  });

  it("exchangeLineAuth > given a referral id > then forwards it as referral_id", async () => {
    // The API has always accepted `referral_id` on /auth/line-login and passes
    // it straight into registerVerified, but nothing on the app side ever put
    // it in the body — so every LINE-path signup credited nobody, exactly the
    // fault fixed for the Firebase paths on 2026-08-11 (#2205).
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        token: "line-jwt",
        user: { _id: "u1", username: "LINE User", provider: "line" },
      }),
    });

    await exchangeLineAuth({
      accessToken: "line-access",
      apiUrl: "https://api.example",
      country: "TH",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      profile: { userId: "U123", displayName: "LINE User" },
      referralId: "K7M2QX",
    });

    const body = JSON.parse(
      (fetchImpl.mock.calls[0][1] as { body: string }).body,
    ) as Record<string, unknown>;
    expect(body.referral_id).toBe("K7M2QX");
  });

  it("exchangeLineAuth > given no referral id > then omits referral_id entirely", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        token: "line-jwt",
        user: { _id: "u1", provider: "line" },
      }),
    });

    await exchangeLineAuth({
      accessToken: "line-access",
      apiUrl: "https://api.example",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      profile: { userId: "U123" },
    });

    const body = JSON.parse(
      (fetchImpl.mock.calls[0][1] as { body: string }).body,
    ) as Record<string, unknown>;
    expect(body).not.toHaveProperty("referral_id");
  });

  it("exchangeLineAuth > given an expired LINE token > returns a typed safe error without leaking API copy", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({
        code: "LINE_TOKEN_INVALID",
        message: "sensitive provider diagnostics",
      }),
    });

    const exchangePromise = exchangeLineAuth({
      accessToken: "expired-line-access",
      apiUrl: "https://api.example",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      profile: { userId: "U123" },
    });

    await expect(exchangePromise).rejects.toMatchObject({
      kind: "session-expired",
      name: "LineAuthExchangeError",
      status: 401,
    });
    await expect(exchangePromise).rejects.not.toMatchObject({
      message: expect.stringContaining("sensitive provider diagnostics"),
    });
  });

  it("exchangeLineAuth > given an unavailable network > returns a typed provider-unavailable error", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("socket details"));

    await expect(
      exchangeLineAuth({
        accessToken: "line-access",
        apiUrl: "https://api.example",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        profile: { userId: "U123" },
      }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<LineAuthExchangeError>>({
        kind: "provider-unavailable",
        name: "LineAuthExchangeError",
        status: 0,
      }),
    );
  });

  it.each([
    ["account-disabled", "This GoGoCash account is disabled. Contact support."],
    [
      "account-link-failed",
      "We couldn't link your LINE account. Please try again or contact support.",
    ],
    [
      "provider-unavailable",
      "LINE sign-in is temporarily unavailable. Please try again.",
    ],
    ["session-expired", "Your LINE sign-in expired. Start LINE sign-in again."],
  ] as const)(
    "getLineAuthUserMessage > maps %s to actionable safe copy",
    (kind, expectedCopy) => {
      expect(getLineAuthUserMessage(new LineAuthExchangeError(kind, 503))).toBe(
        expectedCopy,
      );
    },
  );

  it("exchangeLineAuth > given a backend account-system failure > returns safe account-link recovery without retaining diagnostics", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ code: "database-host-secret" }),
    });

    await expect(
      exchangeLineAuth({
        accessToken: "line-access",
        apiUrl: "https://api.example",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        profile: { userId: "U123" },
      }),
    ).rejects.toMatchObject({
      code: undefined,
      kind: "account-link-failed",
      message:
        "We couldn't link your LINE account. Please try again or contact support.",
      status: 500,
    });
  });
});

function createLiffStub({ isLoggedIn }: { isLoggedIn: boolean }) {
  return {
    getAccessToken: vi.fn(() => "line-access"),
    getProfile: vi.fn(async () => ({
      displayName: "LINE User",
      pictureUrl: "https://img.example/avatar.png",
      userId: "U123",
    })),
    init: vi.fn(async () => undefined),
    isLoggedIn: vi.fn(() => isLoggedIn),
    login: vi.fn(),
  };
}

/** The only raw `?` in a LIFF/OAuth URL must be the query delimiter. */
function expectNoRawQuestionMarkInQueryValues(href: string): void {
  const queryStart = href.indexOf("?");
  expect(queryStart).toBeGreaterThan(-1);
  expect(href.slice(queryStart + 1)).not.toContain("?");
}

function extractExportedFunction(source: string, name: string): string {
  const start = source.indexOf(`export function ${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  const from = source.slice(start);
  const brace = from.indexOf("{");
  expect(brace, name).toBeGreaterThan(-1);
  let depth = 0;
  for (let index = brace; index < from.length; index += 1) {
    const character = from[index];
    if (character === "{") {
      depth += 1;
    } else if (character === "}") {
      depth -= 1;
      if (depth === 0) {
        return from.slice(0, index + 1);
      }
    }
  }
  throw new Error(`could not extract ${name}`);
}

function createMemoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    clear: () => values.clear(),
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() {
      return values.size;
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}
