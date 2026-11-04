import { describe, expect, it, vi } from "vitest";

import type { StepUpMethod } from "@mobile/auth/addSignInProof";
import type { MobileSession } from "@mobile/auth/session";
import { subscribeLegalAcceptanceRecheck } from "@mobile/legal/legalAcceptanceRecheck";
import {
  type AddSignInStepUpFlowDeps,
  createAddSignInStepUpFlow,
} from "@mobile/screens/guide/profileInfo/addSignInStepUpFlow";

/*
 * #4417 step 1: the flow behind the "Confirm it's you" sheet. The server
 * answers through a fake fetch keyed by path; Firebase and the device session
 * are fakes.
 */

type Reply = { status: number; body: unknown };
type Call = {
  authorization: string | null;
  body: Record<string, unknown>;
  path: string;
};

const SESSION: MobileSession = { _id: "member-1", access_token: "backend-jwt" };
const PROOF: Reply = {
  body: { purpose: "social_link", reauth_proof: "proof-1" },
  status: 201,
};
const LINK_FAILED = "We couldn't finish that just now. Please try again.";

function fakeApi(routes: Record<string, Array<Reply | "down">>) {
  const calls: Call[] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({
      authorization: headers.Authorization ?? null,
      body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
      path,
    });
    const reply = routes[path]?.shift();
    if (!reply) throw new Error(`unexpected request to ${path}`);
    if (reply === "down") throw new TypeError("network down");
    return {
      json: async () => reply.body,
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
    } as unknown as Response;
  });
  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch };
}

function makeFlow(options: {
  routes: Record<string, Array<Reply | "down">>;
  purpose?: AddSignInStepUpFlowDeps["purpose"];
  session?: MobileSession;
  supported?: (method: StepUpMethod) => boolean;
  overrides?: Partial<AddSignInStepUpFlowDeps>;
}) {
  const api = fakeApi(options.routes);
  const session = options.session ?? SESSION;
  const confirmation = { confirm: vi.fn() };
  const deps: AddSignInStepUpFlowDeps = {
    accountDataSource: "backend",
    apiUrl: "https://api.test",
    confirmSms: vi.fn(async () => ({ idToken: "phone-token" })),
    email: "Somchai@Example.com",
    fetchImpl: api.fetchImpl,
    getStore: async () => ({ getSession: async () => session }),
    isMethodSupported: options.supported ?? (() => true),
    owner: { accessToken: "backend-jwt", accountId: "member-1" },
    phone: "0812346789",
    purpose: options.purpose ?? "social_link",
    sendSms: vi.fn(async () => confirmation),
    signInWithEmail: vi.fn(async () => ({ idToken: "pw-token" })),
    signInWithFacebook: vi.fn(async () => ({ idToken: "fb-token" })),
    signInWithLine: vi.fn(async () => ({ idToken: "line-id-token" })),
    releaseLine: vi.fn(async () => undefined),
    signInWithTelegram: vi.fn(async () => ({
      auth_date: 1_761_800_000,
      first_name: "Somchai",
      hash: "ab".repeat(32),
      id: 424242,
    })),
    signWithMiniPay: vi.fn(async () => ({
      message: "siwe message",
      signature: `0x${"1".repeat(130)}`,
    })),
    ...options.overrides,
  };
  return { api, confirmation, deps, flow: createAddSignInStepUpFlow(deps) };
}

const methodsReply = (methods: string[]): Reply => ({
  body: { step_up_methods: methods },
  status: 200,
});

