import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform } from "react-native";
import { useFocusEffect } from "expo-router";

import type {
  RequestStepUpProof,
  RequestTelegramAgain,
} from "@mobile/auth/addSignInProof";
import { hasUsableMobileSessionToken } from "@mobile/auth/sessionValidity";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import {
  mobileSessionMatchesIdentity,
  resolveMobileSessionAccountScope,
  resolveMobileSessionIdentity,
  type MobileSessionIdentity,
  type MobileSessionStore,
} from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import {
  fetchSocialLinkState,
  linkFirebaseSocialAccount,
  linkLineAccount,
  linkTelegramAccount,
  SocialLinkError,
  unlinkSocialAccount,
  type SocialLinkProvider,
  type SocialLinkState,
} from "@mobile/auth/socialLinkClient";
import type { TelegramAuthPayload } from "@mobile/auth/telegramLogin";
import {
  isRestrictedInAppBrowser,
  openSocialLinkInExternalBrowser,
  SocialLinkExternalBrowserRedirectStartedError,
  SocialLinkInAppBrowserError,
} from "@mobile/account/socialLinkInAppBrowser";
import {
  SocialLinkStepUpClosedError,
  toSocialLinkOutcome,
  type SocialLinkOutcome,
} from "@mobile/account/socialLinkOutcome";
import { resolveSocialLinkProviderSupport } from "@mobile/account/socialLinkPlatformSupport";
import { getMobileEnv } from "@mobile/config/env";
import { isNativeFacebookSignInEnabled } from "@mobile/auth/nativeFacebookAuth";

/**
 * Owns the Profile social-link section's state: what is linked, what may be
 * unlinked, which row is mid-flight, and one action per provider.
 *
 * Credentials are acquired per provider (Firebase popup / LIFF / Telegram
 * widget) and then handed to the API with the BACKEND JWT — the link is an
 * operation on the session the member already holds.
 */

const EMPTY_STATE: SocialLinkState = {
  canUnlink: {
    facebook: false,
    google: false,
    line: false,
    telegram: false,
  },
  links: {
    facebook: false,
    google: false,
    line: false,
    telegram: false,
  },
};

export type SocialLinkController = {
  busyProvider: SocialLinkProvider | null;
  isProviderSupported: (provider: SocialLinkProvider) => boolean;
  link: (provider: SocialLinkProvider) => Promise<SocialLinkOutcome>;
  state: SocialLinkState;
  unlink: (provider: SocialLinkProvider) => Promise<SocialLinkOutcome>;
};

let webFirebaseSocialLinkAuthPromise: Promise<
  typeof import("@mobile/auth/firebaseSocialLinkAuth")
> | null = null;

function loadWebFirebaseSocialLinkAuth() {
  webFirebaseSocialLinkAuthPromise ??=
    import("@mobile/auth/firebaseSocialLinkAuth");
  return webFirebaseSocialLinkAuthPromise;
}

type BackendSocialLinkContext = {
  backendAccessToken: string;
  sessionStore: MobileSessionStore;
};

/** Resolve a fresh backend JWT only if the operation's initiating account still owns it. */
async function requireBackendSession(
  expectedIdentity: MobileSessionIdentity,
): Promise<BackendSocialLinkContext> {
  const env = getMobileEnv();
  const store = await getSharedSessionStore();
  const session = await store?.getSession();
  if (
    !store ||
    !session ||
    !hasUsableMobileSessionToken(session, env.accountDataSource) ||
    !mobileSessionMatchesIdentity(session, expectedIdentity)
  ) {
    throw new SocialLinkError("SESSION_REAUTH_REQUIRED");
  }
  return {
    backendAccessToken: String(session.access_token),
    sessionStore: store,
  };
}

async function assertBackendSessionOwner(
  store: MobileSessionStore,
  expectedIdentity: MobileSessionIdentity,
): Promise<void> {
  if (
    !mobileSessionMatchesIdentity(await store.getSession(), expectedIdentity)
  ) {
    throw new SocialLinkError("SESSION_REAUTH_REQUIRED");
  }
}

/** #4417: at most this many "confirm it's you" rounds for one link. */
const MAX_STEP_UP_ROUNDS = 2;

/**
 * #4417 s3d: how old Telegram's confirmation may be to go again with the
 * proof. A refused link keeps it usable for 60 seconds (#4610); this leaves 20
 * for the trip and for a clock that is a little off.
 */
const TELEGRAM_LINK_RESEND_SECONDS = 40;

