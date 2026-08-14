import { afterEach, describe, expect, it, vi } from "vitest";

import {
  fetchAuthProviderAvailability,
  parseAuthProviderAvailability,
  resetAuthProviderAvailabilityCacheForTests,
  resolveAvailabilityPlatform,
} from "@mobile/auth/authProviderAvailability";

const API = "https://api-staging.gogocash.co";

const okResponse = (payload: unknown) =>
  ({
    json: async () => payload,
    ok: true,
    status: 200,
  }) as unknown as Response;

afterEach(() => {
  resetAuthProviderAvailabilityCacheForTests();
});

describe("parseAuthProviderAvailability", () => {
  it("keeps recognised platforms and providers", () => {
    expect(
      parseAuthProviderAvailability({
        ios: { apple: true, google: false },
        web: { line: true },
      }),
    ).toEqual({ ios: { apple: true, google: false }, web: { line: true } });
  });

  /*
   * This is an UNAUTHENTICATED endpoint, so the payload is untrusted input.
   * A non-boolean must be dropped rather than coerced: `"false"` is truthy in
   * JavaScript, so coercion would turn a server-side mistake into an ENABLED
   * provider — the direction that costs an App Store rejection.
   */
  it("drops non-boolean values rather than coercing them", () => {
    expect(
      parseAuthProviderAvailability({
        ios: { apple: "false", google: 1, line: null, telegram: true },
      }),
    ).toEqual({ ios: { telegram: true } });
  });

  it("drops unknown platform and provider keys", () => {
    expect(
      parseAuthProviderAvailability({
        ios: { apple: true, myspace: true },
        windowsPhone: { google: true },
      }),
    ).toEqual({ ios: { apple: true } });
  });

  it.each([null, undefined, 42, "matrix", true])(
    "rejects a non-object payload (%s)",
    (payload) => {
      expect(parseAuthProviderAvailability(payload)).toBeUndefined();
    },
  );

  it("returns an empty matrix for an empty object, which means no opinion", () => {
    expect(parseAuthProviderAvailability({})).toEqual({});
  });
});

describe("fetchAuthProviderAvailability", () => {
  it("returns the parsed matrix on success", async () => {
    const fetchImpl = vi.fn(async () => okResponse({ web: { google: false } }));

    await expect(
      fetchAuthProviderAvailability(API, fetchImpl as unknown as typeof fetch),
    ).resolves.toEqual({ web: { google: false } });

    const [url] = fetchImpl.mock.calls[0] as unknown as [string];
    expect(url).toBe(`${API}/auth/provider-availability`);
  });

  it("trims a trailing slash rather than requesting a doubled path", async () => {
    const fetchImpl = vi.fn(async () => okResponse({}));

    await fetchAuthProviderAvailability(
      `${API}/`,
      fetchImpl as unknown as typeof fetch,
    );

    expect((fetchImpl.mock.calls[0] as unknown as [string])[0]).toBe(
      `${API}/auth/provider-availability`,
    );
  });

  /*
   * The fail-safe contract, and the reason this module exists rather than a bare
   * fetch at the call site. Every one of these must yield `undefined`, which the
   * resolver reads as "keep the compiled defaults".
   *
   * Returning an empty matrix instead would be equivalent TODAY and a trap
   * tomorrow: the next person to read absence as "disabled" would turn every
   * network blip into a sign-in screen with no social buttons.
   */
  it("returns undefined when the request rejects", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("offline");
    });

    await expect(
      fetchAuthProviderAvailability(API, fetchImpl as unknown as typeof fetch),
    ).resolves.toBeUndefined();
  });

  it("returns undefined on a non-ok response", async () => {
    const fetchImpl = vi.fn(
      async () =>
        ({
          json: async () => ({}),
          ok: false,
          status: 503,
        }) as unknown as Response,
    );

    await expect(
      fetchAuthProviderAvailability(API, fetchImpl as unknown as typeof fetch),
    ).resolves.toBeUndefined();
  });

  it("returns undefined when the body is not valid JSON", async () => {
    const fetchImpl = vi.fn(
      async () =>
        ({
          json: async () => {
            throw new Error("invalid json");
          },
          ok: true,
          status: 200,
        }) as unknown as Response,
    );

    await expect(
      fetchAuthProviderAvailability(API, fetchImpl as unknown as typeof fetch),
    ).resolves.toBeUndefined();
  });

  it("returns undefined without calling fetch when no apiUrl is configured", async () => {
    const fetchImpl = vi.fn();

    await expect(
      fetchAuthProviderAvailability("", fetchImpl as unknown as typeof fetch),
    ).resolves.toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  /*
   * Why the last-good cache exists: without it a single failed refresh drops back
   * to compiled defaults and VISIBLY re-adds buttons an admin turned off. The
   * screen would flap with the network.
   */
  it("serves the last good matrix when a later request fails", async () => {
    const good = vi.fn(async () => okResponse({ web: { google: false } }));
    await fetchAuthProviderAvailability(API, good as unknown as typeof fetch);

    const failing = vi.fn(async () => {
      throw new Error("offline");
    });

    await expect(
      fetchAuthProviderAvailability(API, failing as unknown as typeof fetch),
    ).resolves.toEqual({ web: { google: false } });
  });

  it("passes an abort signal so a hung request cannot hold the sign-in screen", async () => {
    const fetchImpl = vi.fn(async () => okResponse({}));

    await fetchAuthProviderAvailability(
      API,
      fetchImpl as unknown as typeof fetch,
    );

    const [, init] = fetchImpl.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
});

describe("resolveAvailabilityPlatform", () => {
  it.each(["ios", "android", "web"] as const)("maps %s to itself", (os) => {
    expect(resolveAvailabilityPlatform(os)).toBe(os);
  });

  /*
   * MiniApp must win over the OS. A Telegram Mini App runs in a web view, so
   * Platform.OS reports `web` while the row an admin means to configure is
   * `miniapp`. Resolving to `web` there would apply the wrong row and quietly
   * ignore what the operator set.
   */
  it("prefers miniapp over the reported OS", () => {
    expect(resolveAvailabilityPlatform("web", { miniAppRuntime: true })).toBe(
      "miniapp",
    );
    expect(resolveAvailabilityPlatform("ios", { miniAppRuntime: true })).toBe(
      "miniapp",
    );
  });

  it("returns undefined for an OS with no matrix row", () => {
    // `windows` has no row, and inventing one would be worse than having none:
    // undefined keeps the compiled defaults.
    expect(resolveAvailabilityPlatform("windows")).toBeUndefined();
  });
});
