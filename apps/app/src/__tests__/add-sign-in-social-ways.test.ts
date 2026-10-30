import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  fetchStepUpMethods,
  proveForSignInAdd,
  requestMiniPayProofNonce,
  resolveStepUpMethodSupport,
  STEP_UP_ELSEWHERE_COPY,
  type StepUpMethodSupportContext,
} from "@mobile/auth/addSignInProof";
import { signMiniPayReauthMessage } from "@mobile/auth/minipaySiwe";
import type { TelegramAuthPayload } from "@mobile/auth/telegramLogin";
import { translateCopy } from "@mobile/i18n/messages";
import { PROFILE_INFO_GUIDE_COPY } from "@mobile/screens/guide/profileInfo/profileInfoGuideCopy";

/* #3670 app s3a: the Telegram and MiniPay ways of "Confirm it's you". */

type Reply = { status: number; body: unknown };
type Call = {
  authorization: string | null;
  body: unknown;
  method: string;
  url: string;
};

function fakeFetch(replies: Reply[]) {
  const calls: Call[] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({
      authorization: headers.Authorization ?? null,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      method: String(init?.method),
      url,
    });
    const reply = replies.shift();
    if (!reply) throw new TypeError("network down");
    return {
      json: async () => reply.body,
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
    } as unknown as Response;
  });
  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch };
}

const BASE = { apiUrl: "https://api.test/", backendAccessToken: "backend-jwt" };
const PROOF_REPLY: Reply = {
  body: { purpose: "phone_add", reauth_proof: "proof-1" },
  status: 201,
};
const TELEGRAM: TelegramAuthPayload = {
  auth_date: 1_761_800_000,
  first_name: "Somchai",
  hash: "ab".repeat(32),
  id: 424242,
  username: "somchai_tg",
};
const NONCE = "0123456789abcdef0123456789abcdef";
const SIGNATURE = `0x${"1".repeat(130)}`;
const WEB: StepUpMethodSupportContext = {
  hasEmail: false,
  hasPhone: false,
  miniPayRuntime: false,
  nativeFacebookConfigured: false,
  nativeLineConfigured: false,
  platform: "web",
  purpose: "phone_add",
  restrictedInAppBrowser: false,
  telegramLoginConfigured: true,
  telegramMiniApp: false,
};

describe("step 1 with Telegram or MiniPay: the request bodies (#3670 s3a)", () => {
  it("a Telegram confirmation > the purpose and the widget result, unchanged", async () => {
    const api = fakeFetch([PROOF_REPLY]);
    await expect(
      proveForSignInAdd({
        ...BASE,
        fetchImpl: api.fetchImpl,
        purpose: "phone_add",
        telegram: TELEGRAM,
      }),
    ).resolves.toEqual({ reauthProof: "proof-1" });
    expect(api.calls).toEqual([
      {
        authorization: "Bearer backend-jwt",
        body: { purpose: "phone_add", telegram: TELEGRAM },
        method: "POST",
        url: "https://api.test/auth/reauth/add-sign-in",
      },
    ]);
  });

  it("a MiniPay signature > the purpose and only the message and the signature", async () => {
    const api = fakeFetch([PROOF_REPLY]);
    const signed = {
      address: `0x${"a".repeat(40)}`,
      message: "siwe message",
      signature: SIGNATURE,
    };
    await proveForSignInAdd({
      ...BASE,
      fetchImpl: api.fetchImpl,
      miniPay: signed,
      purpose: "social_link",
    });
    expect(api.calls[0]?.body).toEqual({
      minipay: { message: "siwe message", signature: SIGNATURE },
      purpose: "social_link",
    });
  });
});

