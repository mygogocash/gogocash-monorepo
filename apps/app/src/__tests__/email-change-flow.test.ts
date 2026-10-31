import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import { EMAIL_CHANGE_ERROR_COPY } from "@mobile/auth/emailLink";
import type { MobileSession } from "@mobile/auth/session";
import { translateCopy } from "@mobile/i18n/messages";
import { subscribeLegalAcceptanceRecheck } from "@mobile/legal/legalAcceptanceRecheck";
import { createEmailChangeFlow } from "@mobile/screens/guide/profileInfo/emailChangeFlow";

/*
 * #3664 change email: the flow behind the three steps on Personal Information.
 * The server answers through a fake fetch that records every request; Firebase
 * and the device session are fakes.
 */

type Reply = { status: number; body: unknown };
type Call = {
  authorization: string | null;
  body: Record<string, unknown>;
  path: string;
};

const SESSION: MobileSession = { _id: "member-1", access_token: "backend-jwt" };
/** Another member's stored session: the account switch the pins below make mid-flow. */
const OTHER: MobileSession = { _id: "member-2", access_token: "other-jwt" };
/** The English line a member sees when the device's email was out of date (#3664). */
const REFRESHED =
  "Your account's email was changed since you signed in on this device. This page now shows the current one. Check it, then try again.";
/** GET /user/profile for the account: its email is the one the server holds. */
const PROFILE: Reply = {
  status: 200,
  body: {
    _id: "member-1",
    email: "admin.set@example.com",
    email_verified: true,
    provider: "password",
  },
};

function fakeApi(
  routes: Record<string, Reply[]>,
  onRequest?: (path: string) => void,
) {
  const calls: Call[] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({
      authorization: headers.Authorization ?? null,
      body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
      path,
    });
    onRequest?.(path);
    const reply = routes[path]?.shift();
    if (!reply) throw new Error(`unexpected request to ${path}`);
    return {
      json: async () => reply.body,
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
    } as unknown as Response;
  });
  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch };
}

function fakeStore(session: MobileSession | null) {
  const state: { session: MobileSession | null } = { session };
  const store = {
    getSession: vi.fn(async () => state.session),
    updateSessionIfAccessTokenMatches: vi.fn(
      async (accessToken: string, updates: MobileSession) => {
        if (state.session?.access_token !== accessToken) return false;
        state.session = { ...state.session, ...updates };
        return true;
      },
    ),
  };
  return { state, store };
}

function makeFlow(options: {
  routes: Record<string, Reply[]>;
  session?: MobileSession | null;
  /** Runs inside each request, before its reply: the device session can change here. */
  onRequest?: (path: string, state: { session: MobileSession | null }) => void;
  signInWithEmail?: (
    email: string,
    password: string,
  ) => Promise<{ idToken: string }>;
  registerWithEmail?: (
    email: string,
    password: string,
  ) => Promise<{ idToken: string }>;
}) {
  const { state, store } = fakeStore(
    options.session === undefined ? SESSION : options.session,
  );
  const api = fakeApi(options.routes, (path) =>
    options.onRequest?.(path, state),
  );
  const signInWithEmail = vi.fn(async (email: string, password: string) =>
    options.signInWithEmail
      ? options.signInWithEmail(email, password)
      : { idToken: "fresh-password-token" },
  );
  const registerWithEmail = vi.fn(async (email: string, password: string) =>
    options.registerWithEmail
      ? options.registerWithEmail(email, password)
      : { idToken: "new-address-token" },
  );
  const flow = createEmailChangeFlow({
    accountDataSource: "backend",
    apiUrl: "https://api.example",
    currentEmail: "Somchai@Example.com",
    fetchImpl: api.fetchImpl,
    getStore: async () => store,
    owner: { accessToken: "backend-jwt", accountId: "member-1" },
    registerWithEmail,
    signInWithEmail,
  });
  return { api, flow, registerWithEmail, signInWithEmail, state, store };
}

const passwordRoutes = (): Record<string, Reply[]> => ({
  "/auth/reauth/password": [{ status: 201, body: { reauth_proof: "proof-1" } }],
  "/auth/email/request-otp": [{ status: 201, body: {} }],
  "/auth/email/verify-otp": [{ status: 200, body: { temp_token: "new-temp" } }],
  "/auth/email/change": [
    { status: 201, body: { user: { email: "new@example.com" } } },
  ],
});

const codeRoutes = (change: Reply[]): Record<string, Reply[]> => ({
  "/auth/email/request-otp": [
    { status: 201, body: {} },
    { status: 201, body: {} },
  ],
  "/auth/email/verify-otp": [
    { status: 200, body: { temp_token: "current-temp" } },
    { status: 200, body: { temp_token: "new-temp" } },
  ],
  "/auth/reauth/email": [{ status: 201, body: { reauth_proof: "proof-2" } }],
  "/auth/email/change": change,
});

describe("change email flow: step 1 with the password (#3664)", () => {
  it("signs in with the current email now, proves it with the session, and step 3 sends the same password for the new address", async () => {
    const { api, flow, registerWithEmail, signInWithEmail, state } = makeFlow({
      routes: passwordRoutes(),
    });

    await expect(flow.confirmWithPassword("secret12")).resolves.toEqual({
      ok: true,
    });
    expect(signInWithEmail).toHaveBeenCalledWith(
      "somchai@example.com",
      "secret12",
    );
    expect(flow.hasPassword()).toBe(true);
    await expect(flow.sendNewCode(" New@Example.com ")).resolves.toEqual({
      ok: true,
    });
    await expect(flow.finish("654321", "")).resolves.toEqual({ ok: true });

    expect(registerWithEmail).toHaveBeenCalledWith(
      "new@example.com",
      "secret12",
    );
    expect(api.calls.map((call) => call.path)).toEqual([
      "/auth/reauth/password",
      "/auth/email/request-otp",
      "/auth/email/verify-otp",
      "/auth/email/change",
    ]);
    expect(api.calls[0]).toMatchObject({
      authorization: "Bearer backend-jwt",
      body: { idToken: "fresh-password-token" },
    });
    expect(api.calls[3]).toMatchObject({
      authorization: "Bearer backend-jwt",
      body: {
        idToken: "new-address-token",
        reauth_proof: "proof-1",
        temp_token: "new-temp",
      },
    });
    expect(state.session).toMatchObject({
      email: "new@example.com",
      has_email_password: true,
    });
    expect(flow.hasPassword()).toBe(false);
  });

  it("a wrong password > Incorrect password, and nothing reaches the server", async () => {
    const { api, flow } = makeFlow({
      routes: {},
      signInWithEmail: async () => {
        throw Object.assign(new Error("bad"), {
          code: "auth/invalid-credential",
        });
      },
    });

    await expect(flow.confirmWithPassword("nope")).resolves.toEqual({
      backTo: null,
      message: "Incorrect password",
      ok: false,
      wrongPassword: true,
    });
    expect(api.calls).toEqual([]);
  });
});

