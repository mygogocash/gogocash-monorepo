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
 * #3670 app s3b: "Confirm it's you" with LINE on the phone apps, through the
 * real flow and the real sheet. The server answers through a fake fetch keyed
 * by path; the proof-only LINE login is a fake that hands back an ID token.
 * The web, and a phone build without LINE's SDK, keep today's support path.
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
import { NativeLineNotConfiguredError } from "@mobile/auth/nativeLineAuth";
import type { MobileSession } from "@mobile/auth/session";
import {
  type AddSignInStepUpFlowDeps,
  createAddSignInStepUpFlow,
} from "@mobile/screens/guide/profileInfo/addSignInStepUpFlow";
import { AddSignInStepUpSheet } from "@mobile/screens/guide/profileInfo/AddSignInStepUpSheet";

type Reply = { status: number; body: unknown };
type Call = { body: Record<string, unknown>; path: string };

const SESSION: MobileSession = { _id: "member-1", access_token: "backend-jwt" };
const ID_TOKEN = "line-header.line-payload.line-signature";
const PROOF: Reply = {
  body: { purpose: "phone_add", reauth_proof: "proof-1" },
  status: 201,
};
/** A phone app whose binary runs LINE's SDK (isNativeLineSignInEnabled). */
const PHONE: StepUpMethodSupportContext = {
  hasEmail: false,
  hasPhone: false,
  miniPayRuntime: false,
  nativeFacebookConfigured: false,
  nativeLineConfigured: true,
  platform: "android",
  purpose: "phone_add",
  restrictedInAppBrowser: false,
  telegramLoginConfigured: false,
  telegramMiniApp: false,
};
const EXPIRED = "That sign-in has expired. Please confirm it's you again.";
const MISMATCH =
  "That sign-in belongs to a different account. Use the one you sign in to GoGoCash with.";
const NOT_AVAILABLE =
  "This way can't confirm it's you right now. Choose another way.";
const TRY_LATER = "We couldn't finish that just now. Please try again.";

/**
 * #3670: LINE attempts a new tap cannot change. Where LINE is the member's
 * only way they end on the support stage; a member with another way sees
 * `words` and keeps the list.
 */
const LINE_DEAD_ENDS: ReadonlyArray<{
  name: string;
  overrides: () => Partial<AddSignInStepUpFlowDeps>;
  replies: readonly Reply[];
  words: string;
}> = [
  {
    name: "LINE sends no ID token (openid not granted)",
    overrides: () => ({
      signInWithLine: vi.fn(async () => ({ idToken: "" })),
    }),
    replies: [],
    words: NOT_AVAILABLE,
  },
  {
    name: "this build cannot run LINE's SDK",
    overrides: () => ({
      signInWithLine: vi.fn(async () => {
        throw new NativeLineNotConfiguredError();
      }),
    }),
    replies: [],
    words: TRY_LATER,
  },
  {
    name: "the server will not take the token (FRESH_SIGN_IN_REQUIRED)",
    overrides: () => ({}),
    replies: [{ body: { code: "FRESH_SIGN_IN_REQUIRED" }, status: 400 }],
    words: EXPIRED,
  },
  {
    name: "LINE answers for another LINE account (SIGN_IN_MISMATCH)",
    overrides: () => ({}),
    replies: [{ body: { code: "SIGN_IN_MISMATCH" }, status: 400 }],
    words: MISMATCH,
  },
];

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

const notUsedHere = async (): Promise<never> => {
  throw new Error("not used in this file");
};

