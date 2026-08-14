import { afterEach, describe, expect, it, vi } from "vitest";

import { resolveFirebaseAuthDomain } from "@mobile/auth/firebaseClient";

const CONFIGURED = "gogocash-7518f.firebaseapp.com";

describe("firebase client auth domain", () => {
  it.each([
    "app.gogocash.co",
    "preview.gogocash.co",
    "app-staging.gogocash.co",
  ])(
    "uses the hosted app origin for %s so Safari redirect state stays first-party",
    (hostname) => {
      expect(
        resolveFirebaseAuthDomain(
          "gogocash-7518f.firebaseapp.com",
          hostname,
        ),
      ).toBe(hostname);
    },
  );

  it.each([
    "localhost",
    "customer.example",
    "service.up.railway.app",
    "beta.gogocash.co",
    "gogocash.co",
    "staging.gogocash.co",
    "www.gogocash.co",
    "",
  ])(
    "keeps the configured Firebase helper for non-hosted origin %s",
    (hostname) => {
      expect(
        resolveFirebaseAuthDomain(
          "gogocash-7518f.firebaseapp.com",
          hostname,
        ),
      ).toBe("gogocash-7518f.firebaseapp.com");
    },
  );
});

/*
 * Every case above passes `currentHostname` explicitly, so until now neither the
 * default parameter nor `getCurrentWebHostname` had ever executed under test —
 * while the ONLY production caller (`getFirebaseClientConfig`,
 * firebaseClient.ts:94) omits the argument and therefore runs exactly the
 * untested path.
 *
 * Deleting the default is compile-caught, but a change to how the hostname is
 * read is not, and the failure is silent in the worst way: pick up a value that
 * misses SAME_ORIGIN_FIREBASE_AUTH_HOSTS and the config falls back to
 * `*.firebaseapp.com`, Safari partitions the redirect iframe, and account
 * selection appears to succeed while `getRedirectResult` returns null. No error,
 * no failed request — just web sign-in that never completes.
 */
describe("firebase auth domain resolves its own hostname (#1496 follow-up)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // The unit lane runs `environment: "node"` with react-native aliased to
  // react-native-web, so Platform.OS is already "web" and only `window` is
  // missing. Stubbing it is what reaches the real branch.
  it("given a hosted origin and no explicit hostname > then uses the same-origin domain", () => {
    vi.stubGlobal("window", { location: { hostname: "app.gogocash.co" } });

    expect(resolveFirebaseAuthDomain(CONFIGURED)).toBe("app.gogocash.co");
  });

  /*
   * The specific regression the guard exists for. `window.location.host` carries
   * the port and `hostname` does not, so swapping one for the other still reads
   * fine and still typechecks, but every hosted origin stops matching the Set.
   * Both fields are stubbed with divergent values so the assertion can only pass
   * if the implementation reads `hostname`.
   */
  it("reads location.hostname, not location.host", () => {
    vi.stubGlobal("window", {
      location: { host: "app.gogocash.co:443", hostname: "app.gogocash.co" },
    });

    expect(resolveFirebaseAuthDomain(CONFIGURED)).toBe("app.gogocash.co");
  });

  it("given a non-hosted origin and no explicit hostname > then keeps the configured helper", () => {
    vi.stubGlobal("window", { location: { hostname: "localhost" } });

    expect(resolveFirebaseAuthDomain(CONFIGURED)).toBe(CONFIGURED);
  });

  // Native, and server-side rendering: there is no window to read, and the
  // configured helper is the only correct answer. Native redirect auth does not
  // use the iframe at all.
  it("given no window at all > then keeps the configured helper", () => {
    vi.stubGlobal("window", undefined);

    expect(resolveFirebaseAuthDomain(CONFIGURED)).toBe(CONFIGURED);
  });

  it("given a window without a usable location > then keeps the configured helper", () => {
    vi.stubGlobal("window", { location: {} });

    expect(resolveFirebaseAuthDomain(CONFIGURED)).toBe(CONFIGURED);
  });

  // Hostnames arrive case-insensitively from the browser; the resolver lowercases
  // before the lookup, and the value it returns is the normalized one.
  it("normalizes a mixed-case hosted hostname", () => {
    vi.stubGlobal("window", { location: { hostname: "App.GoGoCash.CO" } });

    expect(resolveFirebaseAuthDomain(CONFIGURED)).toBe("app.gogocash.co");
  });
});
