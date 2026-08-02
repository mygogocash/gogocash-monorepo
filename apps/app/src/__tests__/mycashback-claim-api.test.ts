import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createMyCashbackClaimApi,
  interpretMyCashbackClaimResult,
} from "@mobile/account/mycashbackClaimApi";
import { ApiError } from "@mobile/api/client";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("createMyCashbackClaimApi (#957)", () => {
  it("given email request > then posts to claim/email/request with session JWT", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 201,
      text: async () =>
        JSON.stringify({
          success: true,
          message: "If that email is registered with MyCashBack, a verification code has been sent to it.",
        }),
    });

    const api = createMyCashbackClaimApi({
      apiUrl: "https://api.example.com/",
      accessToken: "backend-jwt",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    await api.requestEmailClaim("user@example.com");

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.example.com/user/mycashback/claim/email/request",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer backend-jwt",
        }),
        body: JSON.stringify({ email: "user@example.com" }),
      }),
    );
  });

  it("given phone claim > then puts Firebase idToken in the body, not Authorization", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 201,
      text: async () =>
        JSON.stringify({
          success: true,
          linked: ["abc"],
          conflicted: [],
          alreadyLinked: [],
        }),
    });

    const api = createMyCashbackClaimApi({
      apiUrl: "https://api.example.com",
      accessToken: "backend-jwt",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    await api.claimByPhone("firebase-phone-id-token");

    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit;
    expect(init.headers).toEqual(
      expect.objectContaining({ Authorization: "Bearer backend-jwt" }),
    );
    expect(init.body).toBe(
      JSON.stringify({ idToken: "firebase-phone-id-token" }),
    );
    expect(String(init.body)).not.toContain("backend-jwt");
  });

  it("given API 403 > then surfaces ApiError with status", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      text: async () =>
        JSON.stringify({
          message: "MyCashback account linking is not enabled.",
        }),
    });

    const api = createMyCashbackClaimApi({
      apiUrl: "https://api.example.com",
      accessToken: "backend-jwt",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    await expect(api.verifyEmailClaim("a@b.com", "123456")).rejects.toEqual(
      expect.objectContaining({
        name: "ApiError",
        status: 403,
        message: "MyCashback account linking is not enabled.",
      } satisfies Partial<ApiError>),
    );
  });
});

describe("interpretMyCashbackClaimResult (#957)", () => {
  it("given newly linked ids > then linked", () => {
    expect(
      interpretMyCashbackClaimResult({
        linked: ["a"],
        conflicted: [],
        alreadyLinked: [],
      }),
    ).toEqual({ kind: "linked", linkedCount: 1, alreadyLinkedCount: 0 });
  });

  it("given only alreadyLinked > then already-linked", () => {
    expect(
      interpretMyCashbackClaimResult({
        linked: [],
        conflicted: [],
        alreadyLinked: ["a"],
      }),
    ).toEqual({ kind: "already-linked", alreadyLinkedCount: 1 });
  });

  it("given conflicted ids > then conflict", () => {
    expect(
      interpretMyCashbackClaimResult({
        linked: [],
        conflicted: ["x"],
        alreadyLinked: [],
      }),
    ).toEqual({ kind: "conflict", conflictedCount: 1 });
  });

  it("given empty result > then no-match", () => {
    expect(
      interpretMyCashbackClaimResult({
        linked: [],
        conflicted: [],
        alreadyLinked: [],
      }),
    ).toEqual({ kind: "no-match" });
  });
});