describe("the MiniPay proof nonce: POST /auth/reauth/minipay-nonce (#3670 s3a)", () => {
  it("posts this add's purpose with the session, and returns the nonce", async () => {
    const api = fakeFetch([{ body: { nonce: NONCE }, status: 201 }]);
    await expect(
      requestMiniPayProofNonce({
        ...BASE,
        fetchImpl: api.fetchImpl,
        purpose: "phone_add",
      }),
    ).resolves.toBe(NONCE);
    expect(api.calls).toEqual([
      {
        authorization: "Bearer backend-jwt",
        body: { purpose: "phone_add" },
        method: "POST",
        url: "https://api.test/auth/reauth/minipay-nonce",
      },
    ]);
  });

  it.each([
    [400, "PROOF_METHOD_NOT_AVAILABLE", "PROOF_METHOD_NOT_AVAILABLE"],
    [400, "SUPPORT_REQUIRED", "SUPPORT_REQUIRED"],
    [400, "PROOF_PURPOSE_INVALID", "PROOF_PURPOSE_INVALID"],
    [401, "", "SESSION_REAUTH_REQUIRED"],
    [428, "TERMS_REACCEPTANCE_REQUIRED", "TERMS_REACCEPTANCE_REQUIRED"],
    [429, "", "AUTH_SERVICE_UNAVAILABLE"],
    [503, "", "AUTH_SERVICE_UNAVAILABLE"],
  ])("a %i %s refusal > StepUpError %s", async (status, code, expected) => {
    const api = fakeFetch([
      {
        body: code ? { code, message: "words" } : { message: "words" },
        status,
      },
    ]);
    await expect(
      requestMiniPayProofNonce({
        ...BASE,
        fetchImpl: api.fetchImpl,
        purpose: "phone_add",
      }),
    ).rejects.toMatchObject({ code: expected, name: "StepUpError" });
  });

  it.each([
    [""],
    ["short"],
    [`${NONCE}\nURI: https://evil.example`],
    ["x".repeat(65)],
    [42],
  ])(
    "a nonce the SIWE check cannot take (%j) > AUTH_SERVICE_UNAVAILABLE, so nothing is signed",
    async (nonce) => {
      const api = fakeFetch([{ body: { nonce }, status: 201 }]);
      await expect(
        requestMiniPayProofNonce({
          ...BASE,
          fetchImpl: api.fetchImpl,
          purpose: "phone_add",
        }),
      ).rejects.toMatchObject({ code: "AUTH_SERVICE_UNAVAILABLE" });
    },
  );
});

describe("which ways this build runs, and where (#3670 s3a)", () => {
  it("keeps Telegram and MiniPay after the others, and (#3670 s3b) LINE last", async () => {
    const api = fakeFetch([
      {
        body: {
          step_up_methods: ["line", "minipay", "telegram", "password"],
        },
        status: 200,
      },
    ]);
    await expect(
      fetchStepUpMethods({ ...BASE, fetchImpl: api.fetchImpl }),
    ).resolves.toEqual(["password", "telegram", "minipay", "line"]);
  });

  it("Telegram: a web browser with the bot set; never inside Telegram's Mini App, an in-app browser or the phone apps", () => {
    expect(resolveStepUpMethodSupport("telegram", WEB)).toBe(true);
    expect(
      resolveStepUpMethodSupport("telegram", { ...WEB, telegramMiniApp: true }),
    ).toBe(false);
    expect(
      resolveStepUpMethodSupport("telegram", {
        ...WEB,
        restrictedInAppBrowser: true,
      }),
    ).toBe(false);
    expect(
      resolveStepUpMethodSupport("telegram", {
        ...WEB,
        telegramLoginConfigured: false,
      }),
    ).toBe(false);
    expect(
      resolveStepUpMethodSupport("telegram", { ...WEB, platform: "ios" }),
    ).toBe(false);
    expect(
      resolveStepUpMethodSupport("telegram", { ...WEB, platform: "android" }),
    ).toBe(false);
  });

  it("MiniPay: only inside MiniPay's own browser", () => {
    expect(
      resolveStepUpMethodSupport("minipay", { ...WEB, miniPayRuntime: true }),
    ).toBe(true);
    expect(resolveStepUpMethodSupport("minipay", WEB)).toBe(false);
    expect(
      resolveStepUpMethodSupport("minipay", {
        ...WEB,
        miniPayRuntime: true,
        platform: "android",
      }),
    ).toBe(false);
  });
});

