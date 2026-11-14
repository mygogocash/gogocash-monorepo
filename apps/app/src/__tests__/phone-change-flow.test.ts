import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import type { PhoneOtpConfirmation } from "@mobile/auth/firebasePhoneAuth";
import { PHONE_CHANGE_ERROR_COPY } from "@mobile/auth/phoneLink";
import type { MobileSession } from "@mobile/auth/session";
import { translateCopy } from "@mobile/i18n/messages";
import { createPhoneChangeFlow } from "@mobile/screens/guide/profileInfo/phoneChangeFlow";

/*
 * #3665 change phone: the flow behind the three steps on Personal Information.
 * The server answers through a fake fetch that records every request; the
 * Firebase code sender and confirm and the device session are fakes. A fake
 * sign-in's token names the send it came from and the code typed
 * ("token-vid-1-123456"), so each test can see which code proved what.
 */

type Reply = { status: number; body: unknown };
type Call = {
  authorization: string | null;
  body: Record<string, unknown>;
  path: string;
};
type ConfirmSms = (
  confirmation: PhoneOtpConfirmation,
  code: string,
) => Promise<{ idToken: string }>;

const SESSION: MobileSession = { _id: "member-1", access_token: "backend-jwt" };
const CURRENT = "+66812346789";
const UNAVAILABLE = {
  status: 503,
  body: { message: "Service Unavailable", statusCode: 503 },
};
/** The account's profile when a test says nothing: it holds the number this device holds. */
const profileWith = (phone: string): Reply => ({
  status: 200,
  body: { _id: "member-1", verified_phone_e164: phone },
});
/** The line the sheet shows once, and then closes, when the device's number was out of date. */
const REFRESHED = {
  backTo: null,
  message:
    "Your account's phone number was changed since you signed in on this device. This page now shows the current one. Check it, then try again.",
  ok: false,
  refreshed: true,
};
const TRY_AGAIN =
  "We couldn't change your phone number right now. Please try again.";

function fakeApi(routes: Record<string, Reply[]>) {
  const calls: Call[] = [];
  /** The Authorization of each GET /user/profile; `calls` lists the proof and link requests only. */
  const profileReads: Array<string | null> = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    if (path === "/user/profile") {
      profileReads.push(headers.Authorization ?? null);
      const { body, status } = routes[path]?.shift() ?? profileWith(CURRENT);
      return { json: async () => body, ok: status < 300, status } as unknown as Response;
    }
    calls.push({
      authorization: headers.Authorization ?? null,
      body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
      path,
    });
    const reply = routes[path]?.shift();
    if (!reply) throw new Error(`unexpected request to ${path}`);
    return {
      json: async () => reply.body,
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
    } as unknown as Response;
  });
  return {
    calls,
    fetchImpl: fetchImpl as unknown as typeof fetch,
    fetchSpy: fetchImpl,
    profileReads,
  };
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
  currentPhone?: string;
  sendSms?: (phoneE164: string) => Promise<PhoneOtpConfirmation>;
  confirmSms?: ConfirmSms;
}) {
  const api = fakeApi(options.routes);
  const { state, store } = fakeStore(
    options.session === undefined ? SESSION : options.session,
  );
  let sends = 0;
  const sendSms = vi.fn(
    async (phoneE164: string): Promise<PhoneOtpConfirmation> => {
      sends += 1;
      if (options.sendSms) return options.sendSms(phoneE164);
      return {
        confirm: vi.fn(async () => null),
        verificationId: `vid-${sends}`,
      };
    },
  );
  const confirmSms = vi.fn(
    async (
      confirmation: PhoneOtpConfirmation,
      code: string,
      _options: { freshSignIn?: boolean },
    ) =>
      options.confirmSms
        ? options.confirmSms(confirmation, code)
        : { idToken: `token-${confirmation.verificationId}-${code}` },
  );
  const flow = createPhoneChangeFlow({
    accountDataSource: "backend",
    apiUrl: "https://api.example",
    confirmSms,
    currentPhone: options.currentPhone ?? CURRENT,
    fetchImpl: api.fetchImpl,
    getStore: async () => store,
    owner: { accessToken: "backend-jwt", accountId: "member-1" },
    sendSms,
  });
  return { api, confirmSms, flow, sendSms, state, store };
}

