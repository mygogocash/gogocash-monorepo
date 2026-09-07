import { afterEach, describe, expect, it, vi } from "vitest";

import {
  buildMiniPaySiweMessage,
  exchangeMiniPaySiweAuth,
  isMiniPayRuntime,
  readMiniPayEthereumProvider,
  startMiniPaySiweAutoLogin,
} from "@mobile/auth/minipaySiwe";

describe("MiniPay runtime detection", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("isMiniPayRuntime > given ethereum.isMiniPay > then true", () => {
    vi.stubGlobal("window", {
      ethereum: { isMiniPay: true, request: vi.fn() },
    });
    expect(isMiniPayRuntime()).toBe(true);
  });

  it("isMiniPayRuntime > given plain injected ethereum > then false", () => {
    vi.stubGlobal("window", {
      ethereum: { isMetaMask: true, request: vi.fn() },
    });
    expect(isMiniPayRuntime()).toBe(false);
  });

  it("isMiniPayRuntime > given window without ethereum > then false", () => {
    vi.stubGlobal("window", {});
    expect(isMiniPayRuntime()).toBe(false);
  });

  it("readMiniPayEthereumProvider > given MiniPay > then returns the provider", () => {
    const ethereum = { isMiniPay: true, request: vi.fn() };
    vi.stubGlobal("window", { ethereum });
    expect(readMiniPayEthereumProvider()).toBe(ethereum);
  });
});

describe("MiniPay SIWE message + exchange", () => {
  it("buildMiniPaySiweMessage > given domain address nonce > then emits EIP-4361 fields the API parses", () => {
    const message = buildMiniPaySiweMessage({
      address: `0x${"a".repeat(40)}`,
      chainId: 42220,
      domain: "app.gogocash.co",
      issuedAt: "2026-07-27T05:00:00.000Z",
      nonce: "abc123nonce",
      uri: "https://app.gogocash.co/login",
    });

    expect(message).toContain(
      "app.gogocash.co wants you to sign in with your Ethereum account:",
    );
    expect(message).toContain(`0x${"a".repeat(40)}`);
    expect(message).toContain("URI: https://app.gogocash.co/login");
    expect(message).toContain("Chain ID: 42220");
    expect(message).toContain("Nonce: abc123nonce");
    expect(message).toContain("Issued At: 2026-07-27T05:00:00.000Z");
  });

  it("exchangeMiniPaySiweAuth > given a successful API response > then maps to a mobile session", async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({
        token: "jwt-minipay",
        user: {
          _id: "u1",
          address: `0x${"a".repeat(40)}`,
          provider: "minipay",
        },
        is_new_user: false,
        auth_flow: "login",
      }),
    );

    const session = await exchangeMiniPaySiweAuth({
      address: `0x${"a".repeat(40)}`,
      apiUrl: "https://api.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getConsentId: async () => "install-minipay",
      message: "msg",
      signature: `0x${"1".repeat(130)}`,
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.gogocash.co/auth/minipay-siwe",
      expect.objectContaining({
        headers: expect.objectContaining({
          "X-PDPA-Consent-ID": "install-minipay",
        }),
        method: "POST",
      }),
    );
    expect(session).toMatchObject({
      access_token: "jwt-minipay",
      provider: "minipay",
      wallet: `0x${"a".repeat(40)}`,
    });
  });

  it("exchangeMiniPaySiweAuth > given explicit age attestation > then sends it with the signed wallet exchange", async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({
        token: "jwt-minipay",
        user: { _id: "u1", provider: "minipay" },
      }),
    );

    await exchangeMiniPaySiweAuth({
      address: `0x${"a".repeat(40)}`,
      ageAttested: true,
      apiUrl: "https://api.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      message: "msg",
      signature: `0x${"1".repeat(130)}`,
    });

    const request = (
      fetchImpl.mock.calls as unknown as Array<[unknown, RequestInit]>
    )[0]?.[1];
    expect(request).toBeDefined();
    expect(JSON.parse(String(request?.body))).toMatchObject({
      age_attested: true,
    });
  });

  it("exchangeMiniPaySiweAuth > given a short referral code > then forwards it as referral_id", async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({
        token: "jwt-minipay",
        user: { _id: "u1", provider: "minipay" },
      }),
    );

    await exchangeMiniPaySiweAuth({
      address: `0x${"a".repeat(40)}`,
      apiUrl: "https://api.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      message: "msg",
      referralId: "K7M2QX",
      signature: `0x${"1".repeat(130)}`,
    });

    const request = (
      fetchImpl.mock.calls as unknown as Array<[unknown, RequestInit]>
    )[0]?.[1];
    expect(JSON.parse(String(request?.body))).toMatchObject({
      referral_id: "K7M2QX",
    });
  });
});

describe("MiniPay SIWE auto-login", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("startMiniPaySiweAutoLogin > given non-MiniPay runtime > then makes no request", async () => {
    vi.stubGlobal("window", { ethereum: { isMetaMask: true } });
    const fetchImpl = vi.fn();
    await expect(
      startMiniPaySiweAutoLogin({
        apiUrl: "https://api.gogocash.co",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).resolves.toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("startMiniPaySiweAutoLogin > given MiniPay but no apiUrl > then makes no request", async () => {
    vi.stubGlobal("window", {
      ethereum: { isMiniPay: true, request: vi.fn() },
    });
    const fetchImpl = vi.fn();
    await expect(
      startMiniPaySiweAutoLogin({
        apiUrl: "   ",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).resolves.toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("startMiniPaySiweAutoLogin > given another login completes while the wallet prompt is open > then preserves the newer session", async () => {
    const address = `0x${"a".repeat(40)}`;
    const request = vi.fn(async ({ method }: { method: string }) =>
      method === "eth_requestAccounts" ? [address] : `0x${"1".repeat(130)}`,
    );
    vi.stubGlobal("window", {
      ethereum: { isMiniPay: true, request },
      location: {
        host: "preview.gogocash.co",
        origin: "https://preview.gogocash.co",
      },
    });
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ nonce: "abc123nonce" }))
      .mockResolvedValueOnce(
        Response.json({
          token: "jwt-minipay",
          user: { _id: "wallet-user", address, provider: "minipay" },
        }),
      );
    const setSession = vi.fn();
    const setSessionIfEmpty = vi.fn().mockReturnValue(false);
    const sessionStore = {
      clearSession: vi.fn(),
      getSession: vi.fn().mockResolvedValueOnce(null),
      setSession,
      setSessionIfEmpty,
    };

    await expect(
      startMiniPaySiweAutoLogin({
        apiUrl: "https://api-preview.gogocash.co",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        sessionStore,
      }),
    ).resolves.toBe(false);
    expect(sessionStore.getSession).toHaveBeenCalledOnce();
    expect(setSessionIfEmpty).toHaveBeenCalledWith(
      expect.objectContaining({ access_token: "jwt-minipay" }),
    );
    expect(setSession).not.toHaveBeenCalled();
  });
});
