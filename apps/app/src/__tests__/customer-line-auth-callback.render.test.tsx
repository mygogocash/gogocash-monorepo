import { createElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const routerState = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  replace: vi.fn(),
}));

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<
    typeof import("../test-support/expoRouterStub")
  >("../test-support/expoRouterStub");
  return {
    ...actual,
    useLocalSearchParams: () => routerState.params,
    useRouter: () => ({ ...actual.router, replace: routerState.replace }),
  };
});

const lineAuth = vi.hoisted(() => ({
  exchange: vi.fn(),
  pendingOwnerScope: "user-a" as string | null,
  resume: vi.fn(),
}));

vi.mock("@mobile/auth/lineLogin", () => {
  class LineAuthExchangeError extends Error {
    constructor(
      public readonly kind:
        | "account-disabled"
        | "account-link-failed"
        | "provider-unavailable"
        | "session-expired"
        | "unknown",
      public readonly status: number,
    ) {
      super("Safe LINE sign-in failure");
      this.name = "LineAuthExchangeError";
    }
  }

  class LineLoginSessionMissingError extends Error {
    constructor() {
      super("LINE login session missing");
      this.name = "LineLoginSessionMissingError";
    }
  }

  return {
    exchangeLineAuth: (...args: unknown[]) => lineAuth.exchange(...args),
    clearPendingLineLinkOwnerScope: () => {
      lineAuth.pendingOwnerScope = null;
    },
    isLineLinkIntent: (value: string | string[] | undefined) =>
      (Array.isArray(value) ? value[0] : value)?.trim() === "link",
    LINE_AUTH_DEFAULT_POST_LINK_PATH: "/profile/info",
    LINE_AUTH_DEFAULT_POST_LOGIN_PATH: "/profile",
    LineAuthExchangeError,
    LineLoginSessionMissingError,
    navigateAfterLineAuthSuccess: (
      path: string,
      replaceFn: (href: string) => void,
    ) => {
      replaceFn(path);
    },
    peekPendingLineLinkOwnerScope: () => lineAuth.pendingOwnerScope,
    resumeLineLogin: (...args: unknown[]) => lineAuth.resume(...args),
  };
});

const persistMobileSession = vi.hoisted(() => vi.fn());
vi.mock("@mobile/auth/session", async () => {
  const actual = await vi.importActual<typeof import("@mobile/auth/session")>(
    "@mobile/auth/session",
  );
  return {
    ...actual,
    captureMobileAuthIntent: () => 0,
    isMobileAuthIntentCurrent: () => true,
    persistMobileSessionIfEmpty: (...args: unknown[]) =>
      persistMobileSession(...args),
    runMobileAuthTransition: (operation: (lease: { id: symbol }) => unknown) =>
      operation({ id: Symbol("test-mobile-auth") }),
  };
});

// `intent=link` path only: the member is already signed in, so the screen reads
// the existing session and calls the link endpoint instead of exchanging.
const sessionStore = vi.hoisted(() => ({ getSession: vi.fn() }));
vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => sessionStore,
}));

const socialLink = vi.hoisted(() => ({ linkLine: vi.fn() }));
vi.mock("@mobile/auth/socialLinkClient", () => {
  class SocialLinkError extends Error {
    constructor(
      public readonly code: string,
      public readonly status = 0,
    ) {
      super(`Social link failed: ${code}`);
      this.name = "SocialLinkError";
    }
  }

  return {
    linkLineAccount: (...args: unknown[]) => socialLink.linkLine(...args),
    SocialLinkError,
  };
});

const hapticsSuccess = vi.hoisted(() => vi.fn());
const hapticsError = vi.hoisted(() => vi.fn());
// The screen names moments through the real policy table (playHaptic); only the
// engine under it is mocked, keyed on the kind it plays.
vi.mock("@mobile/lib/haptics", () => ({
  haptics: {
    moment: (kind: string) =>
      kind === "success" ? hapticsSuccess() : kind === "failure" ? hapticsError() : undefined,
  },
}));

import {
  LineAuthExchangeError,
  LineLoginSessionMissingError,
} from "@mobile/auth/lineLogin";
import {
  peekPendingLineAuthError,
  resetPendingLineAuthErrorForTests,
} from "@mobile/auth/pendingLineAuthError";
import {
  captureReferralId,
  peekPendingReferralId,
  resetPendingReferralForTests,
  setReferralStoreForTests,
  type ReferralStore,
} from "@mobile/auth/pendingReferral";
import { CustomerLineAuthCallbackScreen } from "@mobile/screens/CustomerLineAuthCallbackScreen";

