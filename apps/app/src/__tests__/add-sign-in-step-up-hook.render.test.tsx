import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #4417 and #3670: the page's "Confirm it's you" hook. A proof answers only the
 * request whose sheet is live, a sheet the member closed answers nothing, each
 * opening gets a new key and a new flow, and each flow runs for its own add.
 */

const harness = vi.hoisted(() => ({
  createFlow: vi.fn(),
  recaptchaSend: vi.fn(),
  session: {
    _id: "member-1",
    access_token: "backend-token",
    email: "somchai@example.com",
  },
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/auth/useFirebasePhoneRecaptcha", () => ({
  useFirebasePhoneRecaptcha: () => ({
    recaptchaModal: null,
    sendPhoneOtpWithRecaptcha: harness.recaptchaSend,
  }),
}));
vi.mock("@mobile/components/openExternalUrl", () => ({
  openExternalUrl: vi.fn(),
}));
vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api.test",
  }),
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => harness.session,
}));
vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => null,
}));
vi.mock("@mobile/auth/firebaseSocialLinkAuth", () => ({
  requestFirebaseSocialLinkToken: vi.fn(async () => "google-id-token"),
}));
vi.mock("@mobile/screens/guide/profileInfo/addSignInStepUpFlow", () => ({
  createAddSignInStepUpFlow: harness.createFlow,
}));
// #3670 s3b: this device's platform and LINE's SDK, as the hook reads them.
// The platform stays "web" (the render default) unless a test switches it.
const device = vi.hoisted(() => ({
  OS: "web" as "android" | "ios" | "web",
  nativeLine: false,
  requestNativeLineIdToken: vi.fn(),
  logoutNativeLineAfterProof: vi.fn(async (_proof?: unknown) => undefined),
}));
vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    get Platform() {
      return { ...actual.Platform, OS: device.OS };
    },
  };
});
vi.mock("@mobile/auth/nativeLineAuth", () => ({
  isNativeLineSignInEnabled: () => device.nativeLine,
  requestNativeLineIdToken: device.requestNativeLineIdToken,
  logoutNativeLineAfterProof: device.logoutNativeLineAfterProof,
}));

import type { StepUpProofRequest } from "@mobile/auth/addSignInProof";
import type {
  AddSignInStepUpFlow,
  AddSignInStepUpFlowDeps,
  StepUpMethods,
  StepUpOutcome,
} from "@mobile/screens/guide/profileInfo/addSignInStepUpFlow";
import { useAddSignInStepUp } from "@mobile/screens/guide/profileInfo/useAddSignInStepUp";
import { holdAnimationCallbacks } from "@mobile/test-support/reanimatedStub";

const PROOF = "proof-secret-1";
const LINK: StepUpProofRequest = {
  again: false,
  purpose: "social_link",
  support: false,
};
const proven = async (): Promise<StepUpOutcome> => ({ ok: true, proof: PROOF });
const sent = async (): Promise<StepUpOutcome> => ({ ok: true });

function flowWith(
  methods: StepUpMethods,
  overrides: Partial<AddSignInStepUpFlow> = {},
): AddSignInStepUpFlow {
  return {
    confirmWithEmailCode: vi.fn(proven),
    confirmWithFacebook: vi.fn(proven),
    confirmWithLine: vi.fn(proven),
    confirmWithMiniPay: vi.fn(proven),
    confirmWithPassword: vi.fn(proven),
    confirmWithPhoneCode: vi.fn(proven),
    confirmWithTelegram: vi.fn(proven),
    loadMethods: vi.fn(async () => methods),
    sendEmailCode: vi.fn(sent),
    sendPhoneCode: vi.fn(sent),
    ...overrides,
  };
}

/** A result the test settles by hand, while the sheet's step is still running. */
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

type PageHook = Pick<ReturnType<typeof useAddSignInStepUp>, "requestProof">;

