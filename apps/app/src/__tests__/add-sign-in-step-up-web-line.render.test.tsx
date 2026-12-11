import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #3670 s3c-1b Part 2: web "Confirm it's you with LINE" in the real
 * `useAddSignInStepUp` hook + `AddSignInStepUpSheet` + `addSignInStepUpFlow`.
 */

const mocks = vi.hoisted(() => ({
  beginLineProofConfirm: vi.fn(),
  isLineProofConfigured: vi.fn<() => boolean>(() => true),
  isWebLineProofOrigin: vi.fn<(...args: unknown[]) => boolean>(() => true),
  openUrlInExternalBrowser: vi.fn<(...args: unknown[]) => Promise<boolean>>(
    async () => true,
  ),
  openExternalUrl: vi.fn(),
  recaptchaSend: vi.fn(),
  session: { _id: "member-1", access_token: "backend-jwt" } as {
    _id: string;
    access_token: string;
  } | null,
  storedSession: { _id: "member-1", access_token: "backend-jwt" } as {
    _id: string;
    access_token: string;
  } | null,
  fetchImpl: vi.fn(),
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/auth/useFirebasePhoneRecaptcha", () => ({
  useFirebasePhoneRecaptcha: () => ({
    recaptchaModal: null,
    sendPhoneOtpWithRecaptcha: mocks.recaptchaSend,
  }),
}));
vi.mock("@mobile/components/openExternalUrl", () => ({
  openExternalUrl: mocks.openExternalUrl,
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => mocks.session,
}));
vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({
    getSession: async () => mocks.storedSession,
  }),
}));
vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend" as const,
    apiUrl: "https://api.test",
  }),
}));
vi.mock("@mobile/auth/lineLogin", async () => {
  const actual = await vi.importActual<typeof import("@mobile/auth/lineLogin")>(
    "@mobile/auth/lineLogin",
  );
  return {
    ...actual,
    isLineProofConfigured: () => mocks.isLineProofConfigured(),
  };
});
vi.mock("@mobile/auth/lineProofFlow", async () => {
  const actual = await vi.importActual<
    typeof import("@mobile/auth/lineProofFlow")
  >("@mobile/auth/lineProofFlow");
  return {
    ...actual,
    beginLineProofConfirm: (...args: unknown[]) =>
      mocks.beginLineProofConfirm(...args),
    isWebLineProofOrigin: (...args: unknown[]) =>
      mocks.isWebLineProofOrigin(...args),
  };
});
vi.mock("@mobile/account/socialLinkInAppBrowser", async () => {
  const actual = await vi.importActual<
    typeof import("@mobile/account/socialLinkInAppBrowser")
  >("@mobile/account/socialLinkInAppBrowser");
  return {
    ...actual,
    openUrlInExternalBrowser: (...args: unknown[]) =>
      mocks.openUrlInExternalBrowser(...args),
  };
});

import type {
  RequestStepUpProof,
  StepUpProofRequest,
} from "@mobile/auth/addSignInProof";
import { LineLoginRedirectStartedError } from "@mobile/auth/lineLogin";
import { LineProofStartError } from "@mobile/auth/lineProofFlow";
import {
  dropHeldLineProof,
  getHeldLineProof,
  holdLineProof,
  LINE_PROOF_SMS_WINDOW_MS,
  setLineWebProofClocksForTests,
} from "@mobile/auth/lineWebProof";
import {
  resolveMobileSessionAccountScope,
  resolveMobileSessionIdentity,
} from "@mobile/auth/session";
import { useAddSignInStepUp } from "@mobile/screens/guide/profileInfo/useAddSignInStepUp";

const DEFAULT_WEB_LINE = {
  addId: "phone-add",
  returnPath: "/profile/verify-phone",
};

function renderHost() {
  let latestRequestProof!: RequestStepUpProof;
  function Host() {
    const { requestProof, sheet } = useAddSignInStepUp();
    latestRequestProof = requestProof;
    return sheet;
  }
  const rendered = render(createElement(Host));
  return {
    ...rendered,
    requestProof: (req: StepUpProofRequest) => latestRequestProof(req),
  };
}

function setUserAgent(ua: string) {
  Object.defineProperty(window.navigator, "userAgent", {
    configurable: true,
    value: ua,
  });
}

async function settle() {
  await act(async () => {});
}

async function press(testID: string) {
  await settle();
  await act(async () => {
    fireEvent.click(screen.getByTestId(testID));
  });
}

