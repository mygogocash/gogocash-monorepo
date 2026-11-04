import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import {
  fetchStepUpMethods,
  proveForSignInAdd,
  readAddRouteStepUp,
  resolveStepUpMethodSupport,
  STEP_UP_BODY_COPY,
  STEP_UP_ERROR_COPY,
  STEP_UP_SUPPORT_COPY,
  type StepUpMethodSupportContext,
} from "@mobile/auth/addSignInProof";
import { EMAIL_CHANGE_ERROR_COPY } from "@mobile/auth/emailLink";
import { translateCopy } from "@mobile/i18n/messages";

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
  body: {
    expires_at: "2026-10-29T12:10:00.000Z",
    purpose: "social_link",
    reauth_proof: "proof-1",
  },
  status: 201,
};

describe("step 1: POST /auth/reauth/add-sign-in (#4417)", () => {
  it("a fresh sign-in > posts the purpose and the ID token with the session, returns the proof", async () => {
    const api = fakeFetch([PROOF_REPLY]);
    await expect(
      proveForSignInAdd({
        ...BASE,
        fetchImpl: api.fetchImpl,
        idToken: "fb-token",
        purpose: "social_link",
      }),
    ).resolves.toEqual({ reauthProof: "proof-1" });
    expect(api.calls).toEqual([
      {
        authorization: "Bearer backend-jwt",
        body: { idToken: "fb-token", purpose: "social_link" },
        method: "POST",
        url: "https://api.test/auth/reauth/add-sign-in",
      },
    ]);
  });

  it("an email code > the purpose and temp_token only", async () => {
    const api = fakeFetch([PROOF_REPLY]);
    await proveForSignInAdd({
      ...BASE,
      fetchImpl: api.fetchImpl,
      purpose: "email_password_link",
      tempToken: "tmp-1",
    });
    expect(api.calls[0]?.body).toEqual({
      purpose: "email_password_link",
      temp_token: "tmp-1",
    });
  });

  it.each([
    [400, "FRESH_SIGN_IN_REQUIRED", "FRESH_SIGN_IN_REQUIRED"],
    [400, "USE_EMAIL_CODE", "USE_EMAIL_CODE"],
    [400, "SIGN_IN_MISMATCH", "SIGN_IN_MISMATCH"],
    [400, "PROOF_METHOD_NOT_AVAILABLE", "PROOF_METHOD_NOT_AVAILABLE"],
    [400, "PROOF_METHOD_REQUIRED", "PROOF_METHOD_REQUIRED"],
    [400, "PROOF_PURPOSE_INVALID", "PROOF_PURPOSE_INVALID"],
    [400, "SUPPORT_REQUIRED", "SUPPORT_REQUIRED"],
    [400, "FRESH_EMAIL_CODE_REQUIRED", "FRESH_EMAIL_CODE_REQUIRED"],
    [400, "NO_CURRENT_EMAIL", "NO_CURRENT_EMAIL"],
    [400, "CURRENT_EMAIL_MISMATCH", "CURRENT_EMAIL_MISMATCH"],
    [428, "TERMS_REACCEPTANCE_REQUIRED", "TERMS_REACCEPTANCE_REQUIRED"],
    [401, "", "SESSION_REAUTH_REQUIRED"],
    [429, "RATE_LIMITED", "AUTH_SERVICE_UNAVAILABLE"],
    [503, "", "AUTH_SERVICE_UNAVAILABLE"],
    [400, "", "STEP_UP_FAILED"],
  ])("a %i %s refusal > StepUpError %s", async (status, code, expected) => {
    const api = fakeFetch([
      {
        body: code ? { code, message: "words" } : { message: "words" },
        status,
      },
    ]);
    await expect(
      proveForSignInAdd({
        ...BASE,
        fetchImpl: api.fetchImpl,
        idToken: "t",
        purpose: "social_link",
      }),
    ).rejects.toMatchObject({ code: expected, name: "StepUpError" });
  });

  it("a network failure, or a 201 with no proof > AUTH_SERVICE_UNAVAILABLE", async () => {
    const down = fakeFetch([]);
    await expect(
      proveForSignInAdd({
        ...BASE,
        fetchImpl: down.fetchImpl,
        idToken: "t",
        purpose: "social_link",
      }),
    ).rejects.toMatchObject({ code: "AUTH_SERVICE_UNAVAILABLE" });
    const empty = fakeFetch([
      { body: { purpose: "social_link" }, status: 201 },
    ]);
    await expect(
      proveForSignInAdd({
        ...BASE,
        fetchImpl: empty.fetchImpl,
        idToken: "t",
        purpose: "social_link",
      }),
    ).rejects.toMatchObject({ code: "AUTH_SERVICE_UNAVAILABLE" });
  });

  it("no stored session token > SESSION_REAUTH_REQUIRED before any request", async () => {
    const api = fakeFetch([PROOF_REPLY]);
    await expect(
      proveForSignInAdd({
        apiUrl: "https://api.test",
        backendAccessToken: " ",
        fetchImpl: api.fetchImpl,
        idToken: "t",
        purpose: "social_link",
      }),
    ).rejects.toMatchObject({ code: "SESSION_REAUTH_REQUIRED" });
    expect(api.calls).toEqual([]);
  });
});