/** Renders the hook and its sheet the way a page does. */
function renderPage(): PageHook {
  const page = {} as PageHook;
  function Page() {
    const { requestProof, sheet } = useAddSignInStepUp();
    page.requestProof = requestProof;
    return sheet;
  }
  render(createElement(Page));
  return page;
}

async function settle() {
  await act(async () => {});
}

/**
 * Asks for a proof as a page does. The box holds the answer, so awaiting this
 * call does not wait for the answer itself.
 */
async function ask(page: PageHook, request: StepUpProofRequest) {
  const box: { answer: Promise<string | null> | null } = { answer: null };
  await act(async () => {
    box.answer = page.requestProof(request);
  });
  await settle();
  return box as { answer: Promise<string | null> };
}

/** Settle first: a react-native-web button reads `disabled` from a passive effect (#2219). */
async function press(testID: string) {
  await settle();
  await act(async () => {
    fireEvent.click(screen.getByTestId(testID));
  });
}
function type(testID: string, value: string) {
  fireEvent.change(screen.getByTestId(testID), { target: { value } });
}
async function closeSheet() {
  await settle();
  await act(async () => {
    fireEvent.click(screen.getByLabelText("Close"));
  });
}

describe("useAddSignInStepUp (#4417)", () => {
  beforeEach(() => {
    harness.createFlow.mockReset();
  });

  it("PIN: an email link's sheet > its flow is made for email_password_link", async () => {
    harness.createFlow.mockImplementation(() =>
      flowWith({ kind: "methods", methods: ["password"] }),
    );
    const page = renderPage();
    await ask(page, { ...LINK, purpose: "email_password_link" });
    expect(harness.createFlow).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: "email_password_link" }),
    );
  });

  it("F1a: a sheet the member closed > its proof never answers a later add", async () => {
    const check = deferred<StepUpOutcome>();
    harness.createFlow
      .mockReturnValueOnce(
        flowWith(
          { kind: "methods", methods: ["password"] },
          { confirmWithPassword: vi.fn(() => check.promise) },
        ),
      )
      .mockReturnValueOnce(
        flowWith({ kind: "methods", methods: ["password"] }),
      );
    const page = renderPage();
    const first = await ask(page, LINK);
    await press("step-up-method-password");
    type("step-up-password", "secret12");
    await press("step-up-password-confirm");
    await closeSheet();
    expect(await first.answer).toBeNull();
    const second = await ask(page, { ...LINK, again: true });
    let answered = false;
    void second.answer.then(() => {
      answered = true;
    });
    await act(async () => {
      check.resolve({ ok: true, proof: PROOF });
    });
    await settle();
    expect(answered).toBe(false);
    expect(screen.getByTestId("step-up-sheet")).toBeTruthy();
  });

  it("F1b: a second request > closes the first, and the first's proof never answers it", async () => {
    const check = deferred<StepUpOutcome>();
    harness.createFlow
      .mockReturnValueOnce(
        flowWith(
          { kind: "methods", methods: ["password"] },
          { confirmWithPassword: vi.fn(() => check.promise) },
        ),
      )
      .mockReturnValueOnce(
        flowWith({ kind: "methods", methods: ["password"] }),
      );
    const page = renderPage();
    const first = await ask(page, LINK);
    await press("step-up-method-password");
    type("step-up-password", "secret12");
    await press("step-up-password-confirm");
    const second = await ask(page, { ...LINK, again: true });
    expect(await first.answer).toBeNull();
    let answered = false;
    void second.answer.then(() => {
      answered = true;
    });
    await act(async () => {
      check.resolve({ ok: true, proof: PROOF });
    });
    await settle();
    expect(answered).toBe(false);
    expect(screen.getByTestId("step-up-method-password")).toBeTruthy();
  });

  it("F2: an again request during the close slide > a fresh sheet, with no password carried over", async () => {
    harness.createFlow
      .mockReturnValueOnce(flowWith({ kind: "methods", methods: ["password"] }))
      .mockReturnValueOnce(
        flowWith({ kind: "methods", methods: ["password"] }),
      );
    const page = renderPage();
    await ask(page, LINK);
    await press("step-up-method-password");
    type("step-up-password", "old-secret");
    // The first sheet's slide-out is still in flight when the next request comes.
    const finishSlide = holdAnimationCallbacks();
    await closeSheet();
    await ask(page, { ...LINK, again: true });
    expect(screen.queryByTestId("step-up-password")).toBeNull();
    expect(screen.getByTestId("step-up-method-password")).toBeTruthy();
    expect(harness.createFlow).toHaveBeenCalledTimes(2);
    finishSlide();
  });

  it("F2: an again request during the close slide > a fresh sheet, with no email code carried over", async () => {
    harness.createFlow
      .mockReturnValueOnce(
        flowWith({ kind: "methods", methods: ["email_code"] }),
      )
      .mockReturnValueOnce(
        flowWith({ kind: "methods", methods: ["email_code"] }),
      );
    const page = renderPage();
    await ask(page, LINK);
    await press("step-up-method-email_code");
    type("step-up-email-code", "123456");
    const finishSlide = holdAnimationCallbacks();
    await closeSheet();
    await ask(page, { ...LINK, again: true });
    expect(screen.queryByTestId("step-up-email-code")).toBeNull();
    expect(screen.getByTestId("step-up-method-email_code")).toBeTruthy();
    finishSlide();
  });
});

