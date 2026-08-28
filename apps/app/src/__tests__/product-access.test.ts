import { afterEach, describe, expect, it, vi } from "vitest";

import {
  fetchProductAccessMe,
  parseProductAccessMe,
  productAccessSessionKey,
  resetProductAccessMeForTests,
} from "@mobile/productAccess";

afterEach(() => {
  resetProductAccessMeForTests();
});

describe("parseProductAccessMe", () => {
  it("accepts the me overlay and rejects junk", () => {
    expect(parseProductAccessMe({ spend: false, compare: true })).toEqual({
      spend: false,
      compare: true,
    });
    expect(parseProductAccessMe({ spend: 1, compare: false })).toBeNull();
    expect(parseProductAccessMe(null)).toBeNull();
  });
});

describe("product-access last-good isolation", () => {
  it("keys guest separately from an authenticated session", () => {
    expect(productAccessSessionKey(null)).toBe("guest");
    expect(productAccessSessionKey("")).toBe("guest");
    expect(productAccessSessionKey("token-a")).not.toBe(
      productAccessSessionKey("token-b"),
    );
    expect(productAccessSessionKey("token-a")).not.toContain("token-a");
  });

  it("does not reuse member A's grants when member B's fetch fails", async () => {
    const ok = vi.fn(
      async () =>
        new Response(JSON.stringify({ spend: true, compare: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    await expect(
      fetchProductAccessMe(
        "https://api.example",
        "token-a",
        ok as typeof fetch,
      ),
    ).resolves.toEqual({ spend: true, compare: true });

    const fail = vi.fn(async () => {
      throw new Error("offline");
    });
    await expect(
      fetchProductAccessMe(
        "https://api.example",
        "token-b",
        fail as typeof fetch,
      ),
    ).resolves.toEqual({ spend: false, compare: false });
  });

  it("reuses last-good only for the same session after a blip", async () => {
    const ok = vi.fn(
      async () =>
        new Response(JSON.stringify({ spend: true, compare: false }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    await fetchProductAccessMe(
      "https://api.example",
      "token-a",
      ok as typeof fetch,
    );
    const fail = vi.fn(async () => {
      throw new Error("timeout");
    });
    await expect(
      fetchProductAccessMe(
        "https://api.example",
        "token-a",
        fail as typeof fetch,
      ),
    ).resolves.toEqual({ spend: true, compare: false });
  });
});