describe("step 1 flow: which ways to offer (#4417)", () => {
  it("lists the ways the server counts and this device runs, in display order", async () => {
    const { api, flow } = makeFlow({
      routes: {
        "/auth/social-links": [
          methodsReply(["email_code", "password", "facebook"]),
        ],
      },
      supported: (method) => method !== "facebook",
    });
    await expect(flow.loadMethods()).resolves.toEqual({
      kind: "methods",
      methods: ["password", "email_code"],
    });
    expect(api.calls[0]).toMatchObject({
      authorization: "Bearer backend-jwt",
      path: "/auth/social-links",
    });
  });

  it("a first phone never offers the phone code; with only that listed, support", async () => {
    const both = makeFlow({
      purpose: "phone_add",
      routes: {
        "/auth/social-links": [methodsReply(["phone_code", "email_code"])],
      },
    });
    await expect(both.flow.loadMethods()).resolves.toEqual({
      kind: "methods",
      methods: ["email_code"],
    });
    const only = makeFlow({
      purpose: "phone_add",
      routes: { "/auth/social-links": [methodsReply(["phone_code"])] },
    });
    await expect(only.flow.loadMethods()).resolves.toEqual({ kind: "support" });
  });

  it("no way counts > support; ways count but none runs here > notHere", async () => {
    const none = makeFlow({
      routes: { "/auth/social-links": [methodsReply([])] },
    });
    await expect(none.flow.loadMethods()).resolves.toEqual({ kind: "support" });
    const elsewhere = makeFlow({
      routes: { "/auth/social-links": [methodsReply(["facebook"])] },
      supported: () => false,
    });
    await expect(elsewhere.flow.loadMethods()).resolves.toEqual({
      kind: "notHere",
    });
  });

  it("the read fails > failed, with words", async () => {
    const { flow } = makeFlow({
      routes: { "/auth/social-links": [{ body: {}, status: 500 }] },
    });
    await expect(flow.loadMethods()).resolves.toEqual({
      kind: "failed",
      message: LINK_FAILED,
    });
  });
});

describe("step 1 flow: the password (#4417)", () => {
  it("signs in with the account's email now and trades that sign-in for the proof", async () => {
    const { api, deps, flow } = makeFlow({
      routes: { "/auth/reauth/add-sign-in": [PROOF] },
    });
    await expect(flow.confirmWithPassword("secret12")).resolves.toEqual({
      ok: true,
      proof: "proof-1",
    });
    expect(deps.signInWithEmail).toHaveBeenCalledWith(
      "somchai@example.com",
      "secret12",
    );
    expect(api.calls).toEqual([
      {
        authorization: "Bearer backend-jwt",
        body: { idToken: "pw-token", purpose: "social_link" },
        path: "/auth/reauth/add-sign-in",
      },
    ]);
  });

  it("a wrong password > Incorrect password, and nothing reaches the server", async () => {
    const { api, flow } = makeFlow({
      overrides: {
        signInWithEmail: vi.fn(async () => {
          throw Object.assign(new Error("bad"), {
            code: "auth/wrong-password",
          });
        }),
      },
      routes: {},
    });
    await expect(flow.confirmWithPassword("nope")).resolves.toEqual({
      message: "Incorrect password",
      ok: false,
      wrongPassword: true,
    });
    expect(api.calls).toEqual([]);
  });

  it.each([
    [
      "FRESH_SIGN_IN_REQUIRED",
      {
        message: "That sign-in has expired. Please confirm it's you again.",
        ok: false,
      },
    ],
    [
      "SIGN_IN_MISMATCH",
      {
        message:
          "That sign-in belongs to a different account. Use the one you sign in to GoGoCash with.",
        ok: false,
      },
    ],
    [
      "PROOF_METHOD_NOT_AVAILABLE",
      {
        message:
          "This way can't confirm it's you right now. Choose another way.",
        ok: false,
        otherWay: true,
      },
    ],
    [
      "SUPPORT_REQUIRED",
      {
        message:
          "For your safety, our support team will confirm it's you before you add a new way to sign in.",
        ok: false,
        support: true,
      },
    ],
  ])(
    "the server answers %s > its words and what to do next",
    async (code, expected) => {
      const { flow } = makeFlow({
        routes: {
          "/auth/reauth/add-sign-in": [
            { body: { code, message: "words" }, status: 400 },
          ],
        },
      });
      await expect(flow.confirmWithPassword("secret12")).resolves.toEqual(
        expected,
      );
    },
  );

  it("a stale Terms version > the Terms gate checks again", async () => {
    const recheck = vi.fn();
    const stop = subscribeLegalAcceptanceRecheck(recheck);
    const { flow } = makeFlow({
      routes: {
        "/auth/reauth/add-sign-in": [
          { body: { code: "TERMS_REACCEPTANCE_REQUIRED" }, status: 428 },
        ],
      },
    });
    await expect(flow.confirmWithPassword("secret12")).resolves.toMatchObject({
      message:
        "Review and accept the updated Terms of Service first, then try again.",
      ok: false,
    });
    expect(recheck).toHaveBeenCalledTimes(1);
    stop();
  });
});

