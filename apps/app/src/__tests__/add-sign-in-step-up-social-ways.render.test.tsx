import { createElement } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #3670 app s3a: "Confirm it's you" for a member whose main login is Telegram
 * or a MiniPay wallet, through the real flow and the real sheet. The server
 * answers through a fake fetch keyed by path; Telegram's pop-up and MiniPay's
 * wallet are fakes. A LINE-only member keeps the support path until LINE's
 * slice.
 */

const recaptcha = vi.hoisted(() => ({ send: vi.fn() }));
const external = vi.hoisted(() => ({ open: vi.fn() }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/auth/useFirebasePhoneRecaptcha", () => ({
  useFirebasePhoneRecaptcha: () => ({
    recaptchaModal: null,
    sendPhoneOtpWithRecaptcha: recaptcha.send,
  }),
}));
vi.mock("@mobile/components/openExternalUrl", () => ({
  openExternalUrl: external.open,
}));

import {
  resolveStepUpMethodSupport,
  type StepUpMethodSupportContext,
} from "@mobile/auth/addSignInProof";
import type { MobileSession } from "@mobile/auth/session";
import type { TelegramAuthPayload } from "@mobile/auth/telegramLogin";
import {
  type AddSignInStepUpFlowDeps,
  createAddSignInStepUpFlow,
} from "@mobile/screens/guide/profileInfo/addSignInStepUpFlow";
import { AddSignInStepUpSheet } from "@mobile/screens/guide/profileInfo/AddSignInStepUpSheet";

type Reply = { status: number; body: unknown };
type Call = { body: Record<string, unknown>; path: string };

const SESSION: MobileSession = { _id: "member-1", access_token: "backend-jwt" };
const TELEGRAM: TelegramAuthPayload = {
  auth_date: 1_761_800_000,
  first_name: "Somchai",
  hash: "ab".repeat(32),
  id: 424242,
  username: "somchai_tg",
};
const NONCE = "0123456789abcdef0123456789abcdef";
const SIGNED = {
  message: `app.gogocash.co wants you to sign in with your Ethereum account:\n0x${"a".repeat(40)}\n\nConfirm it's you on GoGoCash.\n\nURI: https://app.gogocash.co\nVersion: 1\nChain ID: 42220\nNonce: ${NONCE}\nIssued At: 2026-10-30T03:00:00.000Z`,
  signature: `0x${"1".repeat(130)}`,
};
const PROOF: Reply = {
  body: { purpose: "phone_add", reauth_proof: "proof-1" },
  status: 201,
};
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
const EXPIRED = "That sign-in has expired. Please confirm it's you again.";
const MISMATCH =
  "That sign-in belongs to a different account. Use the one you sign in to GoGoCash with.";
const NOT_AVAILABLE =
  "This way can't confirm it's you right now. Choose another way.";
const TRY_LATER = "We couldn't finish that just now. Please try again.";
const TELEGRAM_ELSEWHERE =
  "To confirm it's you with Telegram, open GoGoCash in your web browser.";
const MINIPAY_ELSEWHERE =
  "To confirm it's you with MiniPay, open GoGoCash in MiniPay.";

const listed = (...methods: string[]): Reply => ({
  body: { step_up_methods: methods },
  status: 200,
});