const proofRoute = (proof: string): Record<string, Reply[]> => ({
  "/auth/reauth/phone": [{ status: 201, body: { reauth_proof: proof } }],
});

const linked = { status: 201, body: { user: { mobile: "+66634129852" } } };

describe("change phone flow: step 1, a code to the current number (#3665)", () => {
  it("sends the code to this account's number, signs in afresh with it, and trades that sign-in for a proof", async () => {
    const { api, confirmSms, flow, sendSms } = makeFlow({
      routes: proofRoute("phone-proof-1"),
    });

    await expect(flow.sendCurrentCode()).resolves.toEqual({ ok: true });
    expect(sendSms).toHaveBeenCalledWith(CURRENT);
    expect(flow.sentTo()).toBe("+66 ••• ••• 6789");
    await expect(flow.confirmCurrentCode("123456")).resolves.toEqual({
      ok: true,
    });

    expect(confirmSms).toHaveBeenCalledWith(
      expect.objectContaining({ verificationId: "vid-1" }),
      "123456",
      { freshSignIn: true },
    );
    expect(api.calls).toEqual([
      {
        authorization: "Bearer backend-jwt",
        body: { idToken: "token-vid-1-123456" },
        path: "/auth/reauth/phone",
      },
    ]);
  });

  it("a Thai number saved in its national form > the code goes to its E.164 form", async () => {
    const { flow, sendSms } = makeFlow({
      currentPhone: "0812346789",
      routes: {},
    });

    await expect(flow.sendCurrentCode()).resolves.toEqual({ ok: true });
    expect(sendSms).toHaveBeenCalledWith(CURRENT);
  });

  it("a value on this device that is not a phone number, and none on the account either > offers Verify Phone instead and sends no code", async () => {
    const { flow, sendSms } = makeFlow({
      currentPhone: "12345",
      routes: { "/user/profile": [{ status: 200, body: { _id: "member-1" } }] },
    });

    await expect(flow.sendCurrentCode()).resolves.toEqual({
      backTo: null,
      message:
        "This account has no verified phone number yet. Verify a number instead.",
      ok: false,
      verifyInstead: true,
    });
    expect(sendSms).not.toHaveBeenCalled();
  });

  it("the server finds no verified phone > offers Verify Phone instead", async () => {
    const { flow } = makeFlow({
      routes: {
        "/auth/reauth/phone": [
          { status: 400, body: { code: "NO_CURRENT_PHONE" } },
        ],
      },
    });

    await flow.sendCurrentCode();
    await expect(flow.confirmCurrentCode("123456")).resolves.toEqual({
      backTo: null,
      message:
        "This account has no verified phone number yet. Verify a number instead.",
      ok: false,
      verifyInstead: true,
    });
  });

  it("the server refuses the number although the account's number is the one on this device > the support line, the number is checked, and that sign-in is not sent again", async () => {
    const { api, confirmSms, flow, state } = makeFlow({
      routes: {
        "/auth/reauth/phone": [
          { status: 400, body: { code: "CURRENT_PHONE_MISMATCH" } },
        ],
      },
    });

    await flow.sendCurrentCode();
    await expect(flow.confirmCurrentCode("123456")).resolves.toEqual({
      backTo: null,
      message:
        "This number is not the verified number on your account. Contact support to change it.",
      ok: false,
    });
    await expect(flow.confirmCurrentCode("123456")).resolves.toMatchObject({
      ok: false,
    });
    expect(confirmSms).toHaveBeenCalledTimes(1);
    expect(api.calls).toHaveLength(1);
    // One read before the code, one after the refusal: the number was checked, and it had not changed.
    expect(api.profileReads).toHaveLength(2);
    expect(state.session).toEqual(SESSION);
  });

  it("a wrong code keeps the attempt, so the member can type it again", async () => {
    const confirm = vi
      .fn<ConfirmSms>()
      .mockRejectedValueOnce(
        Object.assign(new Error("bad code"), {
          code: "auth/invalid-verification-code",
        }),
      )
      .mockResolvedValueOnce({ idToken: "token-after-retype" });
    const { api, confirmSms, flow } = makeFlow({
      confirmSms: confirm,
      routes: proofRoute("phone-proof-9"),
    });

    await flow.sendCurrentCode();
    await expect(flow.confirmCurrentCode("000000")).resolves.toEqual({
      backTo: null,
      message:
        "That code is invalid or expired. Check the code or request a new one.",
      ok: false,
    });
    expect(api.calls).toEqual([]);
    await expect(flow.confirmCurrentCode("123456")).resolves.toEqual({
      ok: true,
    });
    expect(confirmSms.mock.calls.map((call) => call[1])).toEqual([
      "000000",
      "123456",
    ]);
    expect(api.calls.map((call) => call.body)).toEqual([
      { idToken: "token-after-retype" },
    ]);
  });

  it("a proof refused by a failure the server did not decide > the retry sends the same sign-in, and no new code is needed", async () => {
    const { api, confirmSms, flow, sendSms } = makeFlow({
      routes: {
        "/auth/reauth/phone": [
          UNAVAILABLE,
          { status: 201, body: { reauth_proof: "phone-proof-2" } },
        ],
      },
    });

    await flow.sendCurrentCode();
    await expect(flow.confirmCurrentCode("123456")).resolves.toEqual({
      backTo: null,
      message:
        "We couldn't change your phone number right now. Please try again.",
      ok: false,
    });
    await expect(flow.confirmCurrentCode("123456")).resolves.toEqual({
      ok: true,
    });
    expect(sendSms).toHaveBeenCalledTimes(1);
    expect(confirmSms).toHaveBeenCalledTimes(1);
    expect(api.calls.map((call) => call.body)).toEqual([
      { idToken: "token-vid-1-123456" },
      { idToken: "token-vid-1-123456" },
    ]);
  });

  it("the server calls the sign-in too old (FRESH_PHONE_CODE_REQUIRED) > it is dropped, so nothing is sent again until a new code", async () => {
    const { api, confirmSms, flow } = makeFlow({
      routes: {
        "/auth/reauth/phone": [
          { status: 400, body: { code: "FRESH_PHONE_CODE_REQUIRED" } },
        ],
      },
    });

    await flow.sendCurrentCode();
    await expect(flow.confirmCurrentCode("123456")).resolves.toEqual({
      backTo: null,
      message:
        "That code is invalid or expired. Check the code or request a new one.",
      ok: false,
    });
    await expect(flow.confirmCurrentCode("123456")).resolves.toMatchObject({
      ok: false,
    });
    expect(confirmSms).toHaveBeenCalledTimes(1);
    expect(api.calls).toHaveLength(1);
  });

  it("a new code sent after a refused proof > the next proof comes from that code", async () => {
    const { api, flow } = makeFlow({
      routes: {
        "/auth/reauth/phone": [
          UNAVAILABLE,
          { status: 201, body: { reauth_proof: "phone-proof-3" } },
        ],
      },
    });

    await flow.sendCurrentCode();
    await flow.confirmCurrentCode("123456");
    await expect(flow.sendCurrentCode()).resolves.toEqual({ ok: true });
    await expect(flow.confirmCurrentCode("654321")).resolves.toEqual({
      ok: true,
    });
    expect(api.calls.map((call) => call.body)).toEqual([
      { idToken: "token-vid-1-123456" },
      { idToken: "token-vid-2-654321" },
    ]);
  });

  it("a code that cannot be sent > the send words, not a wrong-code message", async () => {
    const { flow } = makeFlow({
      routes: {},
      sendSms: async () => {
        throw Object.assign(new Error("slow down"), {
          code: "auth/too-many-requests",
        });
      },
    });

    await expect(flow.sendCurrentCode()).resolves.toEqual({
      backTo: null,
      message: "Too many attempts. Please try again later.",
      ok: false,
    });
  });
});