/** Whether Telegram's confirmation can still go again, by this device's clock. */
function isFreshForTelegramLink(payload: TelegramAuthPayload): boolean {
  const ageSeconds = Math.floor(Date.now() / 1000) - payload.auth_date;
  return ageSeconds >= 0 && ageSeconds <= TELEGRAM_LINK_RESEND_SECONDS;
}

async function acquireCredentialAndLink(
  provider: SocialLinkProvider,
  args: {
    apiUrl: string;
    expectedIdentity: MobileSessionIdentity;
    /** #4417: the page's sheet; absent, a step-up refusal keeps its words. */
    requestProof?: RequestStepUpProof;
    /**
     * #4417 s3d: the page's step that opens Telegram again from the member's
     * tap. The Telegram link runs step 1 only when the page gives both.
     */
    requestTelegramAgain?: RequestTelegramAgain;
  },
): Promise<SocialLinkState> {
  if (provider === "google" || provider === "facebook") {
    let idToken: string;
    if (Platform.OS === "web") {
      // Facebook Login (and Google popups) cannot complete inside LINE's
      // webview. Open Safari first; only toast if that breakout cannot start.
      if (
        typeof navigator !== "undefined" &&
        isRestrictedInAppBrowser(navigator.userAgent)
      ) {
        const opened = await openSocialLinkInExternalBrowser();
        if (opened) {
          throw new SocialLinkExternalBrowserRedirectStartedError();
        }
        throw new SocialLinkInAppBrowserError();
      }
      const { requestFirebaseSocialLinkToken } =
        await loadWebFirebaseSocialLinkAuth();
      idToken = await requestFirebaseSocialLinkToken(provider);
    } else if (provider === "google") {
      const { signInWithNativeGoogle } =
        await import("@mobile/auth/nativeGoogleAuth");
      ({ idToken } = await signInWithNativeGoogle());
    } else {
      const { signInWithNativeFacebook } =
        await import("@mobile/auth/nativeFacebookAuth");
      ({ idToken } = await signInWithNativeFacebook());
    }
    // #4417: while a server switch is on, the link may ask "confirm it's you"
    // first. Step 1 runs in the page's sheet, then the same token goes again
    // with the proof. The proof lives only in this call.
    let reauthProof: string | undefined;
    for (let round = 0; ; round += 1) {
      const context = await requireBackendSession(args.expectedIdentity);
      try {
        const next = await linkFirebaseSocialAccount({
          apiUrl: args.apiUrl,
          backendAccessToken: context.backendAccessToken,
          idToken,
          ...(reauthProof ? { reauthProof } : {}),
        });
        await assertBackendSessionOwner(
          context.sessionStore,
          args.expectedIdentity,
        );
        return next;
      } catch (error) {
        if (
          !(error instanceof SocialLinkError) ||
          (error.code !== "STEP_UP_REQUIRED" &&
            error.code !== "SUPPORT_REQUIRED") ||
          round >= MAX_STEP_UP_ROUNDS ||
          !args.requestProof
        ) {
          throw error;
        }
        const proof = await args.requestProof({
          again: reauthProof !== undefined,
          purpose: "social_link",
          support: error.code === "SUPPORT_REQUIRED",
        });
        if (!proof) throw new SocialLinkStepUpClosedError();
        reauthProof = proof;
      }
    }
  }

  if (provider === "telegram") {
    const { getTelegramBotId, requestTelegramLogin } =
      await import("@mobile/auth/telegramLogin");
    // #4666: Telegram's pop-up takes the bot's numeric id, as sign-in passes it
    // (CustomerAuthScreen); a username never opens it.
    const botId = getTelegramBotId();
    if (!botId) {
      throw new SocialLinkError("PROVIDER_UNAVAILABLE");
    }
    let payload = await requestTelegramLogin(botId);
    // #4417 s3d: while a server switch is on, the link may ask "confirm it's
    // you" first. A refused link keeps Telegram's confirmation usable for 60
    // seconds (#4610): a quick step 1 sends the same one again with the proof;
    // after that the member signs in to Telegram once more, from a tap of
    // their own, with the proof already in hand. The proof lives only here.
    let reauthProof: string | undefined;
    for (let round = 0; ; round += 1) {
      const context = await requireBackendSession(args.expectedIdentity);
      try {
        const next = await linkTelegramAccount({
          apiUrl: args.apiUrl,
          backendAccessToken: context.backendAccessToken,
          payload,
          ...(reauthProof ? { reauthProof } : {}),
        });
        await assertBackendSessionOwner(
          context.sessionStore,
          args.expectedIdentity,
        );
        return next;
      } catch (error) {
        if (
          !(error instanceof SocialLinkError) ||
          (error.code !== "STEP_UP_REQUIRED" &&
            error.code !== "SUPPORT_REQUIRED") ||
          round >= MAX_STEP_UP_ROUNDS ||
          !args.requestProof ||
          !args.requestTelegramAgain
        ) {
          throw error;
        }
        const proof = await args.requestProof({
          again: reauthProof !== undefined,
          purpose: "telegram_link",
          support: error.code === "SUPPORT_REQUIRED",
        });
        if (!proof) throw new SocialLinkStepUpClosedError();
        reauthProof = proof;
        if (!isFreshForTelegramLink(payload)) {
          const again = await args.requestTelegramAgain();
          if (!again) throw new SocialLinkStepUpClosedError();
          payload = again;
        }
      }
    }
  }

  const {
    buildLineLinkCallbackUrl,
    clearPendingLineLinkOwnerScope,
    LineLoginRedirectStartedError,
    requestLineLogin,
    setPendingLineLinkOwnerScope,
  } = await import("@mobile/auth/lineLogin");
  const ownerScope = resolveMobileSessionAccountScope(args.expectedIdentity);
  if (!ownerScope || !setPendingLineLinkOwnerScope(ownerScope)) {
    throw new SocialLinkError("SESSION_REAUTH_REQUIRED");
  }
  // Inside LINE / already-authorised LIFF this resolves without leaving the
  // page. Otherwise it throws LineLoginRedirectStartedError and the return trip
  // lands on the callback route carrying `intent=link`.
  try {
    const { accessToken, profile } = await requestLineLogin(undefined, {
      redirectUri: buildLineLinkCallbackUrl(window.location.href),
    });
    // #4417 s3d-2: while a server switch is on, the link may ask "confirm
    // it's you" first. Step 1 runs in the page's sheet, then the same LIFF
    // token goes again with the proof: the server checks it with LINE on
    // every try and never burns it. The proof lives only in this call.
    let reauthProof: string | undefined;
    for (let round = 0; ; round += 1) {
      const context = await requireBackendSession(args.expectedIdentity);
      try {
        const next = await linkLineAccount({
          apiUrl: args.apiUrl,
          backendAccessToken: context.backendAccessToken,
          idLine: profile.userId,
          lineAccessToken: accessToken,
          ...(reauthProof ? { reauthProof } : {}),
        });
        await assertBackendSessionOwner(
          context.sessionStore,
          args.expectedIdentity,
        );
        clearPendingLineLinkOwnerScope();
        return next;
      } catch (error) {
        if (
          !(error instanceof SocialLinkError) ||
          (error.code !== "STEP_UP_REQUIRED" &&
            error.code !== "SUPPORT_REQUIRED") ||
          round >= MAX_STEP_UP_ROUNDS ||
          !args.requestProof
        ) {
          throw error;
        }
        const proof = await args.requestProof({
          again: reauthProof !== undefined,
          purpose: "line_link",
          support: error.code === "SUPPORT_REQUIRED",
        });
        if (!proof) throw new SocialLinkStepUpClosedError();
        reauthProof = proof;
      }
    }
  } catch (error) {
    if (!(error instanceof LineLoginRedirectStartedError)) {
      clearPendingLineLinkOwnerScope();
    }
    throw error;
  }
}

