import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform } from "react-native";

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
import {
  toSocialLinkOutcome,
  type SocialLinkOutcome,
} from "@mobile/account/socialLinkOutcome";
import { getMobileEnv } from "@mobile/config/env";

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
  /**
   * False in fixtures builds and on native. The design-parity fixture build has
   * no backend to link against, and all three credential flows are web-only —
   * claiming otherwise would put a button in front of members that cannot work.
   */
  isSupported: boolean;
  link: (provider: SocialLinkProvider) => Promise<SocialLinkOutcome>;
  state: SocialLinkState;
  unlink: (provider: SocialLinkProvider) => Promise<SocialLinkOutcome>;
};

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
  if (!mobileSessionMatchesIdentity(await store.getSession(), expectedIdentity)) {
    throw new SocialLinkError("SESSION_REAUTH_REQUIRED");
  }
}

async function acquireCredentialAndLink(
  provider: SocialLinkProvider,
  args: { apiUrl: string; expectedIdentity: MobileSessionIdentity },
): Promise<SocialLinkState> {
  if (provider === "google" || provider === "facebook") {
    const { requestFirebaseSocialLinkToken } = await import(
      "@mobile/auth/firebaseSocialLinkAuth"
    );
    const idToken = await requestFirebaseSocialLinkToken(provider);
    const context = await requireBackendSession(args.expectedIdentity);
    const next = await linkFirebaseSocialAccount({
      apiUrl: args.apiUrl,
      backendAccessToken: context.backendAccessToken,
      idToken,
    });
    await assertBackendSessionOwner(context.sessionStore, args.expectedIdentity);
    return next;
  }

  if (provider === "telegram") {
    const { getTelegramBotUsername, requestTelegramLogin } = await import(
      "@mobile/auth/telegramLogin"
    );
    const botUsername = getTelegramBotUsername();
    if (!botUsername) {
      throw new SocialLinkError("PROVIDER_UNAVAILABLE");
    }
    const payload = await requestTelegramLogin(botUsername);
    const context = await requireBackendSession(args.expectedIdentity);
    const next = await linkTelegramAccount({
      apiUrl: args.apiUrl,
      backendAccessToken: context.backendAccessToken,
      payload,
    });
    await assertBackendSessionOwner(context.sessionStore, args.expectedIdentity);
    return next;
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
    const context = await requireBackendSession(args.expectedIdentity);
    const next = await linkLineAccount({
      apiUrl: args.apiUrl,
      backendAccessToken: context.backendAccessToken,
      idLine: profile.userId,
      lineAccessToken: accessToken,
    });
    await assertBackendSessionOwner(context.sessionStore, args.expectedIdentity);
    clearPendingLineLinkOwnerScope();
    return next;
  } catch (error) {
    if (!(error instanceof LineLoginRedirectStartedError)) {
      clearPendingLineLinkOwnerScope();
    }
    throw error;
  }
}

export function useSocialLinks(): SocialLinkController {
  const env = getMobileEnv();
  const isSupported = Platform.OS === "web" && env.accountDataSource === "backend";
  const sessionSnapshot = useMobileSessionSnapshot();
  const snapshotIdentity = resolveMobileSessionIdentity(sessionSnapshot);
  const controllerOwnerRef = useRef(snapshotIdentity);
  if (!controllerOwnerRef.current && snapshotIdentity) {
    controllerOwnerRef.current = snapshotIdentity;
  }
  const controllerOwnerScope = resolveMobileSessionAccountScope(
    controllerOwnerRef.current,
  );
  const [state, setState] = useState<SocialLinkState>(EMPTY_STATE);
  const [busyProvider, setBusyProvider] = useState<SocialLinkProvider | null>(null);
  // Guards a setState after unmount — a popup flow can outlive the screen.
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!isSupported) {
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
        // A failed status read must not blank the section: the rows stay
        // unlinked (their pre-#810-style honest default) and any action the
        // member takes surfaces the real error then.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [controllerOwnerScope, env.apiUrl, isSupported]);

  const run = useCallback(
    async (
      provider: SocialLinkProvider,
      operation: (args: {
        apiUrl: string;
        expectedIdentity: MobileSessionIdentity;
      }) => Promise<SocialLinkState>,
      success: SocialLinkOutcome,
    ): Promise<SocialLinkOutcome> => {
      if (!isSupported) {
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
    [env.apiUrl, isSupported],
  );

  const link = useCallback(
    (provider: SocialLinkProvider) =>
      run(provider, (args) => acquireCredentialAndLink(provider, args), {
        status: "linked",
      }),
    [run],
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
    () => ({ busyProvider, isSupported, link, state, unlink }),
    [busyProvider, isSupported, link, state, unlink],
  );
}