describe("step 1 flow: a code to the email (#4417)", () => {
  it("sends the code, then trades its token for the proof", async () => {
    const { api, flow } = makeFlow({
      routes: {
        "/auth/email/request-otp": [{ body: {}, status: 201 }],
        "/auth/email/verify-otp": [
          { body: { temp_token: "tmp-1" }, status: 201 },
        ],
        "/auth/reauth/add-sign-in": [PROOF],
      },
    });
    await expect(flow.sendEmailCode()).resolves.toEqual({ ok: true });
    await expect(flow.confirmWithEmailCode("123456")).resolves.toEqual({
      ok: true,
      proof: "proof-1",
    });
    expect(api.calls.map((call) => [call.path, call.body])).toEqual([
      ["/auth/email/request-otp", { email: "somchai@example.com" }],
      [
        "/auth/email/verify-otp",
        { email: "somchai@example.com", otp: "123456" },
      ],
      [
        "/auth/reauth/add-sign-in",
        { purpose: "social_link", temp_token: "tmp-1" },
      ],
    ]);
  });

  it("a code sent moments ago > the wait, not a failure", async () => {
    const { flow } = makeFlow({
      routes: {
        "/auth/email/request-otp": [
          {
            body: { message: "Please wait 42 seconds before asking again." },
            status: 400,
          },
        ],
      },
    });
    await expect(flow.sendEmailCode()).resolves.toMatchObject({
      ok: false,
      retryAfterSeconds: 42,
    });
  });

  it("FRESH_EMAIL_CODE_REQUIRED > the kept token is dropped, so the next try verifies a code again", async () => {
    const { api, flow } = makeFlow({
      routes: {
        "/auth/email/verify-otp": [
          { body: { temp_token: "tmp-1" }, status: 201 },
          { body: { temp_token: "tmp-2" }, status: 201 },
        ],
        "/auth/reauth/add-sign-in": [
          { body: { code: "FRESH_EMAIL_CODE_REQUIRED" }, status: 400 },
          PROOF,
        ],
      },
    });
    await expect(flow.confirmWithEmailCode("123456")).resolves.toMatchObject({
      message: "That code has expired. Send a new code to your current email.",
      ok: false,
    });
    await expect(flow.confirmWithEmailCode("654321")).resolves.toEqual({
      ok: true,
      proof: "proof-1",
    });
    expect(
      api.calls.filter((call) => call.path === "/auth/email/verify-otp"),
    ).toHaveLength(2);
  });
});