const originalFetch = globalThis.fetch;
const originalUserAgent = window.navigator.userAgent;

beforeEach(() => {
  dropHeldLineProof();
  mocks.session = { _id: "member-1", access_token: "backend-jwt" };
  mocks.storedSession = { _id: "member-1", access_token: "backend-jwt" };
  mocks.isLineProofConfigured.mockReset().mockReturnValue(true);
  mocks.isWebLineProofOrigin.mockReset().mockReturnValue(true);
  mocks.beginLineProofConfirm
    .mockReset()
    .mockRejectedValue(new LineLoginRedirectStartedError());
  mocks.openUrlInExternalBrowser.mockReset().mockResolvedValue(true);
  mocks.openExternalUrl.mockReset();
  mocks.fetchImpl.mockReset().mockResolvedValue({
    json: async () => ({ step_up_methods: ["line"] }),
    ok: true,
    status: 200,
  });
  globalThis.fetch = mocks.fetchImpl as unknown as typeof fetch;
  setUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/130.0.0.0");
});

afterEach(() => {
  dropHeldLineProof();
  globalThis.fetch = originalFetch;
  setUserAgent(originalUserAgent);
});

describe("useAddSignInStepUp web LINE (#3670 s3c-1b Part 2)", () => {
  it("tap calls beginLineProofConfirm once and shows 'Opening LINE' instead of an error", async () => {
    const { requestProof } = renderHost();
    const ownerScope = resolveMobileSessionAccountScope(
      resolveMobileSessionIdentity(mocks.session),
    );
    expect(ownerScope).toBeTruthy();

    let settled = false;
    act(() => {
      void requestProof({
        again: false,
        purpose: "phone_add",
        support: false,
        webLine: DEFAULT_WEB_LINE,
      }).then(() => {
        settled = true;
      });
    });

    await screen.findByTestId("step-up-method-line");
    await press("step-up-method-line");

    expect(await screen.findByTestId("step-up-opening-line")).toBeTruthy();
    expect(screen.getByText("Opening LINE")).toBeTruthy();
    expect(screen.queryByTestId("step-up-method-line")).toBeNull();
    expect(screen.queryByTestId("step-up-support")).toBeNull();
    expect(mocks.beginLineProofConfirm).toHaveBeenCalledTimes(1);
    expect(mocks.beginLineProofConfirm).toHaveBeenCalledWith({
      addId: "phone-add",
      ownerScope,
      purpose: "phone_add",
      returnPath: "/profile/verify-phone",
    });
    expect(settled).toBe(false);
  });

  it("matching held proof skips the sheet unless again is true", async () => {
    const { requestProof } = renderHost();
    const ownerScope = resolveMobileSessionAccountScope(
      resolveMobileSessionIdentity(mocks.session),
    )!;
    holdLineProof(
      { addId: "phone-add", ownerScope, purpose: "phone_add" },
      "held-proof-1",
    );

    const proof = await requestProof({
      again: false,
      purpose: "phone_add",
      support: false,
      webLine: DEFAULT_WEB_LINE,
    });
    expect(proof).toBe("held-proof-1");
    expect(screen.queryByTestId("step-up-sheet")).toBeNull();
    expect(mocks.fetchImpl).not.toHaveBeenCalled();

    // When the server asks again (`again: true`), the stale held proof is dropped and the sheet opens.
    act(() => {
      void requestProof({
        again: true,
        purpose: "phone_add",
        support: false,
        webLine: DEFAULT_WEB_LINE,
      });
    });
    await screen.findByTestId("step-up-method-line");
    expect(mocks.fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("held proof for another addId does not skip the sheet", async () => {
    const { requestProof } = renderHost();
    const ownerScope = resolveMobileSessionAccountScope(
      resolveMobileSessionIdentity(mocks.session),
    )!;
    holdLineProof(
      { addId: "facebook-link", ownerScope, purpose: "social_link" },
      "other-add-proof",
    );

    act(() => {
      void requestProof({
        again: false,
        purpose: "social_link",
        support: false,
        webLine: { addId: "google-link", returnPath: "/profile/info" },
      });
    });

    await screen.findByTestId("step-up-method-line");
    expect(mocks.fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("omitting webLine, unset proof id, or alias host hides web LINE and falls back to support", async () => {
    const { requestProof } = renderHost();

    // 1) No webLine passed -> support path
    act(() => {
      void requestProof({
        again: false,
        purpose: "phone_add",
        support: false,
      });
    });
    expect(await screen.findByTestId("step-up-support")).toBeTruthy();
    expect(screen.queryByTestId("step-up-method-line")).toBeNull();

    // 2) Alias host -> support path
    mocks.isWebLineProofOrigin.mockReturnValue(false);
    act(() => {
      void requestProof({
        again: false,
        purpose: "phone_add",
        support: false,
        webLine: DEFAULT_WEB_LINE,
      });
    });
    expect(await screen.findByTestId("step-up-support")).toBeTruthy();

    // 3) Unset proof LIFF id -> support path
    mocks.isWebLineProofOrigin.mockReturnValue(true);
    mocks.isLineProofConfigured.mockReturnValue(false);
    act(() => {
      void requestProof({
        again: false,
        purpose: "phone_add",
        support: false,
        webLine: DEFAULT_WEB_LINE,
      });
    });
    expect(await screen.findByTestId("step-up-support")).toBeTruthy();
    expect(mocks.beginLineProofConfirm).not.toHaveBeenCalled();
  });

  it("in LINE's own in-app browser > shows Safari/Chrome breakout and opens the sanitized return URL externally", async () => {
    setUserAgent(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1 Line/14.20.0",
    );
    const { requestProof } = renderHost();

    act(() => {
      void requestProof({
        again: false,
        purpose: "phone_add",
        support: false,
        webLine: DEFAULT_WEB_LINE,
      });
    });

    expect(await screen.findByTestId("step-up-not-here")).toBeTruthy();
    expect(
      screen.getByText(
        "Open GoGoCash in Safari or Chrome to confirm with LINE.",
      ),
    ).toBeTruthy();
    await press("step-up-open-in-browser");
    expect(mocks.openUrlInExternalBrowser).toHaveBeenCalledTimes(1);
    const [targetUrl] = mocks.openUrlInExternalBrowser.mock.calls[0] as [
      string,
      ...unknown[],
    ];
    expect(targetUrl.endsWith("/profile/verify-phone")).toBe(true);
    expect(mocks.beginLineProofConfirm).not.toHaveBeenCalled();
  });

  it("blocked storage (LineProofStartError) on a LINE-only account lands on support", async () => {
    mocks.beginLineProofConfirm.mockRejectedValue(
      new LineProofStartError("storage"),
    );
    const { requestProof } = renderHost();

    act(() => {
      void requestProof({
        again: false,
        purpose: "phone_add",
        support: false,
        webLine: DEFAULT_WEB_LINE,
      });
    });

    await screen.findByTestId("step-up-method-line");
    await press("step-up-method-line");

    expect(await screen.findByTestId("step-up-support")).toBeTruthy();
    expect(screen.queryByTestId("step-up-opening-line")).toBeNull();
  });

  it("double-tap before commit invokes beginLineProofConfirm at most once", async () => {
    const { requestProof } = renderHost();

    act(() => {
      void requestProof({
        again: false,
        purpose: "phone_add",
        support: false,
        webLine: DEFAULT_WEB_LINE,
      });
    });

    const button = await screen.findByTestId("step-up-method-line");
    await settle();
    await act(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
    });

    expect(await screen.findByTestId("step-up-opening-line")).toBeTruthy();
    expect(mocks.beginLineProofConfirm).toHaveBeenCalledTimes(1);
  });

  it("again: true -> Opening LINE renders no red error alert banner", async () => {
    const { requestProof } = renderHost();

    act(() => {
      void requestProof({
        again: true,
        purpose: "phone_add",
        support: false,
        webLine: DEFAULT_WEB_LINE,
      });
    });

    await screen.findByTestId("step-up-method-line");
    expect(
      screen.getByText(
        "Your last confirmation has expired. Confirm it's you again.",
      ),
    ).toBeTruthy();

    await press("step-up-method-line");
    expect(await screen.findByTestId("step-up-opening-line")).toBeTruthy();
    expect(
      screen.queryByText(
        "Your last confirmation has expired. Confirm it's you again.",
      ),
    ).toBeNull();
  });

  it("live store account switch drops held proof and refuses to release previous account's proof", async () => {
    const { requestProof } = renderHost();
    const member1Scope = resolveMobileSessionAccountScope(
      resolveMobileSessionIdentity(mocks.session),
    )!;
    holdLineProof(
      { addId: "phone-add", ownerScope: member1Scope, purpose: "phone_add" },
      "member1-proof",
    );

    // Cross-tab account switch: stored session is now member-2 before snapshot updates.
    mocks.storedSession = { _id: "member-2", access_token: "other-jwt" };

    act(() => {
      void requestProof({
        again: false,
        purpose: "phone_add",
        support: false,
        webLine: DEFAULT_WEB_LINE,
      });
    });

    // Must not resolve with member1-proof; opens sheet which fails closed via liveSession().
    expect(await screen.findByTestId("step-up-load-failed")).toBeTruthy();
    expect(mocks.beginLineProofConfirm).not.toHaveBeenCalled();
  });

  it("held proof for another purpose or support: true does not skip the sheet", async () => {
    const { requestProof } = renderHost();
    const ownerScope = resolveMobileSessionAccountScope(
      resolveMobileSessionIdentity(mocks.session),
    )!;
    holdLineProof(
      { addId: "phone-add", ownerScope, purpose: "social_link" },
      "wrong-purpose-proof",
    );

    act(() => {
      void requestProof({
        again: false,
        purpose: "phone_add",
        support: false,
        webLine: DEFAULT_WEB_LINE,
      });
    });
    await screen.findByTestId("step-up-method-line");

    holdLineProof(
      { addId: "phone-add", ownerScope, purpose: "phone_add" },
      "support-proof",
    );
    act(() => {
      void requestProof({
        again: false,
        purpose: "phone_add",
        support: true,
        webLine: DEFAULT_WEB_LINE,
      });
    });
    expect(await screen.findByTestId("step-up-support")).toBeTruthy();
  });

  it("mid-flow account switch before tapping Confirm with LINE blocks beginLineProofConfirm", async () => {
    const { requestProof } = renderHost();

    act(() => {
      void requestProof({
        again: false,
        purpose: "phone_add",
        support: false,
        webLine: DEFAULT_WEB_LINE,
      });
    });
    await screen.findByTestId("step-up-method-line");

    // Account changes before the member taps Confirm with LINE.
    mocks.storedSession = { _id: "member-2", access_token: "other-jwt" };
    await press("step-up-method-line");

    expect(mocks.beginLineProofConfirm).not.toHaveBeenCalled();
    expect(screen.queryByTestId("step-up-opening-line")).toBeNull();
  });

  it("hostile returnPath in LINE in-app browser breakout is sanitized to default safe path on same origin", async () => {
    setUserAgent(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1 Line/14.20.0",
    );
    const { requestProof } = renderHost();

    act(() => {
      void requestProof({
        again: false,
        purpose: "phone_add",
        support: false,
        webLine: {
          addId: "phone-add",
          returnPath: "https://evil.example/phish",
        },
      });
    });

    await screen.findByTestId("step-up-open-in-browser");
    await press("step-up-open-in-browser");

    expect(mocks.openUrlInExternalBrowser).toHaveBeenCalledTimes(1);
    const [targetUrl] = mocks.openUrlInExternalBrowser.mock.calls[0] as [
      string,
      ...unknown[],
    ];
    expect(targetUrl).not.toContain("evil.example");
    expect(targetUrl.endsWith("/profile/info")).toBe(true);
  });

  it("phone_add held proof aged >= 3m is dropped and re-opens the sheet instead of auto-returning a stale SMS proof", async () => {
    const clocks = { date: 1_760_000_000_000, mono: 10_000 };
    setLineWebProofClocksForTests({
      date: () => clocks.date,
      mono: () => clocks.mono,
    });
    try {
      const { requestProof } = renderHost();
      const member1Scope = resolveMobileSessionAccountScope(
        resolveMobileSessionIdentity(mocks.session),
      )!;
      const key = {
        addId: "phone-add",
        ownerScope: member1Scope,
        purpose: "phone_add" as const,
      };
      holdLineProof(key, "aged-proof");
      clocks.mono += LINE_PROOF_SMS_WINDOW_MS;

      let settled: string | null | undefined;
      act(() => {
        void requestProof({
          again: false,
          purpose: "phone_add",
          support: false,
          webLine: DEFAULT_WEB_LINE,
        }).then((value) => {
          settled = value;
        });
      });

      expect(await screen.findByTestId("step-up-method-line")).toBeTruthy();
      expect(settled).toBeUndefined();
      expect(getHeldLineProof(key)).toBeNull();
    } finally {
      setLineWebProofClocksForTests(null);
    }
  });
});