describe("change email flow: step 1 with a code to the current email (#3664)", () => {
  it("verifies the current email's code and proves it; an account with no password login sends none", async () => {
    const { api, flow, registerWithEmail, state } = makeFlow({
      routes: codeRoutes([
        { status: 201, body: { user: { email: "new@example.com" } } },
      ]),
    });

    await expect(flow.sendCurrentCode()).resolves.toEqual({ ok: true });
    await expect(flow.confirmWithCode("123456")).resolves.toEqual({ ok: true });
    expect(flow.hasPassword()).toBe(false);
    await flow.sendNewCode("new@example.com");
    await expect(flow.finish("654321", "")).resolves.toEqual({ ok: true });

    expect(api.calls[0]).toMatchObject({
      authorization: null,
      body: { email: "somchai@example.com" },
      path: "/auth/email/request-otp",
    });
    expect(api.calls[1]).toMatchObject({
      body: { email: "somchai@example.com", otp: "123456" },
      path: "/auth/email/verify-otp",
    });
    expect(api.calls[2]).toMatchObject({
      authorization: "Bearer backend-jwt",
      body: { temp_token: "current-temp" },
      path: "/auth/reauth/email",
    });
    expect(api.calls[5]).toMatchObject({
      body: { reauth_proof: "proof-2", temp_token: "new-temp" },
      path: "/auth/email/change",
    });
    expect(api.calls[5].body).not.toHaveProperty("idToken");
    expect(registerWithEmail).not.toHaveBeenCalled();
    expect(state.session).toMatchObject({ email: "new@example.com" });
    expect(state.session).not.toHaveProperty("has_email_password");
  });

  it("a stale Terms version > the Terms gate is asked to check again, and the member is told why", async () => {
    const recheck = vi.fn();
    const unsubscribe = subscribeLegalAcceptanceRecheck(recheck);
    try {
      const { flow } = makeFlow({
        routes: {
          "/auth/email/verify-otp": [
            { status: 200, body: { temp_token: "current-temp" } },
          ],
          "/auth/reauth/email": [
            {
              status: 428,
              body: { code: "TERMS_REACCEPTANCE_REQUIRED", statusCode: 428 },
            },
          ],
        },
      });

      await expect(flow.confirmWithCode("123456")).resolves.toMatchObject({
        backTo: null,
        message:
          "Review and accept the updated Terms of Service first, then try again.",
        ok: false,
      });
      expect(recheck).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });

  it("a network failure > reads as try again, never as a wrong code", async () => {
    const { flow } = makeFlow({ routes: {} });

    await expect(flow.confirmWithCode("123456")).resolves.toEqual({
      backTo: null,
      message: "We couldn't change your email right now. Please try again.",
      ok: false,
    });
  });

  it("a proof refused after a good code > the retry uses the same temp token, and no new code is needed", async () => {
    const { api, flow } = makeFlow({
      routes: {
        "/auth/email/verify-otp": [
          { status: 200, body: { temp_token: "current-temp" } },
          {
            status: 400,
            body: {
              message: "OTP not found or expired. Please request a new one.",
            },
          },
        ],
        "/auth/reauth/email": [
          {
            status: 503,
            body: { message: "Service Unavailable", statusCode: 503 },
          },
          { status: 201, body: { reauth_proof: "proof-2" } },
        ],
      },
    });

    await expect(flow.confirmWithCode("123456")).resolves.toEqual({
      backTo: null,
      message: "We couldn't change your email right now. Please try again.",
      ok: false,
    });
    await expect(flow.confirmWithCode("123456")).resolves.toEqual({ ok: true });
    expect(
      api.calls
        .filter((call) => call.path === "/auth/reauth/email")
        .map((call) => call.body),
    ).toEqual([{ temp_token: "current-temp" }, { temp_token: "current-temp" }]);
  });

  it("a new code sent after a refused proof > the next proof comes from that code", async () => {
    const { api, flow } = makeFlow({
      routes: {
        "/auth/email/request-otp": [
          { status: 201, body: {} },
          { status: 201, body: {} },
        ],
        "/auth/email/verify-otp": [
          { status: 200, body: { temp_token: "first-temp" } },
          { status: 200, body: { temp_token: "second-temp" } },
        ],
        "/auth/reauth/email": [
          {
            status: 503,
            body: { message: "Service Unavailable", statusCode: 503 },
          },
          { status: 201, body: { reauth_proof: "proof-3" } },
        ],
      },
    });

    await flow.sendCurrentCode();
    await expect(flow.confirmWithCode("111111")).resolves.toMatchObject({
      ok: false,
    });
    await expect(flow.sendCurrentCode()).resolves.toEqual({ ok: true });
    await expect(flow.confirmWithCode("222222")).resolves.toEqual({ ok: true });
    expect(
      api.calls
        .filter((call) => call.path === "/auth/email/verify-otp")
        .map((call) => call.body.otp),
    ).toEqual(["111111", "222222"]);
    expect(
      api.calls
        .filter((call) => call.path === "/auth/reauth/email")
        .map((call) => call.body.temp_token),
    ).toEqual(["first-temp", "second-temp"]);
  });

  it("a kept token the server calls stale (FRESH_EMAIL_CODE_REQUIRED) > it is dropped, so the next try checks the code again", async () => {
    const { api, flow } = makeFlow({
      routes: {
        "/auth/email/verify-otp": [
          { status: 200, body: { temp_token: "current-temp" } },
          {
            status: 400,
            body: {
              message: "OTP not found or expired. Please request a new one.",
            },
          },
        ],
        "/auth/reauth/email": [
          { status: 400, body: { code: "FRESH_EMAIL_CODE_REQUIRED" } },
        ],
      },
    });

    await expect(flow.confirmWithCode("123456")).resolves.toEqual({
      backTo: null,
      message: "That code has expired. Send a new code to your current email.",
      ok: false,
    });
    await expect(flow.confirmWithCode("123456")).resolves.toEqual({
      backTo: null,
      message: "That code has expired. Send a new one.",
      ok: false,
    });
    expect(
      api.calls.filter((call) => call.path === "/auth/email/verify-otp"),
    ).toHaveLength(2);
    expect(
      api.calls.filter((call) => call.path === "/auth/reauth/email"),
    ).toHaveLength(1);
  });
});

describe("change email flow: steps 2 and 3 (#3664)", () => {
  it("the new address is checked on the device > the current one and a malformed one never send a code", async () => {
    const { api, flow } = makeFlow({ routes: {} });

    await expect(
      flow.sendNewCode("SOMCHAI@example.com"),
    ).resolves.toMatchObject({
      backTo: "newEmail",
      message: "This is already your email. Enter a different one.",
      ok: false,
    });
    await expect(flow.sendNewCode("not-an-email")).resolves.toMatchObject({
      backTo: null,
      message: "Please enter a valid email address.",
      ok: false,
    });
    expect(api.calls).toEqual([]);
  });

  it("a code to the new address sent moments ago > the wait is passed on and step 3 uses that address", async () => {
    const { api, flow } = makeFlow({
      routes: {
        "/auth/reauth/password": [
          { status: 201, body: { reauth_proof: "proof-1" } },
        ],
        "/auth/email/request-otp": [
          {
            status: 400,
            body: {
              message: "Please wait 42 seconds before requesting another code.",
            },
          },
        ],
        "/auth/email/verify-otp": [
          { status: 200, body: { temp_token: "new-temp" } },
        ],
        "/auth/email/change": [
          { status: 201, body: { user: { email: "new@example.com" } } },
        ],
      },
    });

    await flow.confirmWithPassword("secret12");
    await expect(flow.sendNewCode("new@example.com")).resolves.toMatchObject({
      ok: false,
      retryAfterSeconds: 42,
    });
    await expect(flow.finish("654321", "")).resolves.toEqual({ ok: true });
    expect(
      api.calls.find((call) => call.path === "/auth/email/verify-otp")?.body,
    ).toEqual({
      email: "new@example.com",
      otp: "654321",
    });
  });

  it("the server needs a password login for the new address > it asks, keeps the code token and the proof, and sends the typed password", async () => {
    const { api, flow, registerWithEmail } = makeFlow({
      routes: codeRoutes([
        { status: 400, body: { code: "NEW_EMAIL_PASSWORD_REQUIRED" } },
        { status: 201, body: { user: { email: "new@example.com" } } },
      ]),
    });
    await flow.sendCurrentCode();
    await flow.confirmWithCode("123456");
    await flow.sendNewCode("new@example.com");

    await expect(flow.finish("654321", "")).resolves.toEqual({
      backTo: null,
      message:
        "Enter your password again so you can sign in with your new email.",
      needsPassword: true,
      ok: false,
    });
    await expect(flow.finish("654321", "secret12")).resolves.toEqual({
      ok: true,
    });

    expect(
      api.calls.filter((call) => call.path === "/auth/email/verify-otp"),
    ).toHaveLength(2);
    expect(registerWithEmail).toHaveBeenCalledWith(
      "new@example.com",
      "secret12",
    );
    expect(api.calls.at(-1)).toMatchObject({
      body: {
        idToken: "new-address-token",
        reauth_proof: "proof-2",
        temp_token: "new-temp",
      },
    });
  });

  it("the new address already has a Firebase password login > it signs in to it with the same password", async () => {
    const { api, flow, signInWithEmail } = makeFlow({
      registerWithEmail: async () => {
        throw Object.assign(new Error("in use"), {
          code: "auth/email-already-in-use",
        });
      },
      routes: passwordRoutes(),
      signInWithEmail: async (email) => ({
        idToken:
          email === "new@example.com"
            ? "existing-login-token"
            : "fresh-password-token",
      }),
    });

    await flow.confirmWithPassword("secret12");
    await flow.sendNewCode("new@example.com");
    await expect(flow.finish("654321", "")).resolves.toEqual({ ok: true });
    expect(signInWithEmail).toHaveBeenLastCalledWith(
      "new@example.com",
      "secret12",
    );
    expect(api.calls.at(-1)?.body).toMatchObject({
      idToken: "existing-login-token",
    });
  });

  it("that login has another password > step 3 asks for it and forgets the step-1 password", async () => {
    const { api, flow } = makeFlow({
      registerWithEmail: async () => {
        throw Object.assign(new Error("in use"), {
          code: "auth/email-already-in-use",
        });
      },
      routes: passwordRoutes(),
      signInWithEmail: async (email) => {
        if (email === "new@example.com")
          throw Object.assign(new Error("bad"), {
            code: "auth/invalid-credential",
          });
        return { idToken: "fresh-password-token" };
      },
    });

    await flow.confirmWithPassword("secret12");
    await flow.sendNewCode("new@example.com");
    await expect(flow.finish("654321", "")).resolves.toEqual({
      backTo: null,
      message:
        "This email is already set up with a different password. Enter that password, or use a different email.",
      needsPassword: true,
      ok: false,
      wrongPassword: true,
    });
    expect(flow.hasPassword()).toBe(false);
    expect(api.calls.some((call) => call.path === "/auth/email/change")).toBe(
      false,
    );
  });

  it("an address another account holds > back to step 2, with the proof kept for the next address", async () => {
    const { api, flow } = makeFlow({
      routes: {
        "/auth/reauth/password": [
          { status: 201, body: { reauth_proof: "proof-5" } },
        ],
        "/auth/email/request-otp": [
          { status: 201, body: {} },
          { status: 201, body: {} },
        ],
        "/auth/email/verify-otp": [
          { status: 200, body: { temp_token: "taken-temp" } },
          { status: 200, body: { temp_token: "free-temp" } },
        ],
        "/auth/email/change": [
          { status: 409, body: { code: "EMAIL_ALREADY_LINKED" } },
          { status: 201, body: { user: { email: "free@example.com" } } },
        ],
      },
    });

    await flow.confirmWithPassword("secret12");
    await flow.sendNewCode("taken@example.com");
    await expect(flow.finish("111111", "")).resolves.toMatchObject({
      backTo: "newEmail",
      message:
        "This email is already linked to another account. Use a different email.",
      ok: false,
    });
    await flow.sendNewCode("free@example.com");
    await expect(flow.finish("222222", "")).resolves.toEqual({ ok: true });

    const changes = api.calls.filter(
      (call) => call.path === "/auth/email/change",
    );
    expect(changes.map((call) => call.body.reauth_proof)).toEqual([
      "proof-5",
      "proof-5",
    ]);
    expect(changes[1].body.temp_token).toBe("free-temp");
  });

  it("a refused proof is dropped > back to step 1, and nothing more is sent until the member confirms again", async () => {
    const { api, flow } = makeFlow({
      routes: {
        "/auth/reauth/password": [
          { status: 201, body: { reauth_proof: "proof-4" } },
        ],
        "/auth/email/request-otp": [{ status: 201, body: {} }],
        "/auth/email/verify-otp": [
          { status: 200, body: { temp_token: "new-temp" } },
        ],
        "/auth/email/change": [
          { status: 400, body: { code: "CURRENT_EMAIL_PROOF_REQUIRED" } },
        ],
      },
    });

    await flow.confirmWithPassword("secret12");
    await flow.sendNewCode("new@example.com");
    await expect(flow.finish("654321", "")).resolves.toMatchObject({
      backTo: "confirm",
      message:
        "For your security, confirm it's you again with your password or a code to your current email.",
      ok: false,
    });
    const sent = api.calls.length;
    await expect(flow.finish("654321", "")).resolves.toMatchObject({
      backTo: "confirm",
      ok: false,
    });
    expect(api.calls).toHaveLength(sent);
    expect(flow.hasPassword()).toBe(false);
  });

  it("a change that landed > ok even when the device session cannot take the new address", async () => {
    const { flow, store } = makeFlow({ routes: passwordRoutes() });
    store.updateSessionIfAccessTokenMatches.mockResolvedValueOnce(false);

    await flow.confirmWithPassword("secret12");
    await flow.sendNewCode("new@example.com");
    await expect(flow.finish("654321", "")).resolves.toEqual({ ok: true });
  });
});

describe("change email flow: the account it started for (#3664)", () => {
  it("a stored session for another account > nothing reaches Firebase or the server", async () => {
    const { api, flow, signInWithEmail } = makeFlow({
      routes: {},
      session: { _id: "member-2", access_token: "other-jwt" },
    });

    await expect(flow.confirmWithPassword("secret12")).resolves.toMatchObject({
      message:
        "Your sign-in session expired. Sign in again, then change your email.",
      ok: false,
    });
    await expect(flow.sendCurrentCode()).resolves.toMatchObject({ ok: false });
    await expect(flow.confirmWithCode("123456")).resolves.toMatchObject({
      ok: false,
    });
    expect(signInWithEmail).not.toHaveBeenCalled();
    expect(api.calls).toEqual([]);
  });
});

describe("change email: never logs (#3664)", () => {
  const appSrc = resolve(dirname(fileURLToPath(import.meta.url)), "..");

  it("PIN: the change-email files hold no console call and no error or analytics report", () => {
    for (const file of [
      "screens/guide/profileInfo/emailChangeFlow.ts",
      "screens/guide/profileInfo/useProfileInfoEmailChange.ts",
      "screens/guide/profileInfo/ProfileInfoEmailChangeSheet.tsx",
    ]) {
      const source = readFileSync(resolve(appSrc, file), "utf8");
      expect(source, file).not.toMatch(/\bconsole\./);
      expect(source, file).not.toMatch(
        /captureHandledException|captureException|trackEvent|posthog/i,
      );
    }
  });
});

describe("change email words (#3664)", () => {
  it("pins the new Thai and Vietnamese lines (needs native review)", () => {
    const terms =
      "Review and accept the updated Terms of Service first, then try again.";
    expect(EMAIL_CHANGE_ERROR_COPY.TERMS_REACCEPTANCE_REQUIRED).toBe(terms);
    const lines: ReadonlyArray<readonly [string, string, string]> = [
      ["Change email", "เปลี่ยนอีเมล", "Đổi email"],
      [
        "Step 1 of 3 · Confirm it's you",
        "ขั้นที่ 1 จาก 3 · ยืนยันตัวตน",
        "Bước 1/3 · Xác minh danh tính",
      ],
      [
        "Step 2 of 3 · New email",
        "ขั้นที่ 2 จาก 3 · อีเมลใหม่",
        "Bước 2/3 · Email mới",
      ],
      [
        "Step 3 of 3 · Code to your new email",
        "ขั้นที่ 3 จาก 3 · รหัสที่ส่งไปยังอีเมลใหม่",
        "Bước 3/3 · Mã gửi đến email mới",
      ],
      ["Send a code to {email}", "ส่งรหัสไปที่ {email}", "Gửi mã đến {email}"],
      [
        "We sent a 6-digit code to {email}.",
        "เราได้ส่งรหัส 6 หลักไปที่ {email} แล้ว",
        "Chúng tôi đã gửi mã 6 chữ số đến {email}.",
      ],
      ["6-digit code", "รหัส 6 หลัก", "Mã 6 chữ số"],
      ["New email", "อีเมลใหม่", "Email mới"],
      ["Use a different email", "ใช้อีเมลอื่น", "Dùng email khác"],
      ["Your password", "รหัสผ่านของคุณ", "Mật khẩu của bạn"],
      [
        "You'll sign in with your new email and this password.",
        "คุณจะเข้าสู่ระบบด้วยอีเมลใหม่และรหัสผ่านนี้",
        "Bạn sẽ đăng nhập bằng email mới và mật khẩu này.",
      ],
      [
        "This email is already set up with a different password. Enter that password, or use a different email.",
        "อีเมลนี้ตั้งรหัสผ่านอื่นไว้แล้ว โปรดกรอกรหัสผ่านนั้น หรือใช้อีเมลอื่น",
        "Email này đã được thiết lập với một mật khẩu khác. Hãy nhập mật khẩu đó hoặc dùng email khác.",
      ],
      ["Your email is changed", "เปลี่ยนอีเมลแล้ว", "Đã đổi email"],
      [
        REFRESHED,
        "อีเมลของบัญชีคุณมีการเปลี่ยนแปลงหลังจากที่คุณเข้าสู่ระบบบนอุปกรณ์นี้ หน้านี้แสดงอีเมลปัจจุบันแล้ว โปรดตรวจสอบแล้วลองอีกครั้ง",
        "Email của tài khoản bạn đã thay đổi kể từ khi bạn đăng nhập trên thiết bị này. Trang này hiện hiển thị email hiện tại. Hãy kiểm tra rồi thử lại.",
      ],
      [
        "Please enter a valid email address.",
        "กรุณากรอกอีเมลให้ถูกต้อง",
        "Vui lòng nhập địa chỉ email hợp lệ.",
      ],
      [
        terms,
        "โปรดอ่านและยอมรับเงื่อนไขการให้บริการฉบับปรับปรุงก่อน แล้วลองอีกครั้ง",
        "Hãy xem và chấp nhận Điều khoản dịch vụ đã cập nhật trước, rồi thử lại.",
      ],
    ];
    for (const [english, thai, vietnamese] of lines) {
      expect(translateCopy(english, "th"), english).toBe(thai);
      expect(translateCopy(english, "vi"), english).toBe(vietnamese);
    }
  });
});

describe("change email flow: an out-of-date device email (#3664)", () => {
  it("CURRENT_EMAIL_MISMATCH on the code proof > the session takes the account's email, the sheet says so, and nothing more is sent", async () => {
    const { api, flow, state } = makeFlow({
      routes: {
        "/auth/email/verify-otp": [
          { status: 200, body: { temp_token: "current-temp" } },
        ],
        "/auth/reauth/email": [
          { status: 400, body: { code: "CURRENT_EMAIL_MISMATCH" } },
        ],
        "/user/profile": [PROFILE],
      },
    });

    await expect(flow.confirmWithCode("123456")).resolves.toEqual({
      backTo: null,
      message: REFRESHED,
      ok: false,
      refreshed: true,
    });
    expect(state.session).toMatchObject({ email: "admin.set@example.com" });
    expect(api.calls[api.calls.length - 1]).toMatchObject({
      authorization: "Bearer backend-jwt",
      path: "/user/profile",
    });
    const sent = api.calls.length;
    await expect(flow.finish("111111", "")).resolves.toMatchObject({
      backTo: "confirm",
      ok: false,
    });
    expect(api.calls).toHaveLength(sent);
  });

  it("NO_CURRENT_EMAIL on the password proof, and the account has no email now > the session drops its email", async () => {
    const { flow, state } = makeFlow({
      routes: {
        "/auth/reauth/password": [
          { status: 400, body: { code: "NO_CURRENT_EMAIL" } },
        ],
        "/user/profile": [
          { status: 200, body: { _id: "member-1", provider: "password" } },
        ],
      },
    });

    await expect(flow.confirmWithPassword("secret12")).resolves.toEqual({
      backTo: null,
      message: REFRESHED,
      ok: false,
      refreshed: true,
    });
    expect(state.session).toMatchObject({ email: null });
  });

  it("NO_CURRENT_EMAIL on the change > the same refresh, and the step-1 proof is dropped", async () => {
    const { api, flow, state } = makeFlow({
      routes: {
        ...passwordRoutes(),
        "/auth/email/change": [
          { status: 400, body: { code: "NO_CURRENT_EMAIL" } },
        ],
        "/user/profile": [PROFILE],
      },
    });

    await flow.confirmWithPassword("secret12");
    await flow.sendNewCode("new@example.com");
    await expect(flow.finish("654321", "")).resolves.toEqual({
      backTo: null,
      message: REFRESHED,
      ok: false,
      refreshed: true,
    });
    expect(state.session).toMatchObject({ email: "admin.set@example.com" });
    expect(flow.hasPassword()).toBe(false);
    const sent = api.calls.length;
    await expect(flow.finish("654321", "")).resolves.toMatchObject({
      backTo: "confirm",
      ok: false,
    });
    expect(api.calls).toHaveLength(sent);
  });

  it("CURRENT_PASSWORD_MISMATCH and the account's email is the device's in another case > today's refusal, with one profile read and no refresh", async () => {
    const { api, flow, store } = makeFlow({
      routes: {
        "/auth/reauth/password": [
          { status: 400, body: { code: "CURRENT_PASSWORD_MISMATCH" } },
        ],
        "/user/profile": [
          { status: 200, body: { _id: "member-1", email: "SOMCHAI@example.com" } },
        ],
      },
    });

    await expect(flow.confirmWithPassword("secret12")).resolves.toEqual({
      backTo: null,
      message: EMAIL_CHANGE_ERROR_COPY.CURRENT_PASSWORD_MISMATCH,
      ok: false,
    });
    expect(
      api.calls.filter((call) => call.path === "/user/profile"),
    ).toHaveLength(1);
    expect(store.updateSessionIfAccessTokenMatches).not.toHaveBeenCalled();
  });

  it.each([
    ["the profile read fails (503)", { status: 503, body: {} }],
    [
      "the profile is another account's",
      { status: 200, body: { _id: "member-2", email: "admin.set@example.com" } },
    ],
  ])(
    "CURRENT_EMAIL_MISMATCH and %s > today's refusal, and the session is unchanged",
    async (_label, profile) => {
      const { flow, store } = makeFlow({
        routes: {
          "/auth/email/verify-otp": [
            { status: 200, body: { temp_token: "current-temp" } },
          ],
          "/auth/reauth/email": [
            { status: 400, body: { code: "CURRENT_EMAIL_MISMATCH" } },
          ],
          "/user/profile": [profile],
        },
      });

      await expect(flow.confirmWithCode("123456")).resolves.toEqual({
        backTo: "confirm",
        message: EMAIL_CHANGE_ERROR_COPY.CURRENT_EMAIL_MISMATCH,
        ok: false,
      });
      expect(store.updateSessionIfAccessTokenMatches).not.toHaveBeenCalled();
    },
  );

  it("CURRENT_EMAIL_MISMATCH and the device session cannot take the email > today's refusal", async () => {
    const { flow, store } = makeFlow({
      routes: {
        "/auth/email/verify-otp": [
          { status: 200, body: { temp_token: "current-temp" } },
        ],
        "/auth/reauth/email": [
          { status: 400, body: { code: "CURRENT_EMAIL_MISMATCH" } },
        ],
        "/user/profile": [PROFILE],
      },
    });
    store.updateSessionIfAccessTokenMatches.mockResolvedValueOnce(false);

    await expect(flow.confirmWithCode("123456")).resolves.toEqual({
      backTo: "confirm",
      message: EMAIL_CHANGE_ERROR_COPY.CURRENT_EMAIL_MISMATCH,
      ok: false,
    });
  });
});

describe("change email flow: the account is checked after step 1 (#3664)", () => {
  it("the full password flow is done > a further finish needs the password proof again, and sends nothing", async () => {
    const { api, flow } = makeFlow({ routes: passwordRoutes() });

    await flow.confirmWithPassword("secret12");
    await flow.sendNewCode("new@example.com");
    await expect(flow.finish("654321", "")).resolves.toEqual({ ok: true });
    const sent = api.calls.length;
    await expect(flow.finish("654321", "")).resolves.toMatchObject({
      backTo: "confirm",
      ok: false,
    });
    expect(api.calls).toHaveLength(sent);
  });

  it("the device account changes inside the password sign-in > the session-expired line, and no password proof is asked for", async () => {
    let switchAccount = () => {};
    const { api, flow, state } = makeFlow({
      routes: passwordRoutes(),
      signInWithEmail: async () => {
        switchAccount();
        return { idToken: "fresh-password-token" };
      },
    });
    switchAccount = () => {
      state.session = OTHER;
    };

    await expect(flow.confirmWithPassword("secret12")).resolves.toEqual({
      backTo: null,
      message:
        "Your sign-in session expired. Sign in again, then change your email.",
      ok: false,
    });
    expect(api.calls).toEqual([]);
    expect(flow.hasPassword()).toBe(false);
  });

  it("the device account changes during the code check > no proof is asked for", async () => {
    const { api, flow } = makeFlow({
      routes: {
        "/auth/email/verify-otp": [
          { status: 200, body: { temp_token: "current-temp" } },
        ],
        "/auth/reauth/email": [
          { status: 201, body: { reauth_proof: "proof-x" } },
        ],
      },
      onRequest: (path, live) => {
        if (path === "/auth/email/verify-otp") live.session = OTHER;
      },
    });

    await expect(flow.confirmWithCode("123456")).resolves.toEqual({
      backTo: null,
      message:
        "Your sign-in session expired. Sign in again, then change your email.",
      ok: false,
    });
    expect(api.calls.map((call) => call.path)).not.toContain(
      "/auth/reauth/email",
    );
  });

  it("the device account changes after step 1 > a new code is refused, and none is sent", async () => {
    const { api, flow, state } = makeFlow({ routes: passwordRoutes() });

    await flow.confirmWithPassword("secret12");
    state.session = OTHER;
    const sent = api.calls.length;
    await expect(flow.sendNewCode("new@example.com")).resolves.toEqual({
      backTo: null,
      message:
        "Your sign-in session expired. Sign in again, then change your email.",
      ok: false,
    });
    expect(api.calls).toHaveLength(sent);
  });

  it("the device account changes after step 2 > finish is refused before the code is checked", async () => {
    const { api, flow, state } = makeFlow({ routes: passwordRoutes() });

    await flow.confirmWithPassword("secret12");
    await flow.sendNewCode("new@example.com");
    state.session = OTHER;
    const sent = api.calls.length;
    await expect(flow.finish("654321", "")).resolves.toEqual({
      backTo: null,
      message:
        "Your sign-in session expired. Sign in again, then change your email.",
      ok: false,
    });
    expect(api.calls).toHaveLength(sent);
  });

  it("the device account changes while the new address's code is checked > no password login is made and no change is sent", async () => {
    const { api, flow, registerWithEmail, store } = makeFlow({
      routes: passwordRoutes(),
      onRequest: (path, live) => {
        if (path === "/auth/email/verify-otp") live.session = OTHER;
      },
    });

    await flow.confirmWithPassword("secret12");
    await flow.sendNewCode("new@example.com");
    await expect(flow.finish("654321", "")).resolves.toEqual({
      backTo: null,
      message:
        "Your sign-in session expired. Sign in again, then change your email.",
      ok: false,
    });
    expect(registerWithEmail).not.toHaveBeenCalled();
    expect(api.calls.map((call) => call.path)).not.toContain(
      "/auth/email/change",
    );
    expect(store.updateSessionIfAccessTokenMatches).not.toHaveBeenCalled();
  });

  it("the device account changes inside the new address's password login > the change is not sent", async () => {
    let switchAccount = () => {};
    const { api, flow, state, store } = makeFlow({
      routes: passwordRoutes(),
      registerWithEmail: async () => {
        switchAccount();
        return { idToken: "new-address-token" };
      },
    });
    switchAccount = () => {
      state.session = OTHER;
    };

    await flow.confirmWithPassword("secret12");
    await flow.sendNewCode("new@example.com");
    await expect(flow.finish("654321", "")).resolves.toEqual({
      backTo: null,
      message:
        "Your sign-in session expired. Sign in again, then change your email.",
      ok: false,
    });
    expect(api.calls.map((call) => call.path)).not.toContain(
      "/auth/email/change",
    );
    expect(store.updateSessionIfAccessTokenMatches).not.toHaveBeenCalled();
  });
});

describe("change email flow: more refusals (#3664)", () => {
  it("a password proof refused as FRESH_PASSWORD_SIGN_IN_REQUIRED > asks for the password again, and a later finish sends nothing", async () => {
    const { api, flow } = makeFlow({
      routes: {
        "/auth/reauth/password": [
          { status: 400, body: { code: "FRESH_PASSWORD_SIGN_IN_REQUIRED" } },
        ],
      },
    });

    await expect(flow.confirmWithPassword("secret12")).resolves.toEqual({
      backTo: null,
      message: "Enter your password again to confirm it's you.",
      ok: false,
    });
    expect(flow.hasPassword()).toBe(false);
    await expect(flow.finish("654321", "")).resolves.toMatchObject({
      backTo: "confirm",
      ok: false,
    });
    expect(api.calls.map((call) => call.path)).toEqual([
      "/auth/reauth/password",
    ]);
  });

  it("NEW_EMAIL_CODE_REQUIRED on the change > a new code is asked for, and the next finish checks it again with the same proof", async () => {
    const { api, flow } = makeFlow({
      routes: {
        ...passwordRoutes(),
        "/auth/email/verify-otp": [
          { status: 200, body: { temp_token: "new-temp-1" } },
          { status: 200, body: { temp_token: "new-temp-2" } },
        ],
        "/auth/email/change": [
          { status: 400, body: { code: "NEW_EMAIL_CODE_REQUIRED" } },
          { status: 201, body: { user: { email: "new@example.com" } } },
        ],
      },
    });

    await flow.confirmWithPassword("secret12");
    await flow.sendNewCode("new@example.com");
    await expect(flow.finish("654321", "")).resolves.toEqual({
      backTo: null,
      message: "The code for your new email has expired. Send a new one.",
      ok: false,
    });
    await expect(flow.finish("222222", "")).resolves.toEqual({ ok: true });
    const changes = api.calls.filter(
      (call) => call.path === "/auth/email/change",
    );
    expect(changes).toHaveLength(2);
    expect(changes[1]).toMatchObject({
      body: { reauth_proof: "proof-1", temp_token: "new-temp-2" },
    });
    expect(
      api.calls.filter((call) => call.path === "/auth/email/verify-otp"),
    ).toHaveLength(2);
  });

  it("EMAIL_UNCHANGED on the change > back to step 2", async () => {
    const { flow } = makeFlow({
      routes: {
        ...passwordRoutes(),
        "/auth/email/change": [
          { status: 400, body: { code: "EMAIL_UNCHANGED" } },
        ],
      },
    });

    await flow.confirmWithPassword("secret12");
    await flow.sendNewCode("new@example.com");
    await expect(flow.finish("654321", "")).resolves.toEqual({
      backTo: "newEmail",
      message: "This is already your email. Enter a different one.",
      ok: false,
    });
  });

  it("the new address's password is refused as weak > step 3 asks for a password, the step-1 password is forgotten, and no change is sent", async () => {
    const { api, flow } = makeFlow({
      routes: passwordRoutes(),
      registerWithEmail: async () => {
        throw Object.assign(new Error("weak"), { code: "auth/weak-password" });
      },
    });

    await flow.confirmWithPassword("secret12");
    await flow.sendNewCode("new@example.com");
    await expect(flow.finish("654321", "")).resolves.toEqual({
      backTo: null,
      message: "Password must be at least 6 characters.",
      needsPassword: true,
      ok: false,
      wrongPassword: true,
    });
    expect(flow.hasPassword()).toBe(false);
    expect(api.calls.map((call) => call.path)).not.toContain(
      "/auth/email/change",
    );
  });

  it("the new address's code is wrong (401) > the wrong-code line, and the retry changes with the same proof", async () => {
    const { api, flow } = makeFlow({
      routes: {
        ...passwordRoutes(),
        "/auth/email/verify-otp": [
          { status: 401, body: { message: "Invalid OTP code" } },
          { status: 200, body: { temp_token: "new-temp" } },
        ],
      },
    });

    await flow.confirmWithPassword("secret12");
    await flow.sendNewCode("new@example.com");
    await expect(flow.finish("000000", "")).resolves.toEqual({
      backTo: null,
      message: "That code is wrong. Check the digits and try again.",
      ok: false,
    });
    await expect(flow.finish("654321", "")).resolves.toEqual({ ok: true });
    const change = api.calls.find((call) => call.path === "/auth/email/change");
    expect(change).toMatchObject({ body: { reauth_proof: "proof-1" } });
  });

  it("the password sign-in is rate-limited > the try-again-later line, and nothing is sent", async () => {
    const { api, flow } = makeFlow({
      routes: {},
      signInWithEmail: async () => {
        throw Object.assign(new Error("slow"), {
          code: "auth/too-many-requests",
        });
      },
    });

    await expect(flow.confirmWithPassword("secret12")).resolves.toEqual({
      backTo: null,
      message: "Too many attempts. Please try again later.",
      ok: false,
    });
    expect(api.calls).toEqual([]);
  });
});

describe("change email flow: two error lines (#3664)", () => {
  it("a new address the server refuses as invalid (a@b.c) > the valid-address line", async () => {
    const { flow } = makeFlow({
      routes: {
        ...passwordRoutes(),
        "/auth/email/request-otp": [
          { status: 400, body: { message: "Please provide a valid email address" } },
        ],
      },
    });

    await flow.confirmWithPassword("secret12");
    await expect(flow.sendNewCode("a@b.c")).resolves.toEqual({
      backTo: null,
      message: "Please enter a valid email address.",
      ok: false,
    });
  });

  it("the step-3 code check is unavailable (503) > the try-again line, and the retry changes with the same proof", async () => {
    const { api, flow } = makeFlow({
      routes: {
        ...passwordRoutes(),
        "/auth/email/verify-otp": [
          { status: 503, body: { message: "Service unavailable" } },
          { status: 200, body: { temp_token: "new-temp" } },
        ],
      },
    });

    await flow.confirmWithPassword("secret12");
    await flow.sendNewCode("new@example.com");
    await expect(flow.finish("654321", "")).resolves.toEqual({
      backTo: null,
      message: "We couldn't change your email right now. Please try again.",
      ok: false,
    });
    await expect(flow.finish("654321", "")).resolves.toEqual({ ok: true });
    const change = api.calls.find((call) => call.path === "/auth/email/change");
    expect(change).toMatchObject({ body: { reauth_proof: "proof-1" } });
  });

  it("the step-1 code check is rate-limited (429) > the try-again line, not the expired one", async () => {
    const { flow } = makeFlow({
      routes: {
        "/auth/email/verify-otp": [
          { status: 429, body: { message: "Too many requests" } },
        ],
      },
    });

    await expect(flow.confirmWithCode("123456")).resolves.toEqual({
      backTo: null,
      message: "We couldn't change your email right now. Please try again.",
      ok: false,
    });
  });
});

describe("change email flow: the refresh re-checks the account (#3664 review)", () => {
  it("the device account changes on the refused proof > no profile read, and the other account's session is untouched", async () => {
    const { api, flow, state, store } = makeFlow({
      routes: {
        "/auth/email/verify-otp": [
          { status: 200, body: { temp_token: "current-temp" } },
        ],
        "/auth/reauth/email": [
          { status: 400, body: { code: "CURRENT_EMAIL_MISMATCH" } },
        ],
        "/user/profile": [PROFILE],
      },
      onRequest: (path, live) => {
        if (path === "/auth/reauth/email") live.session = OTHER;
      },
    });

    await expect(flow.confirmWithCode("123456")).resolves.toEqual({
      backTo: "confirm",
      message: EMAIL_CHANGE_ERROR_COPY.CURRENT_EMAIL_MISMATCH,
      ok: false,
    });
    expect(api.calls.map((call) => call.path)).not.toContain("/user/profile");
    expect(state.session).toEqual(OTHER);
    expect(store.updateSessionIfAccessTokenMatches).not.toHaveBeenCalled();
  });

  it("the device account changes while the profile is read > the write is refused, and the other account's session is untouched", async () => {
    const { flow, state, store } = makeFlow({
      routes: {
        "/auth/email/verify-otp": [
          { status: 200, body: { temp_token: "current-temp" } },
        ],
        "/auth/reauth/email": [
          { status: 400, body: { code: "CURRENT_EMAIL_MISMATCH" } },
        ],
        "/user/profile": [PROFILE],
      },
      onRequest: (path, live) => {
        if (path === "/user/profile") live.session = OTHER;
      },
    });

    await expect(flow.confirmWithCode("123456")).resolves.toEqual({
      backTo: "confirm",
      message: EMAIL_CHANGE_ERROR_COPY.CURRENT_EMAIL_MISMATCH,
      ok: false,
    });
    expect(state.session).toEqual(OTHER);
    expect(store.updateSessionIfAccessTokenMatches).toHaveBeenCalledWith(
      "backend-jwt",
      { email: "admin.set@example.com" },
    );
  });

  it("after a refresh > the kept code token is gone: the next code proof checks a code again", async () => {
    const { api, flow } = makeFlow({
      routes: {
        "/auth/email/verify-otp": [
          { status: 200, body: { temp_token: "current-temp" } },
          { status: 200, body: { temp_token: "current-temp-2" } },
        ],
        "/auth/reauth/email": [
          { status: 400, body: { code: "CURRENT_EMAIL_MISMATCH" } },
          { status: 201, body: { reauth_proof: "proof-2" } },
        ],
        "/user/profile": [PROFILE],
      },
    });

    await expect(flow.confirmWithCode("123456")).resolves.toMatchObject({
      refreshed: true,
    });
    await flow.confirmWithCode("654321");
    expect(
      api.calls.filter((call) => call.path === "/auth/email/verify-otp"),
    ).toHaveLength(2);
  });

  it("after a refresh on the change > the new address's code token is gone too: the next finish checks its code again", async () => {
    const { api, flow } = makeFlow({
      routes: {
        ...passwordRoutes(),
        "/auth/reauth/password": [
          { status: 201, body: { reauth_proof: "proof-1" } },
          { status: 201, body: { reauth_proof: "proof-2" } },
        ],
        "/auth/email/verify-otp": [
          { status: 200, body: { temp_token: "new-temp-1" } },
          { status: 200, body: { temp_token: "new-temp-2" } },
        ],
        "/auth/email/change": [
          { status: 400, body: { code: "NO_CURRENT_EMAIL" } },
          { status: 201, body: { user: { email: "new@example.com" } } },
        ],
        "/user/profile": [PROFILE],
      },
    });

    await flow.confirmWithPassword("secret12");
    await flow.sendNewCode("new@example.com");
    await expect(flow.finish("654321", "")).resolves.toMatchObject({
      refreshed: true,
    });
    await flow.confirmWithPassword("secret12");
    await expect(flow.finish("222222", "")).resolves.toEqual({ ok: true });
    expect(
      api.calls.filter((call) => call.path === "/auth/email/verify-otp"),
    ).toHaveLength(2);
  });
});
