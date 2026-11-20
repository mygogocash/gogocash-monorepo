import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #6834 step 1 removed GoGoSpend from the member app but kept product access
 * untouched: `GET /product-access/me` still answers both keys, and Compare
 * still reads it. This drives the real hook the shop page uses
 * (`useMarketCompareEnabled`): market chrome from `GET /app-chrome`, access
 * from `GET /product-access/me`, nothing in between mocked.
 */
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({ access_token: "compare-member-token", market: "TH" }),
}));
vi.mock("@mobile/i18n/LocaleProvider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/i18n/LocaleProvider")>()),
  useRegion: () => ({ region: "TH", regionSource: "device", setRegion: () => undefined }),
}));
vi.mock("@mobile/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/config/env")>();
  return { ...actual, getMobileEnv: () => ({ ...actual.getMobileEnv(), apiUrl: "https://api.test" }) };
});

import { resetAppChromeCacheForTests, useMarketCompareEnabled } from "@mobile/navigation/appChrome";
import { resetProductAccessMeForTests } from "@mobile/productAccess";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    status,
  });
}

/** Answers the two reads the hook makes; records every URL it was asked for. */
function stubApi(productAccess: unknown): string[] {
  const urls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("/app-chrome")) {
        return json({ market: "TH", features: { compare: "live", spend: "hidden" } });
      }
      if (url.endsWith("/product-access/me")) return json(productAccess);
      return json({}, 404);
    }),
  );
  return urls;
}

/** Both reads answered and every promise behind them settled. */
async function settle(urls: string[]): Promise<void> {
  await waitFor(() => {
    expect(urls.some((url) => url.includes("/app-chrome"))).toBe(true);
    expect(urls.some((url) => url.endsWith("/product-access/me"))).toBe(true);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("GoGoCompare once GoGoSpend left the member app (#6834)", () => {
  beforeEach(() => {
    resetAppChromeCacheForTests();
    resetProductAccessMeForTests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("given access allows Compare and Spend is off > then Compare shows", async () => {
    stubApi({ compare: true, spend: false });
    const { result } = renderHook(() => useMarketCompareEnabled());
    await waitFor(() => expect(result.current).toBe(true));
  });

  it("given access does not allow Compare > then Compare stays hidden", async () => {
    const urls = stubApi({ compare: false, spend: false });
    const { result } = renderHook(() => useMarketCompareEnabled());
    await settle(urls);
    expect(result.current).toBe(false);
  });

  it("given an answer without the spend key > then Compare is denied too, so the API must keep sending spend:false", async () => {
    const urls = stubApi({ compare: true });
    const { result } = renderHook(() => useMarketCompareEnabled());
    await settle(urls);
    expect(result.current).toBe(false);
  });
});