describe("step 1 flow: Facebook and the phone (#4417)", () => {
  it("Facebook > a sign-in made now, traded for the proof", async () => {
    const { api, flow } = makeFlow({
      routes: { "/auth/reauth/add-sign-in": [PROOF] },
    });
    await expect(flow.confirmWithFacebook()).resolves.toEqual({
      ok: true,
      proof: "proof-1",
    });
    expect(api.calls[0]?.body).toEqual({
      idToken: "fb-token",
      purpose: "social_link",
    });
  });

  it("Facebook closed by the member > cancelled, nothing said, nothing sent", async () => {
    const { api, flow } = makeFlow({
      overrides: {
        signInWithFacebook: vi.fn(async () => {
          throw Object.assign(new Error("closed"), {
            code: "auth/popup-closed-by-user",
          });
        }),
      },
      routes: {},
    });
    await expect(flow.confirmWithFacebook()).resolves.toEqual({
      cancelled: true,
      message: "",
      ok: false,
    });
    expect(api.calls).toEqual([]);
  });

  it("the phone > a code to the account's number, a fresh sign-in, the proof", async () => {
    const { api, confirmation, deps, flow } = makeFlow({
      routes: { "/auth/reauth/add-sign-in": [PROOF] },
    });
    await expect(flow.sendPhoneCode()).resolves.toEqual({ ok: true });
    expect(deps.sendSms).toHaveBeenCalledWith("+66812346789");
    await expect(flow.confirmWithPhoneCode("654321")).resolves.toEqual({
      ok: true,
      proof: "proof-1",
    });
    expect(deps.confirmSms).toHaveBeenCalledWith(confirmation, "654321", {
      freshSignIn: true,
    });
    expect(api.calls[0]?.body).toEqual({
      idToken: "phone-token",
      purpose: "social_link",
    });
  });

  it("the phone proof request fails on the network > the sign-in is kept, so the retry needs no new code", async () => {
    const { deps, flow } = makeFlow({
      routes: { "/auth/reauth/add-sign-in": ["down", PROOF] },
    });
    await flow.sendPhoneCode();
    await expect(flow.confirmWithPhoneCode("654321")).resolves.toEqual({
      message: LINK_FAILED,
      ok: false,
    });
    await expect(flow.confirmWithPhoneCode("654321")).resolves.toEqual({
      ok: true,
      proof: "proof-1",
    });
    expect(deps.confirmSms).toHaveBeenCalledTimes(1);
  });

  it("an expired phone code > the code words", async () => {
    const { flow } = makeFlow({
      overrides: {
        confirmSms: vi.fn(async () => {
          throw Object.assign(new Error("expired"), {
            code: "auth/code-expired",
          });
        }),
      },
      routes: {},
    });
    await flow.sendPhoneCode();
    await expect(flow.confirmWithPhoneCode("000000")).resolves.toEqual({
      message:
        "That code is invalid or expired. Check the code or request a new one.",
      ok: false,
    });
  });
});

describe("step 1 flow: the account it started for (#4417)", () => {
  it("a stored session for another account > nothing reaches Firebase or the server", async () => {
    const { api, deps, flow } = makeFlow({
      routes: {},
      session: { _id: "member-2", access_token: "other-jwt" },
    });
    const expired = {
      message: "Your session expired. Sign in again, then link your account.",
      ok: false,
    };
    await expect(flow.confirmWithPassword("secret12")).resolves.toEqual(
      expired,
    );
    await expect(flow.confirmWithFacebook()).resolves.toEqual(expired);
    await expect(flow.sendPhoneCode()).resolves.toEqual(expired);
    await expect(flow.loadMethods()).resolves.toEqual({
      kind: "failed",
      message: expired.message,
    });
    expect(deps.signInWithEmail).not.toHaveBeenCalled();
    expect(deps.signInWithFacebook).not.toHaveBeenCalled();
    expect(deps.sendSms).not.toHaveBeenCalled();
    expect(api.calls).toEqual([]);
  });
});

describe("step 1 flow: Telegram and MiniPay (#3670 s3a)", () => {
  it.each([["telegram"], ["minipay"]])(
    "only %s counts and it cannot run here > notHere, naming where it runs",
    async (method) => {
      const { flow } = makeFlow({
        routes: { "/auth/social-links": [methodsReply([method])] },
        supported: () => false,
      });
      await expect(flow.loadMethods()).resolves.toEqual({
        elsewhere: method,
        kind: "notHere",
      });
    },
  );

  it("a stored session for another account > Telegram's pop-up never opens, MiniPay never signs, nothing is sent", async () => {
    const { api, deps, flow } = makeFlow({
      routes: {},
      session: { _id: "member-2", access_token: "other-jwt" },
    });
    const expired = {
      message: "Your session expired. Sign in again, then link your account.",
      ok: false,
    };
    await expect(flow.confirmWithTelegram()).resolves.toEqual(expired);
    await expect(flow.confirmWithMiniPay()).resolves.toEqual(expired);
    expect(deps.signInWithTelegram).not.toHaveBeenCalled();
    expect(deps.signWithMiniPay).not.toHaveBeenCalled();
    expect(api.calls).toEqual([]);
  });
});