describe("CustomerLineAuthCallbackScreen", () => {
  beforeEach(() => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    vi.stubEnv("EXPO_PUBLIC_API_URL", "https://api-staging.gogocash.co");
    vi.stubEnv("EXPO_PUBLIC_LIFF_ID", "2008237916-KY5oR5mW");
    resetPendingLineAuthErrorForTests();
    routerState.params = {};
    routerState.replace.mockReset();
    lineAuth.resume.mockReset();
    lineAuth.exchange.mockReset();
    lineAuth.pendingOwnerScope = "user-a";
    persistMobileSession.mockReset();
    hapticsSuccess.mockReset();
    hapticsError.mockReset();
    lineAuth.resume.mockResolvedValue({
      accessToken: "line-access",
      profile: { displayName: "LINE User", userId: "U123" },
    });
    lineAuth.exchange.mockResolvedValue({
      access_token: "backend-token",
      provider: "line",
    });
    persistMobileSession.mockResolvedValue(true);
    sessionStore.getSession.mockReset();
    socialLink.linkLine.mockReset();
    sessionStore.getSession.mockResolvedValue({
      _id: "user-a",
      access_token: "existing-backend-token",
      provider: "google",
    });
    socialLink.linkLine.mockResolvedValue({
      canUnlink: { facebook: false, google: true, line: true, telegram: false },
      links: { facebook: false, google: true, line: true, telegram: false },
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    resetPendingLineAuthErrorForTests();
  });

  it("returned browser load > automatically resumes, exchanges, persists, and redirects without a second tap", async () => {
    routerState.params = { callbackUrl: "/wallet" };

    render(createElement(CustomerLineAuthCallbackScreen));

    await waitFor(() => {
      expect(routerState.replace).toHaveBeenCalledWith("/wallet");
    });
    expect(lineAuth.resume).toHaveBeenCalledTimes(1);
    expect(lineAuth.exchange).toHaveBeenCalledWith({
      accessToken: "line-access",
      apiUrl: "https://api-staging.gogocash.co",
      profile: { displayName: "LINE User", userId: "U123" },
    });
    expect(persistMobileSession).toHaveBeenCalledWith(
      {
        access_token: "backend-token",
        provider: "line",
        username: "LINE User",
      },
      expect.objectContaining({ id: expect.anything() }),
    );
    expect(hapticsSuccess).toHaveBeenCalledOnce();
    expect(persistMobileSession.mock.invocationCallOrder[0]).toBeLessThan(
      routerState.replace.mock.invocationCallOrder[0],
    );
  });

  describe("referral attribution", () => {
    /**
     * Web LINE login leaves this document at `requestLineLogin()` and comes back
     * here, so the auth screen's in-memory referral is gone by now — the code has
     * to be re-read from storage on the way back. Until #2205 it was never sent
     * at all, so every LINE signup credited nobody.
     */
    const ANN = "64b7f2c1a2d4e5f6a7b8c9d0";

    function memoryStore(): ReferralStore & { map: Map<string, string> } {
      const map = new Map<string, string>();
      return {
        map,
        getItem: (key) => map.get(key) ?? null,
        removeItem: (key) => map.delete(key),
        setItem: (key, value) => map.set(key, value),
      };
    }

    beforeEach(() => {
      setReferralStoreForTests(memoryStore());
    });

    afterEach(async () => {
      await resetPendingReferralForTests();
    });

    it("given a pending referral and a NEW account > forwards it and consumes it", async () => {
      captureReferralId(ANN);
      lineAuth.exchange.mockResolvedValue({
        access_token: "backend-token",
        is_new_user: true,
        provider: "line",
      });

      render(createElement(CustomerLineAuthCallbackScreen));

      await waitFor(() => {
        expect(lineAuth.exchange).toHaveBeenCalledWith(
          expect.objectContaining({ referralId: ANN }),
        );
      });
      // Burned: this device already spent the invite on a real signup.
      await waitFor(async () => {
        await expect(peekPendingReferralId()).resolves.toBeNull();
      });
    });

    it("given a pending referral and an EXISTING member > forwards it but keeps it", async () => {
      captureReferralId(ANN);
      lineAuth.exchange.mockResolvedValue({
        access_token: "backend-token",
        is_new_user: false,
        provider: "line",
      });

      render(createElement(CustomerLineAuthCallbackScreen));

      await waitFor(() => {
        expect(lineAuth.exchange).toHaveBeenCalledWith(
          expect.objectContaining({ referralId: ANN }),
        );
      });
      // A returning member signing in must not burn a code that a genuine
      // signup on the same phone should still get.
      await expect(peekPendingReferralId()).resolves.toBe(ANN);
    });
  });

  it("unsafe callback > falls back to the fixed post-login route", async () => {
    routerState.params = { callbackUrl: "https://evil.example/steal" };

    render(createElement(CustomerLineAuthCallbackScreen));

    await waitFor(() => {
      expect(routerState.replace).toHaveBeenCalledWith("/profile");
    });
  });

  it("missing LIFF session > renders actionable expired copy without exchanging or redirecting", async () => {
    lineAuth.resume.mockRejectedValue(new LineLoginSessionMissingError());

    render(createElement(CustomerLineAuthCallbackScreen));

    await waitFor(() => {
      expect(screen.getByText("LINE sign-in expired")).toBeTruthy();
    });
    expect(
      screen.getByText("Return to sign in and try LINE again."),
    ).toBeTruthy();
    expect(lineAuth.exchange).not.toHaveBeenCalled();
    expect(persistMobileSession).not.toHaveBeenCalled();
    expect(routerState.replace).not.toHaveBeenCalled();
    expect(hapticsError).toHaveBeenCalledOnce();
    // #1053 — park sticky copy for /login after Back to sign in.
    expect(peekPendingLineAuthError()).toEqual({
      body: "Return to sign in and try LINE again.",
      kind: "session-expired",
      title: "LINE sign-in expired",
    });
  });

  it("typed account-disabled failure > shows safe scenario copy and never persists", async () => {
    lineAuth.exchange.mockRejectedValue(
      new LineAuthExchangeError("account-disabled", 403),
    );

    render(createElement(CustomerLineAuthCallbackScreen));

    await waitFor(() => {
      expect(screen.getByText("Account unavailable")).toBeTruthy();
    });
    expect(
      screen.getByText(
        "This GoGoCash account is disabled. Contact support if you need help.",
      ),
    ).toBeTruthy();
    expect(persistMobileSession).not.toHaveBeenCalled();
    expect(routerState.replace).not.toHaveBeenCalled();
  });

  it("temporary exchange failure > Retry reruns the callback completion", async () => {
    lineAuth.exchange
      .mockRejectedValueOnce(
        new LineAuthExchangeError("provider-unavailable", 503),
      )
      .mockResolvedValueOnce({
        access_token: "backend-token",
        provider: "line",
      });

    render(createElement(CustomerLineAuthCallbackScreen));

    await waitFor(() => {
      expect(screen.getByText("LINE sign-in is unavailable")).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => {
      expect(routerState.replace).toHaveBeenCalledWith("/profile");
    });
    expect(lineAuth.resume).toHaveBeenCalledTimes(2);
    expect(lineAuth.exchange).toHaveBeenCalledTimes(2);
    expect(persistMobileSession).toHaveBeenCalledOnce();
  });

  describe("intent=link (Profile-initiated linking)", () => {
    // The load-bearing distinction: exchanging here would mint a NEW session from
    // the LINE identity and silently replace whoever started the link.
    it("given a live session > links the identity, never exchanges or persists a session", async () => {
      routerState.params = { callbackUrl: "/profile/info", intent: "link" };

      render(createElement(CustomerLineAuthCallbackScreen));

      await waitFor(() => {
        expect(routerState.replace).toHaveBeenCalledWith("/profile/info");
      });
      expect(socialLink.linkLine).toHaveBeenCalledWith({
        apiUrl: "https://api-staging.gogocash.co",
        backendAccessToken: "existing-backend-token",
        idLine: "U123",
        lineAccessToken: "line-access",
      });
      expect(lineAuth.exchange).not.toHaveBeenCalled();
      expect(persistMobileSession).not.toHaveBeenCalled();
      expect(screen.queryByText("Signed in with LINE")).toBeNull();
    });

    it("given no usable session > shows link-expired copy and never calls the API", async () => {
      routerState.params = { intent: "link" };
      sessionStore.getSession.mockResolvedValue(null);

      render(createElement(CustomerLineAuthCallbackScreen));

      await waitFor(() => {
        expect(screen.getByText("LINE linking expired")).toBeTruthy();
      });
      expect(socialLink.linkLine).not.toHaveBeenCalled();
      expect(routerState.replace).not.toHaveBeenCalled();
    });

    it("given the API refuses > shows link failure copy and offers the profile, not sign-in", async () => {
      routerState.params = { intent: "link" };
      const { SocialLinkError } = await import("@mobile/auth/socialLinkClient");
      socialLink.linkLine.mockRejectedValue(
        new SocialLinkError("IDENTITY_TAKEN", 409),
      );

      render(createElement(CustomerLineAuthCallbackScreen));

      await waitFor(() => {
        expect(screen.getByText("Could not link LINE")).toBeTruthy();
      });
      expect(persistMobileSession).not.toHaveBeenCalled();
      // Still signed in, so the way out is the profile.
      expect(
        screen.getByRole("link", { name: "Back to profile" }),
      ).toBeTruthy();
      // Link failures must not sticky-park a login banner (#1053).
      expect(peekPendingLineAuthError()).toBeNull();
    });

    it("given no intent param > keeps the sign-in exchange behaviour", async () => {
      routerState.params = { callbackUrl: "/wallet" };

      render(createElement(CustomerLineAuthCallbackScreen));

      await waitFor(() => {
        expect(routerState.replace).toHaveBeenCalledWith("/wallet");
      });
      expect(socialLink.linkLine).not.toHaveBeenCalled();
      expect(lineAuth.exchange).toHaveBeenCalledOnce();
    });
  });
});