describe("useAddSignInStepUp: a first phone, and a page that goes (#3670)", () => {
  beforeEach(() => {
    harness.createFlow.mockReset();
  });

  it("PIN: a first phone's sheet > its flow is made for phone_add", async () => {
    harness.createFlow.mockImplementation(() =>
      flowWith({ kind: "methods", methods: ["password", "email_code"] }),
    );
    const page = renderPage();
    await ask(page, { ...LINK, purpose: "phone_add" });
    expect(harness.createFlow).toHaveBeenCalledTimes(1);
    expect(harness.createFlow).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: "phone_add" }),
    );
  });

  it("PIN: the page goes while the sheet is open > the add's request answers null", async () => {
    harness.createFlow.mockImplementation(() =>
      flowWith({ kind: "methods", methods: ["password"] }),
    );
    const page = {} as PageHook;
    function Page() {
      const { requestProof, sheet } = useAddSignInStepUp();
      page.requestProof = requestProof;
      return sheet;
    }
    const view = render(createElement(Page));
    const pending = await ask(page, { ...LINK, purpose: "phone_add" });
    expect(screen.getByTestId("step-up-sheet")).toBeTruthy();
    view.unmount();
    await settle();
    await expect(pending.answer).resolves.toBeNull();
  });
});

describe("useAddSignInStepUp: the Telegram and MiniPay ways on this device (#3670 s3a)", () => {
  const pageGlobals = window as unknown as {
    ethereum?: unknown;
    Telegram?: unknown;
  };

  beforeEach(() => {
    harness.createFlow.mockReset();
    harness.createFlow.mockImplementation(() =>
      flowWith({ kind: "methods", methods: ["password"] }),
    );
    vi.stubEnv("EXPO_PUBLIC_TELEGRAM_BOT_ID", "8471948428");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    delete pageGlobals.ethereum;
    delete pageGlobals.Telegram;
  });

  async function depsForAFirstPhone(): Promise<AddSignInStepUpFlowDeps> {
    const page = renderPage();
    await ask(page, { ...LINK, purpose: "phone_add" });
    expect(harness.createFlow).toHaveBeenCalledTimes(1);
    return harness.createFlow.mock.calls[0]?.[0] as AddSignInStepUpFlowDeps;
  }

  it("a web browser > Telegram runs here, and MiniPay only once MiniPay's wallet is on the page", async () => {
    const deps = await depsForAFirstPhone();
    expect(deps.isMethodSupported("telegram")).toBe(true);
    expect(deps.isMethodSupported("minipay")).toBe(false);
    pageGlobals.ethereum = { isMiniPay: true, request: vi.fn() };
    expect(deps.isMethodSupported("minipay")).toBe(true);
  });

  it("inside Telegram's Mini App > Telegram does not run here", async () => {
    pageGlobals.Telegram = {
      WebApp: { initData: "query_id=1&auth_date=1&hash=x" },
    };
    const deps = await depsForAFirstPhone();
    expect(deps.isMethodSupported("telegram")).toBe(false);
  });

  it("the Telegram pop-up opens with the numeric bot id, as sign-in's does", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    try {
      const deps = await depsForAFirstPhone();
      await expect(deps.signInWithTelegram()).rejects.toMatchObject({
        code: "auth/popup-blocked",
      });
      expect(open).toHaveBeenCalledTimes(1);
      expect(String(open.mock.calls[0]?.[0])).toContain(
        "https://oauth.telegram.org/auth?bot_id=8471948428",
      );
    } finally {
      open.mockRestore();
    }
  });
});