describe("change phone flow: the account's number is read before a code goes out (#3665)", () => {
  const OTHER = "+66634129852";

  it("the account's number is the one on this device, a national-form copy too > the read comes first, the code goes to it, and nothing is written", async () => {
    const { api, flow, sendSms, state } = makeFlow({
      currentPhone: "0812346789",
      routes: { "/user/profile": [profileWith(CURRENT)] },
    });

    await expect(flow.sendCurrentCode()).resolves.toEqual({ ok: true });

    expect(api.profileReads).toEqual(["Bearer backend-jwt"]);
    expect(api.fetchSpy.mock.invocationCallOrder[0]).toBeLessThan(
      sendSms.mock.invocationCallOrder[0],
    );
    expect(sendSms).toHaveBeenCalledWith(CURRENT);
    expect(state.session).toEqual(SESSION);
  });

  it.each<
    [account: string, fields: Record<string, string>, taken: string | null]
  >([
    ["a different verified number", { verified_phone_e164: OTHER }, OTHER],
    [
      "a different verified number and a mobile that is the device's, the verified one wins",
      { mobile: CURRENT, verified_phone_e164: OTHER },
      OTHER,
    ],
    ["only a mobile, in its national form", { mobile: "0634129852" }, "0634129852"],
    ["no number", {}, null],
    ["the text undefined as its mobile", { mobile: "undefined" }, null],
  ])(
    "the account holds %s > no code is sent, the session takes it, and the flow says it refreshed",
    async (_account, fields, taken) => {
      const { api, flow, sendSms, state } = makeFlow({
        routes: {
          "/user/profile": [
            { status: 200, body: { _id: "member-1", ...fields } },
          ],
        },
      });

      await expect(flow.sendCurrentCode()).resolves.toEqual(REFRESHED);

      expect(sendSms).not.toHaveBeenCalled();
      expect(state.session).toEqual({ ...SESSION, mobile: taken });
      expect(api.calls).toEqual([]);
    },
  );

  it.each<[why: string, reply: Reply, message: string]>([
    ["the server is unavailable", UNAVAILABLE, TRY_AGAIN],
    ["the answer names no account", { status: 200, body: {} }, TRY_AGAIN],
    [
      "the answer is for another account",
      { status: 200, body: { _id: "member-2", verified_phone_e164: OTHER } },
      "Your sign-in session expired. Sign in again, then change your phone number.",
    ],
  ])(
    "the read fails because %s > no code is sent, nothing is written, the line shows, and the next tap reads again",
    async (_why, reply, message) => {
      const { flow, sendSms, state } = makeFlow({
        routes: { "/user/profile": [reply] },
      });

      await expect(flow.sendCurrentCode()).resolves.toEqual({
        backTo: null,
        message,
        ok: false,
      });
      expect(sendSms).not.toHaveBeenCalled();
      expect(state.session).toEqual(SESSION);

      await expect(flow.sendCurrentCode()).resolves.toEqual({ ok: true });
      expect(sendSms).toHaveBeenCalledTimes(1);
    },
  );

  it("the session cannot take the account's number > no code is sent, and the flow does not claim a refresh", async () => {
    const { flow, sendSms, store } = makeFlow({
      routes: { "/user/profile": [profileWith(OTHER)] },
    });
    store.updateSessionIfAccessTokenMatches.mockResolvedValueOnce(false);

    await expect(flow.sendCurrentCode()).resolves.toMatchObject({
      message: TRY_AGAIN,
      ok: false,
    });
    expect(sendSms).not.toHaveBeenCalled();
  });

  it("a code already sent to the old number > the refresh drops it, so that code cannot be confirmed afterwards", async () => {
    const { confirmSms, flow } = makeFlow({
      routes: { "/user/profile": [profileWith(CURRENT), profileWith(OTHER)] },
    });
    await flow.sendCurrentCode();
    await expect(flow.sendCurrentCode()).resolves.toEqual(REFRESHED);
    expect(flow.sentTo()).toBe("");

    await expect(flow.confirmCurrentCode("123456")).resolves.toMatchObject({
      message:
        "That code is invalid or expired. Check the code or request a new one.",
    });
    expect(confirmSms).not.toHaveBeenCalled();
  });

  it.each<[code: string, changed: Reply, taken: string | null]>([
    ["CURRENT_PHONE_MISMATCH", profileWith(OTHER), OTHER],
    ["NO_CURRENT_PHONE", { status: 200, body: { _id: "member-1" } }, null],
  ])(
    "%s at the code step, the account's number changed in between > the session takes it, the proof is empty, and the flow says it refreshed",
    async (code, changed, taken) => {
      const { flow, sendSms, state } = makeFlow({
        routes: {
          "/auth/reauth/phone": [
            { status: 201, body: { reauth_proof: "phone-proof-13" } },
            { status: 400, body: { code } },
          ],
          // Unchanged before each code; changed when the second proof is refused.
          "/user/profile": [profileWith(CURRENT), profileWith(CURRENT), changed],
        },
      });
      await flow.sendCurrentCode();
      await flow.confirmCurrentCode("123456"); // the proof is held now
      await flow.sendCurrentCode();

      await expect(flow.confirmCurrentCode("654321")).resolves.toEqual(
        REFRESHED,
      );

      expect(state.session).toEqual({ ...SESSION, mobile: taken });
      await expect(flow.sendNewCode("089 123 4567")).resolves.toMatchObject({
        backTo: "current",
        ok: false,
      });
      expect(sendSms).toHaveBeenCalledTimes(2);
    },
  );
});