describe("step 1 flow: LINE on the phone apps (#3670 s3b)", () => {
  it("PIN: LINE listed where it cannot run counts as no way: alone > support; with the email code > the code", async () => {
    const alone = makeFlow({
      routes: { "/auth/social-links": [methodsReply(["line"])] },
      supported: (method) => method !== "line",
    });
    await expect(alone.flow.loadMethods()).resolves.toEqual({
      kind: "support",
    });
    const withCode = makeFlow({
      routes: { "/auth/social-links": [methodsReply(["line", "email_code"])] },
      supported: (method) => method !== "line",
    });
    await expect(withCode.flow.loadMethods()).resolves.toEqual({
      kind: "methods",
      methods: ["email_code"],
    });
  });

  it("LINE runs here > offered after the code", async () => {
    const { flow } = makeFlow({
      routes: { "/auth/social-links": [methodsReply(["line", "email_code"])] },
    });
    await expect(flow.loadMethods()).resolves.toEqual({
      kind: "methods",
      methods: ["email_code", "line"],
    });
  });

  it("Confirm with LINE > its ID token goes once as line_id_token for this add, and the proof comes back", async () => {
    const { api, deps, flow } = makeFlow({
      routes: { "/auth/reauth/add-sign-in": [PROOF] },
    });
    await expect(flow.confirmWithLine()).resolves.toEqual({
      ok: true,
      proof: "proof-1",
    });
    expect(deps.signInWithLine).toHaveBeenCalledTimes(1);
    expect(api.calls).toEqual([
      {
        authorization: "Bearer backend-jwt",
        body: { line_id_token: "line-id-token", purpose: "social_link" },
        path: "/auth/reauth/add-sign-in",
      },
    ]);
  });

  it("LINE sends no ID token > this way cannot confirm it, and nothing is sent", async () => {
    const { api, flow } = makeFlow({
      overrides: { signInWithLine: vi.fn(async () => ({ idToken: "" })) },
      routes: {},
    });
    await expect(flow.confirmWithLine()).resolves.toEqual({
      message: "This way can't confirm it's you right now. Choose another way.",
      ok: false,
    });
    expect(api.calls).toEqual([]);
  });

  it("the member closes LINE's login > the cancel outcome, and nothing is sent", async () => {
    const { api, flow } = makeFlow({
      overrides: {
        signInWithLine: vi.fn(async () => {
          throw Object.assign(new Error("LINE Sign-In was cancelled"), {
            code: "auth/user-cancelled",
          });
        }),
      },
      routes: {},
    });
    await expect(flow.confirmWithLine()).resolves.toEqual({
      cancelled: true,
      message: "",
      ok: false,
    });
    expect(api.calls).toEqual([]);
  });

  it("a stored session for another account > LINE never opens, nothing is sent", async () => {
    const { api, deps, flow } = makeFlow({
      routes: {},
      session: { _id: "member-2", access_token: "other-jwt" },
    });
    await expect(flow.confirmWithLine()).resolves.toEqual({
      message: "Your session expired. Sign in again, then link your account.",
      ok: false,
    });
    expect(deps.signInWithLine).not.toHaveBeenCalled();
    expect(api.calls).toEqual([]);
  });
});