describe("useAddSignInStepUp: a Telegram link opens Telegram again in the member's tap (#4417 s3d)", () => {
  type TelegramPage = Pick<
    ReturnType<typeof useAddSignInStepUp>,
    "requestProof" | "requestTelegramAgain"
  >;

  beforeEach(() => {
    harness.createFlow.mockReset();
    harness.createFlow.mockImplementation(() =>
      flowWith({ kind: "methods", methods: ["password"] }),
    );
    vi.stubEnv("EXPO_PUBLIC_TELEGRAM_BOT_ID", "8471948428");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function renderTelegramPage() {
    const page = {} as TelegramPage;
    function Page() {
      const { requestProof, requestTelegramAgain, sheet } =
        useAddSignInStepUp();
      page.requestProof = requestProof;
      page.requestTelegramAgain = requestTelegramAgain;
      return sheet;
    }
    const view = render(createElement(Page));
    return { page, view };
  }

  /** Opens the step as the link does; `settled` turns true once it answers. */
  async function askTelegramAgain(page: TelegramPage) {
    const box = { answer: null as Promise<unknown> | null, settled: false };
    await act(async () => {
      box.answer = page.requestTelegramAgain();
      box.answer.then(
        () => {
          box.settled = true;
        },
        () => {
          box.settled = true;
        },
      );
    });
    await settle();
    return box as { answer: Promise<unknown>; settled: boolean };
  }

  it("its button opens Telegram's pop-up inside the tap, with the numeric bot id", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    try {
      const { page } = renderTelegramPage();
      const pending = await askTelegramAgain(page);
      expect(screen.getByTestId("step-up-telegram-again-sheet")).toBeTruthy();
      expect(open).not.toHaveBeenCalled();
      await settle();
      let openedInTap = false;
      await act(async () => {
        fireEvent.click(screen.getByTestId("step-up-telegram-again-continue"));
        openedInTap = open.mock.calls.length === 1;
      });
      expect(openedInTap).toBe(true);
      expect(String(open.mock.calls[0]?.[0])).toContain(
        "https://oauth.telegram.org/auth?bot_id=8471948428",
      );
      // The blocked pop-up reaches the link, which shows the in-app browser words.
      await expect(pending.answer).rejects.toMatchObject({
        code: "auth/popup-blocked",
      });
      // The tap answers the step, so its sheet goes away with the answer.
      expect(screen.queryByTestId("step-up-telegram-again-sheet")).toBeNull();
    } finally {
      open.mockRestore();
    }
  });

  it("a second tap in the same moment > Telegram opens once", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    try {
      const { page } = renderTelegramPage();
      const pending = await askTelegramAgain(page);
      await settle();
      const button = screen.getByTestId("step-up-telegram-again-continue");
      await act(async () => {
        fireEvent.click(button);
        fireEvent.click(button);
      });
      expect(open).toHaveBeenCalledTimes(1);
      await expect(pending.answer).rejects.toMatchObject({
        code: "auth/popup-blocked",
      });
    } finally {
      open.mockRestore();
    }
  });

  it("the member closes the step > it answers null, and Telegram never opens", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    try {
      const { page } = renderTelegramPage();
      const pending = await askTelegramAgain(page);
      await closeSheet();
      expect(pending.settled).toBe(true);
      expect(await pending.answer).toBeNull();
      expect(open).not.toHaveBeenCalled();
      // Closing the step takes its sheet away as well.
      expect(screen.queryByTestId("step-up-telegram-again-sheet")).toBeNull();
    } finally {
      open.mockRestore();
    }
  });

  it("a step 1 request while the step is open > the step answers null, and step 1 shows", async () => {
    const { page } = renderTelegramPage();
    const pending = await askTelegramAgain(page);
    await ask(page, LINK);
    expect(pending.settled).toBe(true);
    expect(await pending.answer).toBeNull();
    expect(screen.getByTestId("step-up-sheet")).toBeTruthy();
    expect(screen.queryByTestId("step-up-telegram-again-sheet")).toBeNull();
  });

  it("the page goes while the step is open > it answers null", async () => {
    const { page, view } = renderTelegramPage();
    const pending = await askTelegramAgain(page);
    view.unmount();
    await settle();
    expect(pending.settled).toBe(true);
    expect(await pending.answer).toBeNull();
  });
});