describe("change phone flow: steps 2 and 3 (#3665)", () => {
  it("sends the new number's fresh sign-in with the proof, then puts only the new number on the device session", async () => {
    const { api, confirmSms, flow, sendSms, state } = makeFlow({
      routes: { ...proofRoute("phone-proof-4"), "/auth/firebase": [linked] },
    });
    await flow.sendCurrentCode();
    await flow.confirmCurrentCode("123456");

    await expect(flow.sendNewCode("063 412 9852")).resolves.toEqual({
      ok: true,
    });
    expect(sendSms).toHaveBeenLastCalledWith("+66634129852");
    expect(flow.sentTo()).toBe("+66 ••• ••• 9852");
    await expect(flow.finish("654321")).resolves.toEqual({ ok: true });

    expect(confirmSms).toHaveBeenLastCalledWith(
      expect.objectContaining({ verificationId: "vid-2" }),
      "654321",
      { freshSignIn: true },
    );
    expect(api.calls[1]).toEqual({
      authorization: "Bearer backend-jwt",
      body: { idToken: "token-vid-2-654321", reauth_proof: "phone-proof-4" },
      path: "/auth/firebase",
    });
    expect(state.session).toEqual({ ...SESSION, mobile: "+66634129852" });
  });

  it("the new number is checked on the device > no proof, the same number and an invalid one never send a code", async () => {
    const { flow, sendSms } = makeFlow({ routes: proofRoute("phone-proof-5") });

    await expect(flow.sendNewCode("063 412 9852")).resolves.toMatchObject({
      backTo: "current",
      ok: false,
    });
    await flow.sendCurrentCode();
    await flow.confirmCurrentCode("123456");
    await expect(flow.sendNewCode("081 234 6789")).resolves.toEqual({
      backTo: null,
      message: "This is already your phone number. Enter a different one.",
      ok: false,
    });
    await expect(flow.sendNewCode("12345")).resolves.toEqual({
      backTo: null,
      message: "Invalid phone number",
      ok: false,
    });
    expect(sendSms).toHaveBeenCalledTimes(1);
  });

  it("a number another account holds > back to step 2, with the proof kept for the next number", async () => {
    const { api, flow } = makeFlow({
      routes: {
        ...proofRoute("phone-proof-6"),
        "/auth/firebase": [
          {
            status: 409,
            body: {
              message:
                "This phone number is already linked to another account. Use a different number or contact support.",
            },
          },
          linked,
        ],
      },
    });
    await flow.sendCurrentCode();
    await flow.confirmCurrentCode("123456");
    await flow.sendNewCode("089 123 4567");

    await expect(flow.finish("111111")).resolves.toEqual({
      backTo: "newNumber",
      message:
        "This phone number is already linked to another account. Use a different number.",
      ok: false,
    });
    await flow.sendNewCode("063 412 9852");
    await expect(flow.finish("222222")).resolves.toEqual({ ok: true });
    const links = api.calls.filter((call) => call.path === "/auth/firebase");
    expect(links.map((call) => call.body)).toEqual([
      { idToken: "token-vid-2-111111", reauth_proof: "phone-proof-6" },
      { idToken: "token-vid-3-222222", reauth_proof: "phone-proof-6" },
    ]);
  });

  it("a refused proof is dropped > back to step 1, and no code goes to a new number until it is proven again", async () => {
    const { api, flow, sendSms } = makeFlow({
      routes: {
        ...proofRoute("phone-proof-7"),
        "/auth/firebase": [
          { status: 400, body: { code: "CURRENT_PHONE_PROOF_REQUIRED" } },
        ],
      },
    });
    await flow.sendCurrentCode();
    await flow.confirmCurrentCode("123456");
    await flow.sendNewCode("063 412 9852");

    await expect(flow.finish("654321")).resolves.toEqual({
      backTo: "current",
      message:
        "For your security, confirm the code sent to your current number again.",
      ok: false,
    });
    await expect(flow.sendNewCode("063 412 9852")).resolves.toMatchObject({
      backTo: "current",
      ok: false,
    });
    await expect(flow.finish("654321")).resolves.toMatchObject({
      backTo: "current",
      ok: false,
    });
    expect(sendSms).toHaveBeenCalledTimes(2);
    expect(
      api.calls.filter((call) => call.path === "/auth/firebase"),
    ).toHaveLength(1);
  });

  it("a change refused by a failure the server did not decide > the retry sends the same sign-in and proof, and no new code is needed", async () => {
    const { api, confirmSms, flow, sendSms } = makeFlow({
      routes: {
        ...proofRoute("phone-proof-8"),
        "/auth/firebase": [UNAVAILABLE, linked],
      },
    });
    await flow.sendCurrentCode();
    await flow.confirmCurrentCode("123456");
    await flow.sendNewCode("063 412 9852");

    await expect(flow.finish("654321")).resolves.toEqual({
      backTo: null,
      message:
        "We couldn't change your phone number right now. Please try again.",
      ok: false,
    });
    await expect(flow.finish("654321")).resolves.toEqual({ ok: true });
    expect(sendSms).toHaveBeenCalledTimes(2);
    expect(confirmSms).toHaveBeenCalledTimes(2);
    const links = api.calls.filter((call) => call.path === "/auth/firebase");
    expect(links.map((call) => call.body)).toEqual([
      { idToken: "token-vid-2-654321", reauth_proof: "phone-proof-8" },
      { idToken: "token-vid-2-654321", reauth_proof: "phone-proof-8" },
    ]);
  });

  it("a change that landed > ok even when the device session cannot take the new number", async () => {
    const { flow, store } = makeFlow({
      routes: { ...proofRoute("phone-proof-10"), "/auth/firebase": [linked] },
    });
    store.updateSessionIfAccessTokenMatches.mockRejectedValueOnce(
      new Error("store locked"),
    );

    await flow.sendCurrentCode();
    await flow.confirmCurrentCode("123456");
    await flow.sendNewCode("063 412 9852");
    await expect(flow.finish("654321")).resolves.toEqual({ ok: true });
  });
});

