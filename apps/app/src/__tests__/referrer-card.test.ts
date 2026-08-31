import { describe, expect, it, vi } from "vitest";

import { fetchReferrerCard } from "@mobile/auth/referrerCard";

/**
 * The invited friend sees who sent them (founder decision 2026-08-31: picture
 * and username, nothing else). This runs before anyone is signed in and is pure
 * decoration — every failure path must return null so the sign-up form is never
 * blocked by it.
 */
describe("fetchReferrerCard", () => {
  it("given a known code > returns the picture and username", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        referrer: { username: "Nok", avatar_url: "https://img/nok.png" },
      }),
    });

    await expect(
      fetchReferrerCard({
        apiUrl: "https://api.example/",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        referralId: "K7M2QX",
      }),
    ).resolves.toEqual({ avatarUrl: "https://img/nok.png", username: "Nok" });

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.example/user/referrer/K7M2QX",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("percent-encodes the code so a hostile value cannot reshape the path", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ referrer: null }),
    });

    await fetchReferrerCard({
      apiUrl: "https://api.example",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      referralId: "../../admin/users",
    });

    expect(fetchImpl.mock.calls[0][0]).toBe(
      "https://api.example/user/referrer/..%2F..%2Fadmin%2Fusers",
    );
  });

  it("given an unknown code > returns null", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ referrer: null }),
    });
    await expect(
      fetchReferrerCard({
        apiUrl: "https://api.example",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        referralId: "K7M2QX",
      }),
    ).resolves.toBeNull();
  });

  it("given a nameless referrer > returns null rather than an empty card", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ referrer: { username: "  ", avatar_url: null } }),
    });
    await expect(
      fetchReferrerCard({
        apiUrl: "https://api.example",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        referralId: "K7M2QX",
      }),
    ).resolves.toBeNull();
  });

  it.each([
    ["a rejected request", () => Promise.reject(new Error("offline"))],
    ["a rate-limit response", () => Promise.resolve({ ok: false, status: 429 })],
    ["malformed json", () => Promise.resolve({ ok: true, json: async () => { throw new Error("bad"); } })],
  ])("given %s > returns null and never throws", async (_label, impl) => {
    await expect(
      fetchReferrerCard({
        apiUrl: "https://api.example",
        fetchImpl: impl as unknown as typeof fetch,
        referralId: "K7M2QX",
      }),
    ).resolves.toBeNull();
  });

  it("given no referral at all > does not call the API", async () => {
    const fetchImpl = vi.fn();
    await expect(
      fetchReferrerCard({
        apiUrl: "https://api.example",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        referralId: null,
      }),
    ).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