describe("step 1: which ways count (GET /auth/social-links, #4417)", () => {
  it("keeps the ways this build runs, in display order, and drops the rest", async () => {
    const api = fakeFetch([
      {
        body: {
          step_up_methods: [
            "phone_code",
            "telegram",
            "line",
            "email_code",
            "minipay",
            "facebook",
            "password",
            "email_code",
            7,
          ],
        },
        status: 200,
      },
    ]);
    // #3670 s3a: Telegram and MiniPay now run here; s3b: LINE too (the phone apps).
    await expect(
      fetchStepUpMethods({ ...BASE, fetchImpl: api.fetchImpl }),
    ).resolves.toEqual([
      "password",
      "email_code",
      "facebook",
      "phone_code",
      "telegram",
      "minipay",
      "line",
    ]);
    expect(api.calls[0]).toMatchObject({
      authorization: "Bearer backend-jwt",
      method: "GET",
      url: "https://api.test/auth/social-links",
    });
  });

  it("a server with no step_up_methods > no ways", async () => {
    const api = fakeFetch([{ body: { links: {} }, status: 200 }]);
    await expect(
      fetchStepUpMethods({ ...BASE, fetchImpl: api.fetchImpl }),
    ).resolves.toEqual([]);
  });
});

describe("the add routes' step-up answers (#4417, #3670)", () => {
  it.each([
    [400, { code: "ADD_SIGN_IN_PROOF_REQUIRED" }, "STEP_UP_REQUIRED"],
    [400, { code: "ADD_PHONE_PROOF_REQUIRED" }, "STEP_UP_REQUIRED"],
    [400, { code: "SUPPORT_REQUIRED" }, "SUPPORT_REQUIRED"],
    [409, { code: "SUPPORT_REQUIRED" }, null],
    [400, { code: "SOCIAL_LINK_IDENTITY_TAKEN" }, null],
    [400, null, null],
  ])("%i %j > %s", (status, payload, expected) => {
    expect(readAddRouteStepUp(status, payload)).toBe(expected);
  });
});

describe("which ways run on this device (#4417)", () => {
  const web: StepUpMethodSupportContext = {
    hasEmail: true,
    hasPhone: true,
    miniPayRuntime: false,
    nativeFacebookConfigured: false,
    nativeLineConfigured: false,
    platform: "web",
    purpose: "social_link",
    restrictedInAppBrowser: false,
    telegramLoginConfigured: true,
    telegramMiniApp: false,
  };

  it("the password and the email code need the account's email on this device", () => {
    expect(resolveStepUpMethodSupport("password", web)).toBe(true);
    expect(resolveStepUpMethodSupport("email_code", web)).toBe(true);
    expect(
      resolveStepUpMethodSupport("password", { ...web, hasEmail: false }),
    ).toBe(false);
    expect(
      resolveStepUpMethodSupport("email_code", { ...web, hasEmail: false }),
    ).toBe(false);
  });

  it("Facebook: the web outside an in-app browser; iOS and Android with the Facebook SDK", () => {
    expect(resolveStepUpMethodSupport("facebook", web)).toBe(true);
    expect(
      resolveStepUpMethodSupport("facebook", {
        ...web,
        restrictedInAppBrowser: true,
      }),
    ).toBe(false);
    expect(
      resolveStepUpMethodSupport("facebook", { ...web, platform: "ios" }),
    ).toBe(false);
    expect(
      resolveStepUpMethodSupport("facebook", {
        ...web,
        nativeFacebookConfigured: true,
        platform: "android",
      }),
    ).toBe(true);
    expect(
      resolveStepUpMethodSupport("facebook", {
        ...web,
        nativeFacebookConfigured: true,
        platform: "windows",
      }),
    ).toBe(false);
  });

  it("the phone code: never for a first phone; web, iOS and Android with a number", () => {
    expect(resolveStepUpMethodSupport("phone_code", web)).toBe(true);
    expect(
      resolveStepUpMethodSupport("phone_code", { ...web, platform: "ios" }),
    ).toBe(true);
    expect(
      resolveStepUpMethodSupport("phone_code", {
        ...web,
        purpose: "phone_add",
      }),
    ).toBe(false);
    expect(
      resolveStepUpMethodSupport("phone_code", { ...web, hasPhone: false }),
    ).toBe(false);
    expect(
      resolveStepUpMethodSupport("phone_code", { ...web, platform: "windows" }),
    ).toBe(false);
  });
});