/** A first phone's sheet on a phone app, for a member with no phone yet. */
function renderSheet(options: {
  routes: Record<string, Reply[]>;
  context?: Partial<StepUpMethodSupportContext>;
  email?: string;
  overrides?: Partial<AddSignInStepUpFlowDeps>;
}) {
  const api = fakeApi(options.routes);
  const context: StepUpMethodSupportContext = { ...PHONE, ...options.context };
  const email = options.email ?? "";
  const deps: AddSignInStepUpFlowDeps = {
    accountDataSource: "backend",
    apiUrl: "https://api.test",
    confirmSms: vi.fn(async () => ({ idToken: "phone-token" })),
    email,
    fetchImpl: api.fetchImpl,
    getStore: async () => ({ getSession: async () => SESSION }),
    isMethodSupported: (method) => resolveStepUpMethodSupport(method, context),
    owner: { accessToken: "backend-jwt", accountId: "member-1" },
    phone: "",
    purpose: "phone_add",
    sendSms: vi.fn(async () => ({ confirm: vi.fn() })),
    signInWithEmail: vi.fn(async () => ({ idToken: "pw-token" })),
    signInWithFacebook: vi.fn(async () => ({ idToken: "fb-token" })),
    signInWithLine: vi.fn(async () => ({ idToken: ID_TOKEN })),
    releaseLine: vi.fn(async () => undefined),
    signInWithTelegram: vi.fn(notUsedHere),
    signWithMiniPay: vi.fn(notUsedHere),
    ...options.overrides,
  };
  const onProven = vi.fn();
  render(
    createElement(AddSignInStepUpSheet, {
      actions: {
        email,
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

describe("Confirm it's you with LINE, on the phone apps (#3670 s3b)", () => {
  it("a LINE-only member > Confirm with LINE: one LINE login now, its ID token traded once for the proof", async () => {
    const { api, deps, onProven } = renderSheet({
      routes: {
        "/auth/social-links": [listed("line")],
        "/auth/reauth/add-sign-in": [PROOF],
      },
    });
    await screen.findByTestId("step-up-method-line");
    expect(screen.getByText("Confirm with LINE")).toBeTruthy();
    await press("step-up-method-line");
    await waitFor(() => expect(onProven).toHaveBeenCalledWith("proof-1"));
    expect(onProven).toHaveBeenCalledTimes(1);
    expect(deps.signInWithLine).toHaveBeenCalledTimes(1);
    expect(api.calls).toEqual([
      { body: {}, path: "/auth/social-links" },
      {
        body: { line_id_token: ID_TOKEN, purpose: "phone_add" },
        path: "/auth/reauth/add-sign-in",
      },
    ]);
    // The ID token and the proof are never shown.
    expect(document.body.textContent).not.toContain(ID_TOKEN);
    expect(document.body.textContent).not.toContain("proof-1");
  });

  it.each([502, 503])(
    "PIN: the server answers %i > the try-again words, one LINE login and one request (never sent again), and LINE stays",
    async (status) => {
      const { api, deps, onProven } = renderSheet({
        routes: {
          "/auth/social-links": [listed("line")],
          "/auth/reauth/add-sign-in": [{ body: { message: "down" }, status }],
        },
      });
      await screen.findByTestId("step-up-method-line");
      await press("step-up-method-line");
      expect(await screen.findByText(TRY_LATER)).toBeTruthy();
      expect(screen.getByTestId("step-up-method-line")).toBeTruthy();
      expect(onProven).not.toHaveBeenCalled();
      expect(deps.signInWithLine).toHaveBeenCalledTimes(1);
      expect(
        api.calls.filter((call) => call.path === "/auth/reauth/add-sign-in"),
      ).toHaveLength(1);
    },
  );

  it("PIN: a member who also has the email code > an expired confirmation, then a second tap: a new LINE login, and the proof", async () => {
    const { api, deps, onProven } = renderSheet({
      context: { hasEmail: true },
      email: "somchai@example.com",
      routes: {
        "/auth/social-links": [listed("line", "email_code")],
        "/auth/reauth/add-sign-in": [
          { body: { code: "FRESH_SIGN_IN_REQUIRED" }, status: 400 },
          PROOF,
        ],
      },
    });
    await screen.findByTestId("step-up-method-line");
    await press("step-up-method-line");
    expect(await screen.findByText(EXPIRED)).toBeTruthy();
    await press("step-up-method-line");
    await waitFor(() => expect(onProven).toHaveBeenCalledWith("proof-1"));
    expect(deps.signInWithLine).toHaveBeenCalledTimes(2);
    expect(
      api.calls.filter((call) => call.path === "/auth/reauth/add-sign-in"),
    ).toHaveLength(2);
  });

  it("the server says support > the support path", async () => {
    renderSheet({
      routes: {
        "/auth/social-links": [listed("line")],
        "/auth/reauth/add-sign-in": [
          { body: { code: "SUPPORT_REQUIRED" }, status: 400 },
        ],
      },
    });
    await screen.findByTestId("step-up-method-line");
    await press("step-up-method-line");
    expect(await screen.findByTestId("step-up-support")).toBeTruthy();
  });

  it("LINE no longer counts > the words, and the ways are read again", async () => {
    const { api } = renderSheet({
      routes: {
        "/auth/social-links": [listed("line"), listed("line")],
        "/auth/reauth/add-sign-in": [
          { body: { code: "PROOF_METHOD_NOT_AVAILABLE" }, status: 400 },
        ],
      },
    });
    await screen.findByTestId("step-up-method-line");
    await press("step-up-method-line");
    expect(await screen.findByText(NOT_AVAILABLE)).toBeTruthy();
    await waitFor(() =>
      expect(
        api.calls.filter((call) => call.path === "/auth/social-links"),
      ).toHaveLength(2),
    );
  });

  it("PIN: LINE no longer counts and the server now lists no way > the support stage", async () => {
    const { api } = renderSheet({
      routes: {
        "/auth/social-links": [listed("line"), listed()],
        "/auth/reauth/add-sign-in": [
          { body: { code: "PROOF_METHOD_NOT_AVAILABLE" }, status: 400 },
        ],
      },
    });
    await screen.findByTestId("step-up-method-line");
    await press("step-up-method-line");
    expect(await screen.findByTestId("step-up-support")).toBeTruthy();
    expect(
      api.calls.filter((call) => call.path === "/auth/social-links"),
    ).toHaveLength(2);
  });

  it("the member closes LINE's login > nothing said, nothing sent, LINE stays", async () => {
    const { api, deps, onProven } = renderSheet({
      overrides: {
        signInWithLine: vi.fn(async () => {
          throw Object.assign(new Error("LINE Sign-In was cancelled"), {
            code: "auth/user-cancelled",
          });
        }),
      },
      routes: { "/auth/social-links": [listed("line")] },
    });
    await screen.findByTestId("step-up-method-line");
    await press("step-up-method-line");
    await waitFor(() => expect(deps.signInWithLine).toHaveBeenCalledTimes(1));
    await settle();
    expect(api.calls.map((call) => call.path)).toEqual(["/auth/social-links"]);
    expect(screen.queryByText(TRY_LATER)).toBeNull();
    expect(screen.getByTestId("step-up-method-line")).toBeTruthy();
    expect(onProven).not.toHaveBeenCalled();
  });

  it.each(LINE_DEAD_ENDS)(
    "LINE is the only way and $name > the support stage, as before #4742",
    async ({ overrides, replies }) => {
      const { api, deps, onProven } = renderSheet({
        overrides: overrides(),
        routes: {
          "/auth/social-links": [listed("line")],
          "/auth/reauth/add-sign-in": [...replies],
        },
      });
      await screen.findByTestId("step-up-method-line");
      await press("step-up-method-line");
      expect(await screen.findByTestId("step-up-support")).toBeTruthy();
      expect(screen.queryByTestId("step-up-method-line")).toBeNull();
      expect(deps.signInWithLine).toHaveBeenCalledTimes(1);
      expect(
        api.calls.filter((call) => call.path === "/auth/reauth/add-sign-in"),
      ).toHaveLength(replies.length);
      expect(onProven).not.toHaveBeenCalled();
    },
  );

  it.each(LINE_DEAD_ENDS)(
    "PIN: a member who also has the email code and $name > the words, and both ways stay",
    async ({ overrides, replies, words }) => {
      const { onProven } = renderSheet({
        context: { hasEmail: true },
        email: "somchai@example.com",
        overrides: overrides(),
        routes: {
          "/auth/social-links": [listed("line", "email_code")],
          "/auth/reauth/add-sign-in": [...replies],
        },
      });
      await screen.findByTestId("step-up-method-line");
      await press("step-up-method-line");
      expect(await screen.findByText(words)).toBeTruthy();
      expect(screen.getByTestId("step-up-method-line")).toBeTruthy();
      expect(screen.getByTestId("step-up-method-email_code")).toBeTruthy();
      expect(screen.queryByTestId("step-up-support")).toBeNull();
      expect(onProven).not.toHaveBeenCalled();
    },
  );

  it("LINE's login fails > the try-again words, nothing sent, LINE stays", async () => {
    const { api, onProven } = renderSheet({
      overrides: {
        signInWithLine: vi.fn(async () => {
          throw Object.assign(new Error("Login failed"), {
            code: "LOGIN_FAILED",
          });
        }),
      },
      routes: { "/auth/social-links": [listed("line")] },
    });
    await screen.findByTestId("step-up-method-line");
    await press("step-up-method-line");
    expect(await screen.findByText(TRY_LATER)).toBeTruthy();
    expect(api.calls.map((call) => call.path)).toEqual(["/auth/social-links"]);
    expect(screen.getByTestId("step-up-method-line")).toBeTruthy();
    expect(onProven).not.toHaveBeenCalled();
  });

  it("a member with an email > the code first, then LINE", async () => {
    renderSheet({
      context: { hasEmail: true },
      email: "somchai@example.com",
      routes: { "/auth/social-links": [listed("line", "email_code")] },
    });
    await screen.findByTestId("step-up-method-line");
    expect(
      screen
        .getAllByTestId(/^step-up-method-[a-z_]+$/)
        .map((node) => node.getAttribute("data-testid")),
    ).toEqual(["step-up-method-email_code", "step-up-method-line"]);
  });
});

describe("Where LINE cannot run, the support path stays (#3670 s3b)", () => {
  it("PIN: a phone build without LINE's SDK > a LINE-only member gets the support path", async () => {
    const { deps } = renderSheet({
      context: { nativeLineConfigured: false },
      routes: { "/auth/social-links": [listed("line")] },
    });
    expect(await screen.findByTestId("step-up-support")).toBeTruthy();
    expect(screen.queryByTestId("step-up-method-line")).toBeNull();
    expect(deps.signInWithLine).not.toHaveBeenCalled();
  });

  it("PIN: the web > a LINE-only member gets the support path (LINE on the web is a later slice)", async () => {
    const { deps } = renderSheet({
      context: { platform: "web" },
      routes: { "/auth/social-links": [listed("line")] },
    });
    expect(await screen.findByTestId("step-up-support")).toBeTruthy();
    expect(screen.queryByTestId("step-up-method-line")).toBeNull();
    expect(deps.signInWithLine).not.toHaveBeenCalled();
  });
});