describe("change phone flow: the account it started for (#3665)", () => {
  it("a stored session for another account > nothing reaches Firebase or the server", async () => {
    const { api, confirmSms, flow, sendSms } = makeFlow({
      routes: {},
      session: { _id: "member-2", access_token: "other-jwt" },
    });

    await expect(flow.sendCurrentCode()).resolves.toEqual({
      backTo: null,
      message:
        "Your sign-in session expired. Sign in again, then change your phone number.",
      ok: false,
    });
    await expect(flow.confirmCurrentCode("123456")).resolves.toMatchObject({
      ok: false,
    });
    expect(sendSms).not.toHaveBeenCalled();
    expect(confirmSms).not.toHaveBeenCalled();
    expect(api.calls).toEqual([]);
    expect(api.profileReads).toEqual([]);
  });

  it("the session changes after the code is sent > the code is not used and nothing reaches the server", async () => {
    const { api, confirmSms, flow, state } = makeFlow({
      routes: proofRoute("phone-proof-11"),
    });
    await flow.sendCurrentCode();
    state.session = { _id: "member-2", access_token: "other-jwt" };

    await expect(flow.confirmCurrentCode("123456")).resolves.toMatchObject({
      message:
        "Your sign-in session expired. Sign in again, then change your phone number.",
      ok: false,
    });
    expect(confirmSms).not.toHaveBeenCalled();
    expect(api.calls).toEqual([]);
  });

  it("the session changes after step 2 > step 3 reaches neither Firebase nor the server", async () => {
    const { api, confirmSms, flow, state } = makeFlow({
      routes: { ...proofRoute("phone-proof-12"), "/auth/firebase": [linked] },
    });
    await flow.sendCurrentCode();
    await flow.confirmCurrentCode("123456");
    await flow.sendNewCode("063 412 9852");
    state.session = { _id: "member-2", access_token: "other-jwt" };

    await expect(flow.finish("654321")).resolves.toEqual({
      backTo: null,
      message:
        "Your sign-in session expired. Sign in again, then change your phone number.",
      ok: false,
    });
    expect(confirmSms).toHaveBeenCalledTimes(1);
    expect(api.calls.filter((call) => call.path === "/auth/firebase")).toEqual(
      [],
    );
  });
});