describe("step-up words (#4417, needs native review)", () => {
  it("every step-up line reads in Thai and Vietnamese", () => {
    const lines = [
      ...Object.values(STEP_UP_ERROR_COPY),
      ...Object.values(STEP_UP_BODY_COPY),
      ...Object.values(STEP_UP_SUPPORT_COPY),
      EMAIL_CHANGE_ERROR_COPY.SUPPORT_REQUIRED,
      EMAIL_CHANGE_ERROR_COPY.PROOF_METHOD_NOT_AVAILABLE,
      EMAIL_CHANGE_ERROR_COPY.ADD_SIGN_IN_PROOF_REQUIRED,
    ];
    for (const english of lines) {
      expect(translateCopy(english, "th"), english).not.toBe(english);
      expect(translateCopy(english, "vi"), english).not.toBe(english);
    }
  });

  it("pins the new Thai and Vietnamese lines", () => {
    const lines: ReadonlyArray<readonly [string, string, string]> = [
      ["Confirm it's you", "ยืนยันตัวตน", "Xác minh danh tính"],
      [
        "To keep your account safe, confirm it's you before you add a new way to sign in.",
        "เพื่อความปลอดภัยของบัญชี โปรดยืนยันตัวตนก่อนเพิ่มวิธีเข้าสู่ระบบใหม่",
        "Để giữ an toàn cho tài khoản, hãy xác minh danh tính trước khi thêm cách đăng nhập mới.",
      ],
      [
        "To keep your account safe, confirm it's you before you add a phone number.",
        "เพื่อความปลอดภัยของบัญชี โปรดยืนยันตัวตนก่อนเพิ่มหมายเลขโทรศัพท์",
        "Để giữ an toàn cho tài khoản, hãy xác minh danh tính trước khi thêm số điện thoại.",
      ],
      ["Use your password", "ใช้รหัสผ่านของคุณ", "Dùng mật khẩu của bạn"],
      [
        "Confirm with Facebook",
        "ยืนยันด้วย Facebook",
        "Xác minh bằng Facebook",
      ],
      [
        "Your last confirmation has expired. Confirm it's you again.",
        "การยืนยันครั้งก่อนหมดอายุแล้ว โปรดยืนยันตัวตนอีกครั้ง",
        "Lần xác minh trước đã hết hạn. Hãy xác minh danh tính lại.",
      ],
      [
        "That sign-in has expired. Please confirm it's you again.",
        "การเข้าสู่ระบบนั้นหมดอายุแล้ว โปรดยืนยันตัวตนอีกครั้ง",
        "Lần đăng nhập đó đã hết hạn. Vui lòng xác minh danh tính lại.",
      ],
      [
        "That sign-in belongs to a different account. Use the one you sign in to GoGoCash with.",
        "การเข้าสู่ระบบนั้นเป็นของบัญชีอื่น โปรดใช้บัญชีที่คุณใช้เข้าสู่ระบบ GoGoCash",
        "Lần đăng nhập đó thuộc về một tài khoản khác. Hãy dùng tài khoản bạn dùng để đăng nhập GoGoCash.",
      ],
      [
        "This way can't confirm it's you right now. Choose another way.",
        "วิธีนี้ยังยืนยันตัวตนของคุณไม่ได้ในขณะนี้ โปรดเลือกวิธีอื่น",
        "Cách này hiện không thể xác minh danh tính của bạn. Hãy chọn cách khác.",
      ],
      [
        "For your safety, our support team will confirm it's you before you add a new way to sign in.",
        "เพื่อความปลอดภัย ทีมช่วยเหลือของเราจะยืนยันตัวตนของคุณก่อนที่คุณจะเพิ่มวิธีเข้าสู่ระบบใหม่",
        "Để bảo đảm an toàn, đội hỗ trợ của chúng tôi sẽ xác minh danh tính của bạn trước khi bạn thêm cách đăng nhập mới.",
      ],
      [
        "For your safety, our support team will confirm it's you before you add a phone number.",
        "เพื่อความปลอดภัย ทีมช่วยเหลือของเราจะยืนยันตัวตนของคุณก่อนที่คุณจะเพิ่มหมายเลขโทรศัพท์",
        "Để bảo đảm an toàn, đội hỗ trợ của chúng tôi sẽ xác minh danh tính của bạn trước khi bạn thêm số điện thoại.",
      ],
      [
        "For your safety, our support team will confirm it's you before you change your email.",
        "เพื่อความปลอดภัย ทีมช่วยเหลือของเราจะยืนยันตัวตนของคุณก่อนที่คุณจะเปลี่ยนอีเมล",
        "Để bảo đảm an toàn, đội hỗ trợ của chúng tôi sẽ xác minh danh tính của bạn trước khi bạn đổi email.",
      ],
      [
        "For your security, confirm it's you first, then try again.",
        "เพื่อความปลอดภัย โปรดยืนยันตัวตนก่อน แล้วลองอีกครั้ง",
        "Để bảo mật, hãy xác minh danh tính trước, rồi thử lại.",
      ],
    ];
    for (const [english, thai, vietnamese] of lines) {
      expect(translateCopy(english, "th"), english).toBe(thai);
      expect(translateCopy(english, "vi"), english).toBe(vietnamese);
    }
  });

  it("pins the Telegram link's again line, and its button reuses a translated line (#4417 s3d)", () => {
    const lines: ReadonlyArray<readonly [string, string, string]> = [
      [
        "You're confirmed. Sign in to Telegram once more to finish linking.",
        "ยืนยันตัวตนแล้ว โปรดเข้าสู่ระบบ Telegram อีกครั้งเพื่อเชื่อมบัญชีให้เสร็จ",
        "Đã xác minh danh tính. Hãy đăng nhập Telegram thêm một lần nữa để hoàn tất liên kết.",
      ],
      ["Link with Telegram", "เชื่อมกับ Telegram", "Liên kết với Telegram"],
    ];
    for (const [english, thai, vietnamese] of lines) {
      expect(translateCopy(english, "th"), english).toBe(thai);
      expect(translateCopy(english, "vi"), english).toBe(vietnamese);
    }
  });
});