describe("the MiniPay signature (#3670 s3a)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubMiniPay(
    request: (args: { method: string; params?: unknown[] }) => Promise<unknown>,
  ) {
    const provider = { isMiniPay: true, request: vi.fn(request) };
    vi.stubGlobal("window", {
      ethereum: provider,
      location: {
        host: "app.gogocash.co",
        href: "https://app.gogocash.co/profile/cf-phone",
        origin: "https://app.gogocash.co",
      },
    });
    return provider;
  }

  it("signs a SIWE message over the server's nonce with the wallet MiniPay names, in sign-in's shape", async () => {
    const address = `0x${"AbCd".repeat(10)}`;
    const provider = stubMiniPay(async ({ method }) =>
      method === "eth_requestAccounts" ? [address] : SIGNATURE,
    );
    const signed = await signMiniPayReauthMessage(NONCE);
    expect(signed.signature).toBe(SIGNATURE);
    const lines = signed.message.split("\n");
    expect(lines.slice(0, 4)).toEqual([
      "app.gogocash.co wants you to sign in with your Ethereum account:",
      address.toLowerCase(),
      "",
      "Confirm it's you on GoGoCash.",
    ]);
    expect(lines).toContain("URI: https://app.gogocash.co");
    expect(lines).toContain("Version: 1");
    expect(lines).toContain("Chain ID: 42220");
    expect(lines).toContain(`Nonce: ${NONCE}`);
    expect(lines.some((line) => line.startsWith("Issued At: "))).toBe(true);
    expect(provider.request).toHaveBeenLastCalledWith({
      method: "personal_sign",
      params: [signed.message, address.toLowerCase()],
    });
  });

  it("the member declines > the wallet's own refusal comes back, and nothing more is asked", async () => {
    const declined = Object.assign(new Error("User rejected the request."), {
      code: 4001,
    });
    const provider = stubMiniPay(async ({ method }) => {
      if (method === "eth_requestAccounts") return [`0x${"a".repeat(40)}`];
      throw declined;
    });
    await expect(signMiniPayReauthMessage(NONCE)).rejects.toBe(declined);
    expect(provider.request).toHaveBeenCalledTimes(2);
  });

  it("outside MiniPay > refused before any wallet call", async () => {
    vi.stubGlobal("window", {
      location: {
        host: "app.gogocash.co",
        origin: "https://app.gogocash.co",
      },
    });
    await expect(signMiniPayReauthMessage(NONCE)).rejects.toThrow(
      "Open GoGoCash inside MiniPay to connect your wallet.",
    );
  });
});

describe("the new step-up words (#3670 s3a, needs native review)", () => {
  it("pins the four English lines and their Thai and Vietnamese", () => {
    const lines: ReadonlyArray<readonly [string, string, string, string]> = [
      [
        PROFILE_INFO_GUIDE_COPY.stepUpTelegram,
        "Confirm with Telegram",
        "ยืนยันด้วย Telegram",
        "Xác minh bằng Telegram",
      ],
      [
        PROFILE_INFO_GUIDE_COPY.stepUpMiniPay,
        "Confirm with MiniPay",
        "ยืนยันด้วย MiniPay",
        "Xác minh bằng MiniPay",
      ],
      [
        STEP_UP_ELSEWHERE_COPY.telegram,
        "To confirm it's you with Telegram, open GoGoCash in your web browser.",
        "หากต้องการยืนยันตัวตนด้วย Telegram โปรดเปิด GoGoCash ในเว็บเบราว์เซอร์ของคุณ",
        "Để xác minh danh tính bằng Telegram, hãy mở GoGoCash trên trình duyệt web.",
      ],
      [
        STEP_UP_ELSEWHERE_COPY.minipay,
        "To confirm it's you with MiniPay, open GoGoCash in MiniPay.",
        "หากต้องการยืนยันตัวตนด้วย MiniPay โปรดเปิด GoGoCash ใน MiniPay",
        "Để xác minh danh tính bằng MiniPay, hãy mở GoGoCash trong MiniPay.",
      ],
    ];
    for (const [english, expected, thai, vietnamese] of lines) {
      expect(english).toBe(expected);
      expect(translateCopy(english, "th"), english).toBe(thai);
      expect(translateCopy(english, "vi"), english).toBe(vietnamese);
    }
  });
});

