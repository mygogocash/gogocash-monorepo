import { createElement } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

// #4417 s3d-2: the page's own "Confirm it's you" sheet. The hook itself is
// covered by add-sign-in-step-up-hook.render.test.tsx; here it answers as each
// test says, and its sheet is a marker that shows the page renders it.
const stepUp = vi.hoisted(() => ({ requestProof: vi.fn() }));
vi.mock("@mobile/screens/guide/profileInfo/useAddSignInStepUp", async () => {
  const { createElement: h } = await import("react");
  const { View } = await import("react-native");
  return {
    useAddSignInStepUp: () => ({
      requestProof: stepUp.requestProof,
      requestTelegramAgain: async () => null,
      sheet: h(View, { testID: "line-callback-step-up-sheet" }),
    }),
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
  peekPendingAgeAttestation,
  peekPendingPrivacyAcceptance,
  resetPendingAgeAttestationForTests,
  setPendingAgeAttestation,
  setPendingPrivacyAcceptance,
} from "@mobile/auth/pendingAgeAttestation";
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
import { SocialLinkError } from "@mobile/auth/socialLinkClient";

describe("CustomerLineAuthCallbackScreen", () => {
  beforeEach(() => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    vi.stubEnv("EXPO_PUBLIC_API_URL", "https://api-staging.gogocash.co");
    vi.stubEnv("EXPO_PUBLIC_LIFF_ID", "2008237916-KY5oR5mW");
    resetPendingLineAuthErrorForTests();
    resetPendingAgeAttestationForTests();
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
    resetPendingAgeAttestationForTests();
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

  // #6093 (follow-up to #5166): the sign-in screen parks the member's two ticks
  // in pending flags so they cross the redirect to LINE (#1009). This page is
  // where that trip ends, so it must leave neither flag behind whatever the
  // exchange answers, or the next person to open sign-in in this tab finds both
  // boxes already ticked. A "Try again" still has to send the age attestation,
  // so it cannot read it back from storage after the first try has dropped it.
  describe("pending consent flags (#6093)", () => {
    type PendingConsent = { age: boolean; privacy: boolean };
    const HELD: PendingConsent = { age: true, privacy: true };
    const DROPPED: PendingConsent = { age: false, privacy: false };
    const pendingConsent = (): PendingConsent => ({
      age: peekPendingAgeAttestation(),
      privacy: peekPendingPrivacyAcceptance(),
    });
    const attestedWithTerms = () =>
      expect.objectContaining({
        ageAttested: true,
        termsEvidence: expect.objectContaining({
          terms_content_sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
          terms_version: expect.stringMatching(/^\d+\.\d+/),
        }),
      });

    beforeEach(() => {
      // What the sign-in screen leaves behind when it hands the page to LINE.
      setPendingAgeAttestation(true);
      setPendingPrivacyAcceptance(true);
    });

    it("a sign-in that succeeds > the exchange carries the attestation, then neither flag is left", async () => {
      const seen: PendingConsent[] = [];
      lineAuth.exchange.mockImplementation(async () => {
        seen.push(pendingConsent());
        return {
          access_token: "backend-token",
          is_new_user: true,
          provider: "line",
        };
      });
      routerState.params = { callbackUrl: "/wallet" };

      render(createElement(CustomerLineAuthCallbackScreen));

      await waitFor(() => {
        expect(routerState.replace).toHaveBeenCalledWith("/wallet");
      });
      expect(lineAuth.exchange).toHaveBeenCalledWith(attestedWithTerms());
      // Held while the exchange was answering, or the drop below proves nothing.
      expect(seen).toEqual([HELD]);
      await waitFor(() => {
        expect(pendingConsent()).toEqual(DROPPED);
      });
    });

    it.each([
      ["provider-unavailable", "LINE sign-in is unavailable"],
      ["account-link-failed", "Could not finish LINE sign-in"],
      ["unknown", "Could not sign in with LINE"],
      ["account-disabled", "Account unavailable"],
      ["session-expired", "LINE sign-in expired"],
    ] as const)(
      "an exchange that answers %s > the failure is shown and neither flag is left",
      async (kind, title) => {
        const seen: PendingConsent[] = [];
        lineAuth.exchange.mockImplementation(async () => {
          seen.push(pendingConsent());
          throw new LineAuthExchangeError(kind, 500);
        });

        render(createElement(CustomerLineAuthCallbackScreen));

        await waitFor(() => {
          expect(screen.getByText(title)).toBeTruthy();
        });
        expect(seen).toEqual([HELD]);
        await waitFor(() => {
          expect(pendingConsent()).toEqual(DROPPED);
        });
        expect(routerState.replace).not.toHaveBeenCalled();
        expect(persistMobileSession).not.toHaveBeenCalled();
      },
    );

    it("a LINE session that is gone > the page says it expired, the exchange never runs and neither flag is left", async () => {
      lineAuth.resume.mockRejectedValue(new LineLoginSessionMissingError());

      render(createElement(CustomerLineAuthCallbackScreen));

      await waitFor(() => {
        expect(screen.getByText("LINE sign-in expired")).toBeTruthy();
      });
      expect(lineAuth.exchange).not.toHaveBeenCalled();
      await waitFor(() => {
        expect(pendingConsent()).toEqual(DROPPED);
      });
    });

    it("the member leaves while the exchange is answering > both flags are still dropped when it ends", async () => {
      let refuse!: (error: Error) => void;
      lineAuth.exchange.mockImplementation(
        () =>
          new Promise((_resolve, reject) => {
            refuse = reject;
          }),
      );

      const { unmount } = render(createElement(CustomerLineAuthCallbackScreen));

      await waitFor(() => {
        expect(lineAuth.exchange).toHaveBeenCalledOnce();
      });
      // Still in flight: the flags have to survive a reload until it ends.
      expect(pendingConsent()).toEqual(HELD);
      unmount();
      refuse(new LineAuthExchangeError("provider-unavailable", 503));

      await waitFor(() => {
        expect(pendingConsent()).toEqual(DROPPED);
      });
    });

    it("a retry after a failure > still sends ageAttested for a new member, though the first try already dropped the flags", async () => {
      const seen: PendingConsent[] = [];
      lineAuth.exchange
        .mockImplementationOnce(async () => {
          seen.push(pendingConsent());
          throw new LineAuthExchangeError("provider-unavailable", 503);
        })
        .mockImplementationOnce(async () => {
          seen.push(pendingConsent());
          return {
            access_token: "backend-token",
            is_new_user: true,
            provider: "line",
          };
        });

      render(createElement(CustomerLineAuthCallbackScreen));

      await waitFor(() => {
        expect(screen.getByText("LINE sign-in is unavailable")).toBeTruthy();
      });
      // The button has just appeared: let it settle before the tap (#2219).
      await act(async () => {});
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));

      await waitFor(() => {
        expect(routerState.replace).toHaveBeenCalledWith("/profile");
      });
      expect(lineAuth.exchange).toHaveBeenCalledTimes(2);
      for (const [request] of lineAuth.exchange.mock.calls) {
        expect(request).toEqual(attestedWithTerms());
      }
      // The flags were already gone when the retry went out, so the attestation
      // it sent came from the screen and not from storage.
      expect(seen).toEqual([HELD, DROPPED]);
      expect(pendingConsent()).toEqual(DROPPED);
    });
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

  // #4417 s3d-2: a link the server asks to confirm runs step 1 on this page,
  // after the return from LINE, then sends the same LIFF token again with the
  // proof. Neither the proof nor the token crosses the LINE redirect.
  describe("intent=link and step 1 on this page (#4417 s3d-2)", () => {
    const FIRST = {
      apiUrl: "https://api-staging.gogocash.co",
      backendAccessToken: "existing-backend-token",
      idLine: "U123",
      lineAccessToken: "line-access",
    };
    const LINKED = {
      canUnlink: { facebook: false, google: true, line: true, telegram: false },
      links: { facebook: false, google: true, line: true, telegram: false },
    };
    const asked = () => new SocialLinkError("STEP_UP_REQUIRED", 400);

    /** Every key and value in this page's web storage, as one string. */
    function storedText(): string {
      const parts: string[] = [];
      for (const storage of [window.localStorage, window.sessionStorage]) {
        for (let index = 0; index < storage.length; index += 1) {
          const key = storage.key(index) ?? "";
          parts.push(key, storage.getItem(key) ?? "");
        }
      }
      return parts.join("\n");
    }

    beforeEach(() => {
      routerState.params = { callbackUrl: "/profile/info", intent: "link" };
      stepUp.requestProof.mockReset();
    });

    it("the page renders its own Confirm it's you sheet", async () => {
      render(createElement(CustomerLineAuthCallbackScreen));

      expect(screen.getByTestId("line-callback-step-up-sheet")).toBeTruthy();
      await waitFor(() => {
        expect(routerState.replace).toHaveBeenCalledWith("/profile/info");
      });
    });

    it("PIN: the server links at once (switches off) > no step 1, today's request, then the profile", async () => {
      render(createElement(CustomerLineAuthCallbackScreen));

      await waitFor(() => {
        expect(routerState.replace).toHaveBeenCalledWith("/profile/info");
      });
      expect(stepUp.requestProof).not.toHaveBeenCalled();
      expect(socialLink.linkLine.mock.calls).toEqual([[FIRST]]);
      expect(lineAuth.pendingOwnerScope).toBeNull();
    });

    it("the server asks > step 1 for line_link on this page, then the same LIFF token again with the proof, then the profile", async () => {
      socialLink.linkLine
        .mockRejectedValueOnce(asked())
        .mockResolvedValueOnce(LINKED);
      stepUp.requestProof.mockResolvedValueOnce("proof-1");

      render(createElement(CustomerLineAuthCallbackScreen));

      await waitFor(() => {
        expect(routerState.replace).toHaveBeenCalledWith("/profile/info");
      });
      expect(stepUp.requestProof.mock.calls).toEqual([
        [{ again: false, purpose: "line_link", support: false }],
      ]);
      expect(socialLink.linkLine.mock.calls).toEqual([
        [FIRST],
        [{ ...FIRST, reauthProof: "proof-1" }],
      ]);
      expect(lineAuth.resume).toHaveBeenCalledTimes(1);
      expect(lineAuth.pendingOwnerScope).toBeNull();
      // Nothing of the proof or the LIFF token is kept or put in a URL.
      expect(storedText()).not.toContain("proof-1");
      expect(storedText()).not.toContain("line-access");
      expect(JSON.stringify(routerState.replace.mock.calls)).not.toContain(
        "proof-1",
      );
    });

    it("PIN (#4417 s3d-2 F1): the same account's token is refreshed during step 1 > round 1 sends the refreshed token with the proof", async () => {
      socialLink.linkLine
        .mockRejectedValueOnce(asked())
        .mockResolvedValueOnce(LINKED);
      stepUp.requestProof.mockImplementationOnce(async () => {
        // The API client swapped in a new token for the same account while
        // the sheet was open (an email or SMS code can take minutes).
        sessionStore.getSession.mockResolvedValue({
          _id: "user-a",
          access_token: "refreshed-backend-token",
          provider: "google",
        });
        return "proof-1";
      });

      render(createElement(CustomerLineAuthCallbackScreen));

      await waitFor(() => {
        expect(routerState.replace).toHaveBeenCalledWith("/profile/info");
      });
      expect(socialLink.linkLine.mock.calls).toEqual([
        [FIRST],
        [
          {
            ...FIRST,
            backendAccessToken: "refreshed-backend-token",
            reauthProof: "proof-1",
          },
        ],
      ]);
      expect(lineAuth.pendingOwnerScope).toBeNull();
    });

    it("the member closes step 1 > back to the profile with no words, one request, the owner mark cleared", async () => {
      socialLink.linkLine.mockRejectedValueOnce(asked());
      stepUp.requestProof.mockResolvedValueOnce(null);

      render(createElement(CustomerLineAuthCallbackScreen));

      await waitFor(() => {
        expect(routerState.replace).toHaveBeenCalledWith("/profile/info");
      });
      expect(socialLink.linkLine).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("Could not link LINE")).toBeNull();
      expect(screen.queryByText("LINE account linked")).toBeNull();
      expect(hapticsError).not.toHaveBeenCalled();
      expect(hapticsSuccess).not.toHaveBeenCalled();
      expect(lineAuth.pendingOwnerScope).toBeNull();
    });

    it("the server says support > the sheet opens on support for line_link", async () => {
      socialLink.linkLine.mockRejectedValueOnce(
        new SocialLinkError("SUPPORT_REQUIRED", 400),
      );
      stepUp.requestProof.mockResolvedValueOnce(null);

      render(createElement(CustomerLineAuthCallbackScreen));

      await waitFor(() => {
        expect(routerState.replace).toHaveBeenCalledWith("/profile/info");
      });
      expect(stepUp.requestProof.mock.calls).toEqual([
        [{ again: false, purpose: "line_link", support: true }],
      ]);
    });

    it("the proof is refused twice > two rounds, the second says again, then the link-failed words", async () => {
      socialLink.linkLine.mockRejectedValue(asked());
      stepUp.requestProof
        .mockResolvedValueOnce("proof-1")
        .mockResolvedValueOnce("proof-2");

      render(createElement(CustomerLineAuthCallbackScreen));

      await waitFor(() => {
        expect(screen.getByText("Could not link LINE")).toBeTruthy();
      });
      expect(stepUp.requestProof).toHaveBeenCalledTimes(2);
      expect(stepUp.requestProof).toHaveBeenLastCalledWith({
        again: true,
        purpose: "line_link",
        support: false,
      });
      expect(
        socialLink.linkLine.mock.calls.map(([body]) => body.reauthProof),
      ).toEqual([undefined, "proof-1", "proof-2"]);
      expect(routerState.replace).not.toHaveBeenCalled();
    });

    it("after two refused proofs > Try again starts over and asks again, so nothing is stuck", async () => {
      socialLink.linkLine.mockRejectedValue(asked());
      stepUp.requestProof
        .mockResolvedValueOnce("proof-1")
        .mockResolvedValueOnce("proof-2")
        .mockResolvedValueOnce(null);

      render(createElement(CustomerLineAuthCallbackScreen));

      await waitFor(() => {
        expect(screen.getByText("Could not link LINE")).toBeTruthy();
      });
      // The button has just appeared: let it settle before the tap (#2219).
      await act(async () => {});
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));

      await waitFor(() => {
        expect(routerState.replace).toHaveBeenCalledWith("/profile/info");
      });
      expect(stepUp.requestProof).toHaveBeenCalledTimes(3);
      expect(stepUp.requestProof).toHaveBeenLastCalledWith({
        again: false,
        purpose: "line_link",
        support: false,
      });
      expect(lineAuth.resume).toHaveBeenCalledTimes(2);
    });

    it("the account changes during step 1 > the link-expired words, and the proof is never sent", async () => {
      socialLink.linkLine.mockRejectedValueOnce(asked());
      stepUp.requestProof.mockImplementationOnce(async () => {
        sessionStore.getSession.mockResolvedValue({
          _id: "user-b",
          access_token: "other-backend-token",
          provider: "google",
        });
        return "proof-1";
      });

      render(createElement(CustomerLineAuthCallbackScreen));

      await waitFor(() => {
        expect(screen.getByText("LINE linking expired")).toBeTruthy();
      });
      expect(socialLink.linkLine).toHaveBeenCalledTimes(1);
      expect(lineAuth.pendingOwnerScope).toBeNull();
      expect(routerState.replace).not.toHaveBeenCalled();
    });

    it("PIN: a refusal that is not step 1 > its own words, no step 1", async () => {
      socialLink.linkLine.mockRejectedValue(
        new SocialLinkError("IDENTITY_TAKEN", 409),
      );

      render(createElement(CustomerLineAuthCallbackScreen));

      await waitFor(() => {
        expect(screen.getByText("Could not link LINE")).toBeTruthy();
      });
      expect(stepUp.requestProof).not.toHaveBeenCalled();
      expect(socialLink.linkLine).toHaveBeenCalledTimes(1);
    });
  });
});