describe("step 1: never logs, and every page wires it (#4417)", () => {
  const appSrc = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const read = (file: string) => readFileSync(resolve(appSrc, file), "utf8");

  it("PIN: the step-1 files hold no console call and no error or analytics report", () => {
    for (const file of [
      "auth/addSignInProof.ts",
      "screens/guide/profileInfo/addSignInStepUpFlow.ts",
      "screens/guide/profileInfo/AddSignInStepUpSheet.tsx",
      "screens/guide/profileInfo/useAddSignInStepUp.tsx",
      // #4417 s3d: the Telegram link carries the proof and Telegram's confirmation.
      "account/useSocialLinks.ts",
      "auth/socialLinkClient.ts",
      // #4417 s3d-2: the LINE return page carries the proof and the LIFF token.
      "screens/CustomerLineAuthCallbackScreen.tsx",
    ]) {
      const source = read(file);
      expect(source, file).not.toMatch(/\bconsole\./);
      expect(source, file).not.toMatch(
        /captureHandledException|captureException|trackEvent|posthog/i,
      );
    }
  });

  it("both social-link pages pass the requester and (s3d) the Telegram step, the link-email page passes the requester, and all render the sheet", () => {
    const requester =
      /useSocialLinks\(\{\s*requestProof:\s*stepUp\.requestProof,\s*requestTelegramAgain:\s*stepUp\.requestTelegramAgain\s*\}\)/;
    const guide = read("screens/guide/profileInfo/ProfileInfoGuideRoute.tsx");
    expect(guide).toMatch(requester);
    expect(guide).toMatch(/\{signIn\.sheet\}/);
    const panel = read("components/ProfileInfoPanel.tsx");
    expect(panel).toMatch(requester);
    expect(panel).toMatch(/\{stepUp\.sheet\}/);
    const linkEmail = read("screens/CustomerProfileLinkEmailScreen.tsx");
    expect(linkEmail).toMatch(/stepUp\.requestProof\(/);
    expect(linkEmail).toMatch(/\{stepUp\.sheet\}/);
  });
});