describe("useAddSignInStepUp: LINE on the phone apps (#3670 s3b)", () => {
  beforeEach(() => {
    device.OS = "android";
    harness.createFlow.mockReset();
    harness.createFlow.mockImplementation(() =>
      flowWith({ kind: "methods", methods: ["password"] }),
    );
    device.requestNativeLineIdToken.mockReset();
    device.logoutNativeLineAfterProof.mockClear();
  });

  afterEach(() => {
    device.OS = "web";
    device.nativeLine = false;
  });

  async function depsForAFirstPhone(): Promise<AddSignInStepUpFlowDeps> {
    const page = renderPage();
    await ask(page, { ...LINK, purpose: "phone_add" });
    expect(harness.createFlow).toHaveBeenCalledTimes(1);
    return harness.createFlow.mock.calls[0]?.[0] as AddSignInStepUpFlowDeps;
  }

  it("a phone with LINE's SDK > LINE runs here; a phone without it, or the web, does not", async () => {
    const deps = await depsForAFirstPhone();
    device.nativeLine = true;
    device.OS = "android";
    expect(deps.isMethodSupported("line")).toBe(true);
    device.OS = "ios";
    expect(deps.isMethodSupported("line")).toBe(true);
    device.nativeLine = false;
    expect(deps.isMethodSupported("line")).toBe(false);
    device.nativeLine = true;
    device.OS = "web";
    expect(deps.isMethodSupported("line")).toBe(false);
  });

  it("Confirm with LINE runs the proof-only LINE login and hands back only its ID token", async () => {
    device.requestNativeLineIdToken.mockResolvedValue("line-id-token");
    const deps = await depsForAFirstPhone();
    await expect(deps.signInWithLine()).resolves.toEqual({
      idToken: "line-id-token",
    });
    expect(device.requestNativeLineIdToken).toHaveBeenCalledTimes(1);
  });

  it("#3670: after the proof request, releaseLine logs LINE's own session out through nativeLineAuth", async () => {
    device.requestNativeLineIdToken.mockResolvedValue("line-id-token");
    const deps = await depsForAFirstPhone();
    await deps.signInWithLine();
    await expect(deps.releaseLine()).resolves.toBeUndefined();
    expect(device.logoutNativeLineAfterProof).toHaveBeenCalledTimes(1);
  });

  it("F3 (#3670 review): the release is bound to the LINE login its own sign-in began", async () => {
    device.requestNativeLineIdToken.mockResolvedValue("line-id-token");
    const deps = await depsForAFirstPhone();
    await deps.signInWithLine();
    await deps.releaseLine();
    const proof = device.requestNativeLineIdToken.mock.results[0]?.value;
    expect(device.logoutNativeLineAfterProof.mock.calls[0]?.[0]).toBe(proof);
  });
});