describe("the proof path never logs (#3670 s3a)", () => {
  const appSrc = resolve(dirname(fileURLToPath(import.meta.url)), "..");

  it("PIN: no console call and no error or analytics report in the files the Telegram and MiniPay ways run through", () => {
    for (const file of [
      "auth/addSignInProof.ts",
      "auth/minipaySiwe.ts",
      "auth/telegramLogin.ts",
      "screens/guide/profileInfo/addSignInStepUpFlow.ts",
      "screens/guide/profileInfo/AddSignInStepUpSheet.tsx",
      "screens/guide/profileInfo/useAddSignInStepUp.tsx",
    ]) {
      const source = readFileSync(resolve(appSrc, file), "utf8");
      expect(source, file).not.toMatch(/\bconsole\./);
      expect(source, file).not.toMatch(
        /captureHandledException|captureException|trackEvent|posthog/i,
      );
    }
  });
});

describe("LINE on the phone apps (#3670 s3b, needs native review)", () => {
  const ID_TOKEN = "line-header.line-payload.line-signature";
  const PHONE: StepUpMethodSupportContext = {
    ...WEB,
    nativeLineConfigured: true,
    platform: "android",
  };
  const appSrc = resolve(dirname(fileURLToPath(import.meta.url)), "..");

  it("a LINE confirmation > the purpose and the ID token as line_id_token, nothing else", async () => {
    const api = fakeFetch([PROOF_REPLY]);
    await expect(
      proveForSignInAdd({
        ...BASE,
        fetchImpl: api.fetchImpl,
        lineIdToken: ID_TOKEN,
        purpose: "phone_add",
      }),
    ).resolves.toEqual({ reauthProof: "proof-1" });
    expect(api.calls).toEqual([
      {
        authorization: "Bearer backend-jwt",
        body: { line_id_token: ID_TOKEN, purpose: "phone_add" },
        method: "POST",
        url: "https://api.test/auth/reauth/add-sign-in",
      },
    ]);
  });

  it("LINE runs only through the phone apps' LINE SDK: Android or iOS with it, never the web or a build without it", () => {
    expect(resolveStepUpMethodSupport("line", PHONE)).toBe(true);
    expect(
      resolveStepUpMethodSupport("line", { ...PHONE, platform: "ios" }),
    ).toBe(true);
    expect(
      resolveStepUpMethodSupport("line", {
        ...PHONE,
        nativeLineConfigured: false,
      }),
    ).toBe(false);
    expect(
      resolveStepUpMethodSupport("line", { ...PHONE, platform: "web" }),
    ).toBe(false);
    expect(
      resolveStepUpMethodSupport("line", { ...PHONE, platform: "windows" }),
    ).toBe(false);
  });

  it("pins Confirm with LINE and its Thai and Vietnamese", () => {
    expect(PROFILE_INFO_GUIDE_COPY.stepUpLine).toBe("Confirm with LINE");
    expect(translateCopy("Confirm with LINE", "th")).toBe("ยืนยันด้วย LINE");
    expect(translateCopy("Confirm with LINE", "vi")).toBe("Xác minh bằng LINE");
  });

  it("PIN: the native LINE files the proof runs through hold no console call and no error or analytics report", () => {
    for (const file of [
      "auth/nativeLineAuth.ts",
      "auth/nativeLineSdkClient.ts",
    ]) {
      const source = readFileSync(resolve(appSrc, file), "utf8");
      expect(source, file).not.toMatch(/\bconsole\./);
      expect(source, file).not.toMatch(
        /captureHandledException|captureException|trackEvent|posthog/i,
      );
    }
  });
});