describe("change phone: never logs (#3665)", () => {
  const appSrc = resolve(dirname(fileURLToPath(import.meta.url)), "..");

  it("PIN: the change-phone files hold no console call and no error or analytics report", () => {
    for (const file of [
      "auth/phoneLink.ts",
      "screens/guide/profileInfo/phoneChangeFlow.ts",
      "screens/guide/profileInfo/useProfileInfoPhoneChange.ts",
      "screens/guide/profileInfo/ProfileInfoPhoneChangeSheet.tsx",
    ]) {
      const source = readFileSync(resolve(appSrc, file), "utf8");
      expect(source, file).not.toMatch(/\bconsole\./);
      expect(source, file).not.toMatch(
        /captureHandledException|captureException|trackEvent|posthog/i,
      );
    }
  });
});

describe("change phone words (#3665)", () => {
  it("every change-phone refusal reads in Thai and Vietnamese", () => {
    const untranslated = Object.entries(PHONE_CHANGE_ERROR_COPY).filter(
      ([, english]) =>
        translateCopy(english, "th") === english ||
        translateCopy(english, "vi") === english,
    );
    expect(untranslated).toEqual([]);
  });

  it("pins the new Thai and Vietnamese lines (needs native review)", () => {
    const lines: ReadonlyArray<readonly [string, string, string]> = [
      [
        "Step 1 of 3 · Code to your current number",
        "ขั้นที่ 1 จาก 3 · รหัสที่ส่งไปยังหมายเลขปัจจุบัน",
        "Bước 1/3 · Mã gửi đến số hiện tại",
      ],
      [
        "Step 2 of 3 · New phone number",
        "ขั้นที่ 2 จาก 3 · หมายเลขโทรศัพท์ใหม่",
        "Bước 2/3 · Số điện thoại mới",
      ],
      [
        "Step 3 of 3 · Code to your new number",
        "ขั้นที่ 3 จาก 3 · รหัสที่ส่งไปยังหมายเลขใหม่",
        "Bước 3/3 · Mã gửi đến số mới",
      ],
      [
        "We'll send a code to {phone}.",
        "เราจะส่งรหัสไปที่ {phone}",
        "Chúng tôi sẽ gửi mã đến {phone}.",
      ],
      ["New phone number", "หมายเลขโทรศัพท์ใหม่", "Số điện thoại mới"],
      ["Use a different number", "ใช้หมายเลขอื่น", "Dùng số khác"],
      [
        "This is already your phone number. Enter a different one.",
        "นี่คือหมายเลขโทรศัพท์ของคุณอยู่แล้ว โปรดกรอกหมายเลขอื่น",
        "Đây đã là số điện thoại của bạn. Hãy nhập một số khác.",
      ],
      [
        "Your phone number is changed",
        "เปลี่ยนหมายเลขโทรศัพท์แล้ว",
        "Đã đổi số điện thoại",
      ],
      [
        "Your account's phone number was changed since you signed in on this device. This page now shows the current one. Check it, then try again.",
        "หมายเลขโทรศัพท์ของบัญชีคุณมีการเปลี่ยนแปลงหลังจากที่คุณเข้าสู่ระบบบนอุปกรณ์นี้ หน้านี้แสดงหมายเลขปัจจุบันแล้ว โปรดตรวจสอบแล้วลองอีกครั้ง",
        "Số điện thoại của tài khoản bạn đã thay đổi kể từ khi bạn đăng nhập trên thiết bị này. Trang này hiện hiển thị số hiện tại. Hãy kiểm tra rồi thử lại.",
      ],
      [
        "We couldn't change your phone number right now. Please try again.",
        "เราไม่สามารถเปลี่ยนหมายเลขโทรศัพท์ของคุณได้ในขณะนี้ โปรดลองอีกครั้ง",
        "Hiện chúng tôi không thể thay đổi số điện thoại của bạn. Vui lòng thử lại.",
      ],
      [
        "This number is not the verified number on your account. Contact support to change it.",
        "หมายเลขนี้ไม่ใช่หมายเลขที่ยืนยันแล้วในบัญชีของคุณ โปรดติดต่อฝ่ายช่วยเหลือเพื่อเปลี่ยนหมายเลข",
        "Số này không phải là số đã xác minh trên tài khoản của bạn. Hãy liên hệ bộ phận hỗ trợ để đổi số.",
      ],
      [
        "For your security, confirm the code sent to your current number again.",
        "เพื่อความปลอดภัย โปรดยืนยันรหัสที่ส่งไปยังหมายเลขปัจจุบันของคุณอีกครั้ง",
        "Để bảo mật, hãy xác nhận lại mã đã gửi đến số hiện tại của bạn.",
      ],
      [
        "This account has no verified phone number yet. Verify a number instead.",
        "บัญชีนี้ยังไม่มีหมายเลขโทรศัพท์ที่ยืนยันแล้ว โปรดยืนยันหมายเลขแทน",
        "Tài khoản này chưa có số điện thoại đã xác minh. Hãy xác minh một số điện thoại.",
      ],
      [
        "This phone number is already linked to another account. Use a different number.",
        "หมายเลขโทรศัพท์นี้ผูกกับบัญชีอื่นแล้ว โปรดใช้หมายเลขอื่น",
        "Số điện thoại này đã được liên kết với tài khoản khác. Hãy dùng số khác.",
      ],
      [
        "Your sign-in session expired. Sign in again, then change your phone number.",
        "เซสชันการเข้าสู่ระบบหมดอายุ โปรดเข้าสู่ระบบอีกครั้ง แล้วจึงเปลี่ยนหมายเลขโทรศัพท์",
        "Phiên đăng nhập của bạn đã hết hạn. Hãy đăng nhập lại, sau đó đổi số điện thoại.",
      ],
    ];
    for (const [english, thai, vietnamese] of lines) {
      expect(translateCopy(english, "th"), english).toBe(thai);
      expect(translateCopy(english, "vi"), english).toBe(vietnamese);
    }
  });
});