describe("step 1 flow: LINE's own session goes once the proof request settled (#3670)", () => {
  it("Confirm with LINE > the proof, and LINE's session is released once, after the proof request", async () => {
    const { api, deps, flow } = makeFlow({
      routes: { "/auth/reauth/add-sign-in": [PROOF] },
    });
    await expect(flow.confirmWithLine()).resolves.toEqual({
      ok: true,
      proof: "proof-1",
    });
    expect(deps.releaseLine).toHaveBeenCalledTimes(1);
    expect(
      vi.mocked(deps.releaseLine).mock.invocationCallOrder[0],
    ).toBeGreaterThan(vi.mocked(api.fetchImpl).mock.invocationCallOrder[0]);
  });

  it.each([
    {
      name: "503",
      reply: { body: { message: "down" }, status: 503 },
      words: LINK_FAILED,
    },
    {
      name: "400 FRESH_SIGN_IN_REQUIRED",
      reply: { body: { code: "FRESH_SIGN_IN_REQUIRED" }, status: 400 },
      words: "That sign-in has expired. Please confirm it's you again.",
    },
  ])(
    "the server answers $name > its words, one LINE login and one request, then LINE's session is released once",
    async ({ reply, words }) => {
      const { api, deps, flow } = makeFlow({
        routes: { "/auth/reauth/add-sign-in": [reply] },
      });
      await expect(flow.confirmWithLine()).resolves.toEqual({
        message: words,
        ok: false,
      });
      expect(deps.signInWithLine).toHaveBeenCalledTimes(1);
      expect(api.calls.map((call) => call.path)).toEqual([
        "/auth/reauth/add-sign-in",
      ]);
      expect(deps.releaseLine).toHaveBeenCalledTimes(1);
      expect(
        vi.mocked(deps.releaseLine).mock.invocationCallOrder[0],
      ).toBeGreaterThan(vi.mocked(api.fetchImpl).mock.invocationCallOrder[0]);
    },
  );

  it("LINE sends no ID token > nothing is sent, and LINE's session is released once", async () => {
    const { api, deps, flow } = makeFlow({
      overrides: { signInWithLine: vi.fn(async () => ({ idToken: "" })) },
      routes: {},
    });
    await flow.confirmWithLine();
    expect(api.calls).toEqual([]);
    expect(deps.releaseLine).toHaveBeenCalledTimes(1);
  });

  it("the member closes LINE's login > nothing is sent, and LINE's session is still released once", async () => {
    const { api, deps, flow } = makeFlow({
      overrides: {
        signInWithLine: vi.fn(async () => {
          throw Object.assign(new Error("LINE Sign-In was cancelled"), {
            code: "auth/user-cancelled",
          });
        }),
      },
      routes: {},
    });
    await expect(flow.confirmWithLine()).resolves.toEqual({
      cancelled: true,
      message: "",
      ok: false,
    });
    expect(api.calls).toEqual([]);
    expect(deps.releaseLine).toHaveBeenCalledTimes(1);
  });

  it("PIN: a stored session for another account > LINE never opens, and nothing is released", async () => {
    const { deps, flow } = makeFlow({
      routes: {},
      session: { _id: "member-2", access_token: "other-jwt" },
    });
    await flow.confirmWithLine();
    expect(deps.signInWithLine).not.toHaveBeenCalled();
    expect(deps.releaseLine).not.toHaveBeenCalled();
  });

  it("the confirmation does not wait for the release (#3670 review F4): a release that never settles still lets it resolve", async () => {
    const { flow } = makeFlow({
      overrides: { releaseLine: () => new Promise<void>(() => {}) },
      routes: { "/auth/reauth/add-sign-in": [PROOF] },
    });
    await expect(flow.confirmWithLine()).resolves.toEqual({
      ok: true,
      proof: "proof-1",
    });
  });
});

describe("step 1 flow: LINE is judged by the ways that run here (#3670 review F4)", () => {
  it.each([
    {
      listed: ["line", "telegram"],
      name: "Telegram is listed and cannot run here",
      notHere: "telegram",
    },
    {
      listed: ["line", "email_code"],
      name: "an email code is listed and this phone has no email",
      notHere: "email_code",
    },
  ])(
    "LINE and $name > LINE is the only way here, so its dead end is the support path",
    async ({ listed, notHere }) => {
      const { deps, flow } = makeFlow({
        overrides: { signInWithLine: vi.fn(async () => ({ idToken: "" })) },
        routes: { "/auth/social-links": [methodsReply(listed)] },
        supported: (method) => method !== notHere,
      });
      await expect(flow.loadMethods()).resolves.toEqual({
        kind: "methods",
        methods: ["line"],
      });
      await expect(flow.confirmWithLine()).resolves.toMatchObject({
        ok: false,
        support: true,
      });
      expect(deps.signInWithLine).toHaveBeenCalledTimes(1);
    },
  );
});
