import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Platform } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getSharedMobileApiClient,
  resetSharedMobileApiClientForTests,
} from "../api/sharedClient";
import {
  getSharedSessionStore,
  resetSharedSessionStoreForTests,
} from "../auth/sharedSessionStore";
import type { MobileSessionStore } from "../auth/session";

function makeStore(): MobileSessionStore {
  return {
    clearSession: vi.fn(async () => {}),
    getSession: vi.fn(async () => ({ access_token: "t" })),
    setSession: vi.fn(async () => {}),
  };
}

async function seedSharedStore(store: MobileSessionStore | null) {
  await getSharedSessionStore(async () => store);
}

describe("getSharedMobileApiClient", () => {
  afterEach(() => {
    resetSharedMobileApiClientForTests();
    resetSharedSessionStoreForTests();
  });

  it("given the same apiUrl twice > then returns the identical client instance", async () => {
    await seedSharedStore(makeStore());

    const first = await getSharedMobileApiClient("https://api-staging.gogocash.co");
    const second = await getSharedMobileApiClient("https://api-staging.gogocash.co");

    expect(first).not.toBeNull();
    expect(second).toBe(first);
  });

  it("given a different apiUrl > then builds a new client", async () => {
    await seedSharedStore(makeStore());

    const first = await getSharedMobileApiClient("https://api-staging.gogocash.co");
    const second = await getSharedMobileApiClient("http://localhost:8080");

    expect(second).not.toBe(first);
  });

  it("given no session store is available > then resolves null", async () => {
    await seedSharedStore(null);

    const client = await getSharedMobileApiClient("https://api-staging.gogocash.co");

    expect(client).toBeNull();
  });
});

describe("useCustomerAccountResource source contract", () => {
  it("the hook no longer rebuilds the session store or client inside queryFn", () => {
    const resourceFile = readFileSync(
      join(__dirname, "..", "account", "customerAccountResource.ts"),
      "utf8"
    );

    expect(resourceFile).toContain("getSharedMobileApiClient");
    expect(resourceFile).not.toContain("createAvailableSessionStore");
  });

  it("the shared client delegates authenticated 401s to the full mobile teardown", () => {
    const sharedClientFile = readFileSync(
      join(__dirname, "..", "api", "sharedClient.ts"),
      "utf8",
    );

    expect(sharedClientFile).toContain("clearMobileAppSession");
    expect(sharedClientFile).toContain(
      "invalidateSession: invalidateSharedMobileSession",
    );
    expect(sharedClientFile).not.toContain("getCachedFirebaseIdToken");
  });
});

/*
 * The one consent path in the app that is silent by construction rather than by
 * fail-closed design (#1496).
 *
 * Every other injectable consent reader survives an unwired caller: the five
 * auth transports funnel through `readPdpaConsentHeaders`, whose parameter
 * carries a default. `api/client.ts` does not — `getConsentId` there is optional
 * with no default (client.ts:104) and is read through optional chaining
 * (client.ts:310, :317), so the header simply never gets built.
 *
 * `sharedClient.ts` is the only non-test construction site of
 * createMobileApiClient, which makes that one property the sole thing putting
 * X-PDPA-Consent-ID on authenticated traffic. Deleting it was verified to leave
 * `tsc --noEmit` clean apart from the now-unused import, and the whole unit lane
 * green at 455 files / 4198 tests — nothing else notices.
 *
 * Asserted behaviourally rather than by source text so a rename cannot pass, and
 * so wiring a reader that resolves nothing fails too.
 */
describe("shared api client consent wiring (#1496)", () => {
  afterEach(() => {
    resetSharedMobileApiClientForTests();
    resetSharedSessionStoreForTests();
    vi.unstubAllGlobals();
  });

  it("puts X-PDPA-Consent-ID on an authenticated request", async () => {
    await seedSharedStore(makeStore());
    // Parameters are declared so `mock.calls[0][1]` is a two-element tuple —
    // an argument-less mock infers a length-0 tuple and the header read below
    // stops typechecking.
    const fetchSpy = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit) =>
        Response.json({ ok: true }, { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchSpy);

    const client = await getSharedMobileApiClient(
      "https://api-staging.gogocash.co",
    );
    await client?.get("/offer");

    const headers = fetchSpy.mock.calls[0]?.[1]?.headers as Record<
      string,
      string
    >;
    // The real getOrCreateConsentId is deliberately not mocked: it mints a
    // `c_<base36>_<random>` id even when storage is unavailable, which is the
    // node lane's situation, so the assertion still proves the whole chain from
    // the wiring through to the header.
    expect(headers["X-PDPA-Consent-ID"]).toMatch(/^c_/);
  });
});

/*
 * #3096 — `sharedClient.ts` is the only non-test construction site of
 * createMobileApiClient, so it is the one seam that puts the app build on every
 * tracking-tap request (mint, Xtra click, manual click, GoGoTrack activate,
 * sponsor /go). Asserted through a real request, like the consent wiring above.
 */
describe("shared api client build header wiring (#3096)", () => {
  const originalOS = Platform.OS;

  afterEach(() => {
    (Platform as { OS: string }).OS = originalOS;
    resetSharedMobileApiClientForTests();
    resetSharedSessionStoreForTests();
    vi.unstubAllGlobals();
  });

  async function mintHeaders(): Promise<Record<string, string>> {
    await seedSharedStore(makeStore());
    const fetchSpy = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit) =>
        Response.json({ deeplink: "https://invl.me/x" }, { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchSpy);
    const client = await getSharedMobileApiClient(
      "https://api-staging.gogocash.co",
    );
    await client?.post("/affiliate/tracking-link", { offer_id: 5031 });
    return fetchSpy.mock.calls[0]?.[1]?.headers as Record<string, string>;
  }

  it("puts X-GoGoCash-Client on a native build's mint request", async () => {
    (Platform as { OS: string }).OS = "android";
    // expo-application is stubbed to 1.0.0 in the node lane.
    expect((await mintHeaders())["X-GoGoCash-Client"]).toBe("android/1.0.0");
  });

  it("sends no X-GoGoCash-Client from a web build yet (CORS rollout order)", async () => {
    (Platform as { OS: string }).OS = "web";
    expect(await mintHeaders()).not.toHaveProperty("X-GoGoCash-Client");
  });
});