export function useSocialLinks(
  options: {
    requestProof?: RequestStepUpProof;
    requestTelegramAgain?: RequestTelegramAgain;
  } = {},
): SocialLinkController {
  // #4417: the page's "Confirm it's you" sheet; the latest one is used.
  const requestProofRef = useRef(options.requestProof);
  requestProofRef.current = options.requestProof;
  // #4417 s3d: the page's step that opens Telegram again; the latest one is used.
  const requestTelegramAgainRef = useRef(options.requestTelegramAgain);
  requestTelegramAgainRef.current = options.requestTelegramAgain;
  const env = getMobileEnv();
  const backendSupported = env.accountDataSource === "backend";
  const sessionSnapshot = useMobileSessionSnapshot();
  const snapshotIdentity = resolveMobileSessionIdentity(sessionSnapshot);
  const snapshotOwnerScope = resolveMobileSessionAccountScope(snapshotIdentity);
  const controllerOwnerRef = useRef(snapshotIdentity);
  const controllerOwnerScopeRef = useRef(snapshotOwnerScope);
  if (controllerOwnerScopeRef.current !== snapshotOwnerScope) {
    controllerOwnerScopeRef.current = snapshotOwnerScope;
    controllerOwnerRef.current = snapshotIdentity;
  } else if (snapshotIdentity) {
    // Keep the current token after a same-account session refresh while the
    // stable, non-secret account scope continues to guard cross-account races.
    controllerOwnerRef.current = snapshotIdentity;
  }
  const controllerOwnerScope = controllerOwnerScopeRef.current;
  const [state, setState] = useState<SocialLinkState>(EMPTY_STATE);
  const [busyProvider, setBusyProvider] = useState<SocialLinkProvider | null>(
    null,
  );
  // Guards a setState after unmount — a popup flow can outlive the screen.
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    // Profile can survive an auth transition in the navigation tree. Never
    // carry one member's provider status or pending row into another account.
    setState(EMPTY_STATE);
    setBusyProvider(null);
  }, [controllerOwnerScope]);

  // Warm the web-only auth chunk while the profile is visible. The eventual
  // button press can then open Firebase's popup within the same user gesture.
  useEffect(() => {
    if (backendSupported && Platform.OS === "web") {
      void loadWebFirebaseSocialLinkAuth();
    }
  }, [backendSupported]);

  useFocusEffect(
    useCallback(() => {
      if (!backendSupported) {
        return;
      }
      let cancelled = false;
      void (async () => {
        try {
          const ownerIdentity = controllerOwnerRef.current;
          if (!ownerIdentity || !controllerOwnerScope) {
            return;
          }
          const context = await requireBackendSession(ownerIdentity);
          const next = await fetchSocialLinkState({
            apiUrl: env.apiUrl,
            backendAccessToken: context.backendAccessToken,
          });
          await assertBackendSessionOwner(context.sessionStore, ownerIdentity);
          if (!cancelled && mountedRef.current) {
            setState(next);
          }
        } catch {
          // A failed status read must not blank the section: the rows retain
          // the last trustworthy state and a later focus retries server truth.
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [backendSupported, controllerOwnerScope, env.apiUrl]),
  );

  const isProviderSupported = useCallback(
    (provider: SocialLinkProvider) =>
      resolveSocialLinkProviderSupport(provider, {
        accountDataSource: env.accountDataSource,
        googleIosClientId:
          process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID?.trim() ?? "",
        googleWebClientId:
          process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID?.trim() ?? "",
        nativeFacebookConfigured: isNativeFacebookSignInEnabled(),
        platform: Platform.OS,
      }),
    [env.accountDataSource],
  );

  const run = useCallback(
    async (
      provider: SocialLinkProvider,
      operation: (args: {
        apiUrl: string;
        expectedIdentity: MobileSessionIdentity;
      }) => Promise<SocialLinkState>,
      success: SocialLinkOutcome,
    ): Promise<SocialLinkOutcome> => {
      if (!backendSupported) {
        return { status: "failed", code: "UNSUPPORTED_PLATFORM" };
      }
      const ownerIdentity = controllerOwnerRef.current;
      if (!ownerIdentity) {
        return { status: "failed", code: "SESSION_REAUTH_REQUIRED" };
      }
      setBusyProvider(provider);
      try {
        const next = await operation({
          apiUrl: env.apiUrl,
          expectedIdentity: ownerIdentity,
        });
        if (mountedRef.current) {
          setState(next);
        }
        return success;
      } catch (error) {
        return toSocialLinkOutcome(error);
      } finally {
        if (mountedRef.current) {
          setBusyProvider(null);
        }
      }
    },
    [backendSupported, env.apiUrl],
  );

  const link = useCallback(
    (provider: SocialLinkProvider) => {
      if (!isProviderSupported(provider)) {
        return Promise.resolve({
          status: "failed",
          code: "UNSUPPORTED_PLATFORM",
        } as const);
      }
      return run(
        provider,
        (args) =>
          acquireCredentialAndLink(provider, {
            ...args,
            requestProof: requestProofRef.current,
            requestTelegramAgain: requestTelegramAgainRef.current,
          }),
        {
          status: "linked",
        },
      );
    },
    [isProviderSupported, run],
  );

  const unlink = useCallback(
    (provider: SocialLinkProvider) =>
      run(
        provider,
        async ({ apiUrl, expectedIdentity }) => {
          const context = await requireBackendSession(expectedIdentity);
          const next = await unlinkSocialAccount({
            apiUrl,
            backendAccessToken: context.backendAccessToken,
            provider,
          });
          await assertBackendSessionOwner(
            context.sessionStore,
            expectedIdentity,
          );
          return next;
        },
        { status: "unlinked" },
      ),
    [run],
  );

  return useMemo(
    () => ({ busyProvider, isProviderSupported, link, state, unlink }),
    [busyProvider, isProviderSupported, link, state, unlink],
  );
}