function fakeApi(routes: Record<string, Reply[]>) {
  const calls: Call[] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    calls.push({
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
  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch };
}

/** A first phone's sheet, for a member with no email and no phone on this device. */
function renderSheet(options: {
  routes: Record<string, Reply[]>;
  context?: Partial<StepUpMethodSupportContext>;
  overrides?: Partial<AddSignInStepUpFlowDeps>;
}) {
  const api = fakeApi(options.routes);
  const context: StepUpMethodSupportContext = { ...WEB, ...options.context };
  const deps: AddSignInStepUpFlowDeps = {
    accountDataSource: "backend",
    apiUrl: "https://api.test",
    confirmSms: vi.fn(async () => ({ idToken: "phone-token" })),
    email: "",
    fetchImpl: api.fetchImpl,
    getStore: async () => ({ getSession: async () => SESSION }),
    isMethodSupported: (method) => resolveStepUpMethodSupport(method, context),
    owner: { accessToken: "backend-jwt", accountId: "member-1" },
    phone: "",
    purpose: "phone_add",
    sendSms: vi.fn(async () => ({ confirm: vi.fn() })),
    signInWithEmail: vi.fn(async () => ({ idToken: "pw-token" })),
    signInWithFacebook: vi.fn(async () => ({ idToken: "fb-token" })),
    signInWithLine: vi.fn(async () => ({ idToken: "line-id-token" })),
    releaseLine: vi.fn(async () => undefined),
    signInWithTelegram: vi.fn(async () => TELEGRAM),
    signWithMiniPay: vi.fn(async () => SIGNED),
    ...options.overrides,
  };
  const onProven = vi.fn();
  render(
    createElement(AddSignInStepUpSheet, {
      actions: {
        email: "",
        phone: "",
        start: () => createAddSignInStepUpFlow(deps),
      },
      onClose: vi.fn(),
      onProven,
      request: { again: false, purpose: "phone_add", support: false },
    }),
  );
  return { api, deps, onProven };
}

/** Settle first: a react-native-web button reads `disabled` from a passive effect (#2219). */
async function settle() {
  await act(async () => {});
}
async function press(testID: string) {
  await settle();
  await act(async () => {
    fireEvent.click(screen.getByTestId(testID));
  });
}

beforeEach(() => {
  external.open.mockClear();
});

describe("Confirm it's you with Telegram, in a web browser (#3670 s3a)", () => {
  it("a Telegram-only member > Confirm with Telegram: a confirmation made now, traded once for the proof", async () => {
    const { api, deps, onProven } = renderSheet({
      routes: {
        "/auth/social-links": [listed("telegram")],
        "/auth/reauth/add-sign-in": [PROOF],
      },
    });
    await screen.findByTestId("step-up-method-telegram");
    expect(screen.getByText("Confirm with Telegram")).toBeTruthy();
    await press("step-up-method-telegram");
    await waitFor(() => expect(onProven).toHaveBeenCalledWith("proof-1"));
    expect(onProven).toHaveBeenCalledTimes(1);
    expect(deps.signInWithTelegram).toHaveBeenCalledTimes(1);
    expect(api.calls).toEqual([
      { body: {}, path: "/auth/social-links" },
      {
        body: { purpose: "phone_add", telegram: TELEGRAM },
        path: "/auth/reauth/add-sign-in",
      },
    ]);
    // The signed result and the proof are never shown.
    expect(document.body.textContent).not.toContain(TELEGRAM.hash);
    expect(document.body.textContent).not.toContain("proof-1");
  });

  it.each([
    [400, "FRESH_SIGN_IN_REQUIRED", EXPIRED],
    [400, "SIGN_IN_MISMATCH", MISMATCH],
    [503, "", TRY_LATER],
  ])(
    "the server answers %i %s > its words, and Telegram stays there to try again",
    async (status, code, words) => {
      const { onProven } = renderSheet({
        routes: {
          "/auth/social-links": [listed("telegram")],
          "/auth/reauth/add-sign-in": [
            {
              body: code ? { code, message: "words" } : { message: "down" },
              status,
            },
          ],
        },
      });
      await screen.findByTestId("step-up-method-telegram");
      await press("step-up-method-telegram");
      expect(await screen.findByText(words)).toBeTruthy();
      expect(screen.getByTestId("step-up-method-telegram")).toBeTruthy();
      expect(onProven).not.toHaveBeenCalled();
    },
  );

  it("the server says support > the support path", async () => {
    renderSheet({
      routes: {
        "/auth/social-links": [listed("telegram")],
        "/auth/reauth/add-sign-in": [
          { body: { code: "SUPPORT_REQUIRED" }, status: 400 },
        ],
      },
    });
    await screen.findByTestId("step-up-method-telegram");
    await press("step-up-method-telegram");
    expect(await screen.findByTestId("step-up-support")).toBeTruthy();
  });

  it("the member closes Telegram's window > nothing said, nothing sent", async () => {
    const { api, deps, onProven } = renderSheet({
      overrides: {
        signInWithTelegram: vi.fn(async () => {
          throw Object.assign(new Error("Popup closed"), {
            code: "auth/popup-closed-by-user",
          });
        }),
      },
      routes: { "/auth/social-links": [listed("telegram")] },
    });
    await screen.findByTestId("step-up-method-telegram");
    await press("step-up-method-telegram");
    await waitFor(() =>
      expect(deps.signInWithTelegram).toHaveBeenCalledTimes(1),
    );
    await settle();
    expect(api.calls.map((call) => call.path)).toEqual(["/auth/social-links"]);
    expect(screen.queryByText(TRY_LATER)).toBeNull();
    expect(screen.getByTestId("step-up-method-telegram")).toBeTruthy();
    expect(onProven).not.toHaveBeenCalled();
  });

  it("inside Telegram's Mini App > where Telegram works, and the support path", async () => {
    renderSheet({
      context: { telegramMiniApp: true },
      routes: { "/auth/social-links": [listed("telegram")] },
    });
    expect(await screen.findByText(TELEGRAM_ELSEWHERE)).toBeTruthy();
    expect(screen.queryByTestId("step-up-method-telegram")).toBeNull();
    await press("step-up-not-here-support");
    expect(external.open).toHaveBeenCalledWith("https://lin.ee/7om5sAr");
  });
});

describe("Confirm it's you with MiniPay, inside MiniPay (#3670 s3a)", () => {
  it("a MiniPay-only member > Confirm with MiniPay: the proof nonce, one signature over it, the proof", async () => {
    const { api, deps, onProven } = renderSheet({
      context: { miniPayRuntime: true },
      routes: {
        "/auth/social-links": [listed("minipay")],
        "/auth/reauth/minipay-nonce": [{ body: { nonce: NONCE }, status: 201 }],
        "/auth/reauth/add-sign-in": [PROOF],
      },
    });
    await screen.findByTestId("step-up-method-minipay");
    expect(screen.getByText("Confirm with MiniPay")).toBeTruthy();
    await press("step-up-method-minipay");
    await waitFor(() => expect(onProven).toHaveBeenCalledWith("proof-1"));
    expect(deps.signWithMiniPay).toHaveBeenCalledWith(NONCE);
    expect(api.calls).toEqual([
      { body: {}, path: "/auth/social-links" },
      { body: { purpose: "phone_add" }, path: "/auth/reauth/minipay-nonce" },
      {
        body: { minipay: SIGNED, purpose: "phone_add" },
        path: "/auth/reauth/add-sign-in",
      },
    ]);
    expect(document.body.textContent).not.toContain(SIGNED.signature);
  });

  it("the member declines in MiniPay > nothing said, no proof asked for", async () => {
    const { api, deps, onProven } = renderSheet({
      context: { miniPayRuntime: true },
      overrides: {
        signWithMiniPay: vi.fn(async () => {
          throw Object.assign(new Error("User rejected the request."), {
            code: 4001,
          });
        }),
      },
      routes: {
        "/auth/social-links": [listed("minipay")],
        "/auth/reauth/minipay-nonce": [{ body: { nonce: NONCE }, status: 201 }],
      },
    });
    await screen.findByTestId("step-up-method-minipay");
    await press("step-up-method-minipay");
    await waitFor(() => expect(deps.signWithMiniPay).toHaveBeenCalledTimes(1));
    await settle();
    expect(api.calls.map((call) => call.path)).toEqual([
      "/auth/social-links",
      "/auth/reauth/minipay-nonce",
    ]);
    expect(screen.queryByText(TRY_LATER)).toBeNull();
    expect(screen.getByTestId("step-up-method-minipay")).toBeTruthy();
    expect(onProven).not.toHaveBeenCalled();
  });

  it("the nonce is refused because MiniPay no longer counts > the words, and the ways are read again", async () => {
    const { api } = renderSheet({
      context: { miniPayRuntime: true },
      routes: {
        "/auth/social-links": [listed("minipay"), listed("minipay")],
        "/auth/reauth/minipay-nonce": [
          { body: { code: "PROOF_METHOD_NOT_AVAILABLE" }, status: 400 },
        ],
      },
    });
    await screen.findByTestId("step-up-method-minipay");
    await press("step-up-method-minipay");
    expect(await screen.findByText(NOT_AVAILABLE)).toBeTruthy();
    await waitFor(() =>
      expect(
        api.calls.filter((call) => call.path === "/auth/social-links"),
      ).toHaveLength(2),
    );
  });

  it("a signature over an expired nonce > the words, and MiniPay stays there", async () => {
    renderSheet({
      context: { miniPayRuntime: true },
      routes: {
        "/auth/social-links": [listed("minipay")],
        "/auth/reauth/minipay-nonce": [{ body: { nonce: NONCE }, status: 201 }],
        "/auth/reauth/add-sign-in": [
          { body: { code: "FRESH_SIGN_IN_REQUIRED" }, status: 400 },
        ],
      },
    });
    await screen.findByTestId("step-up-method-minipay");
    await press("step-up-method-minipay");
    expect(await screen.findByText(EXPIRED)).toBeTruthy();
    expect(screen.getByTestId("step-up-method-minipay")).toBeTruthy();
  });

  it("outside MiniPay > where MiniPay works, and the support path", async () => {
    renderSheet({ routes: { "/auth/social-links": [listed("minipay")] } });
    expect(await screen.findByText(MINIPAY_ELSEWHERE)).toBeTruthy();
    expect(screen.getByTestId("step-up-not-here-support")).toBeTruthy();
  });
});

describe("LINE until its own slice (#3670 s3a)", () => {
  it("PIN: a LINE-only member > the support path", async () => {
    renderSheet({ routes: { "/auth/social-links": [listed("line")] } });
    expect(await screen.findByTestId("step-up-support")).toBeTruthy();
    expect(screen.queryByTestId("step-up-method-line")).toBeNull();
  });
});
