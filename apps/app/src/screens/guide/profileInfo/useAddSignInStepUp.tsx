import {
  type ReactElement,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { Platform } from "react-native";

import {
  resolveProfileEmail,
  resolveProfilePhone,
} from "@mobile/account/profileIdentity";
import {
  isRestrictedInAppBrowser,
  openUrlInExternalBrowser,
} from "@mobile/account/socialLinkInAppBrowser";
import {
  isWebLineExternalBrowserBreakout,
  type RequestStepUpProof,
  type RequestTelegramAgain,
  resolveStepUpMethodSupport,
  type StepUpMethodSupportContext,
  type StepUpProofRequest,
} from "@mobile/auth/addSignInProof";
import { resolveLineLoginOrigin } from "@mobile/auth/canonicalWebOrigin";
import { isLineProofConfigured } from "@mobile/auth/lineLogin";
import { isLineInAppBrowser } from "@mobile/auth/lineMiniApp";
import {
  beginLineProofConfirm,
  isWebLineProofOrigin,
  LineProofStartError,
} from "@mobile/auth/lineProofFlow";
import {
  dropHeldLineProof,
  getHeldLineProof,
  isLineWebProofPurpose,
  LINE_PROOF_DEFAULT_RETURN_PATH,
} from "@mobile/auth/lineWebProof";
import { sanitizeCallbackPath } from "@mobile/auth/routeGuard";
import {
  isMiniPayRuntime,
  signMiniPayReauthMessage,
} from "@mobile/auth/minipaySiwe";
import { isNativeFacebookSignInEnabled } from "@mobile/auth/nativeFacebookAuth";
import {
  isNativeLineSignInEnabled,
  logoutNativeLineAfterProof,
  requestNativeLineIdToken,
} from "@mobile/auth/nativeLineAuth";
import {
  resolveMobileSessionAccountScope,
  resolveMobileSessionIdentity,
  type MobileSession,
} from "@mobile/auth/session";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import {
  getTelegramBotId,
  isTelegramLoginConfigured,
  requestTelegramLogin,
  type TelegramAuthPayload,
} from "@mobile/auth/telegramLogin";
import { isTelegramMiniAppLaunch } from "@mobile/auth/telegramMiniApp";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import { GuideSheetPresence } from "@mobile/design/guide/GuideSheet";

import { createAddSignInStepUpFlow } from "./addSignInStepUpFlow";
import {
  type AddSignInStepUpActions,
  AddSignInStepUpSheet,
  TelegramAgainSheet,
} from "./AddSignInStepUpSheet";
import { toAccountPhoneE164 } from "./phoneChangeFlow";

// Firebase loads on use, as the change-email and change-phone sheets do.
const loadEmailPasswordAuth = () => import("@mobile/auth/emailPasswordAuth");
const loadFirebasePhoneAuth = () => import("@mobile/auth/firebasePhoneAuth");
let webFacebookAuth: Promise<
  typeof import("@mobile/auth/firebaseSocialLinkAuth")
> | null = null;
/** Warmed when the sheet opens, so the Facebook pop-up opens within the tap. */
const loadWebFacebookAuth = () =>
  (webFacebookAuth ??= import("@mobile/auth/firebaseSocialLinkAuth"));

const lower = (value: unknown) =>
  typeof value === "string" ? value.trim().toLowerCase() : "";

/** The sheet's actions for the account signed in now and this add route. */
function stepUpActionsFor(
  session: MobileSession | null,
  request: StepUpProofRequest,
): AddSignInStepUpActions {
  const env = getMobileEnv();
  const email = lower(resolveProfileEmail(session));
  const phone = resolveProfilePhone(session).trim();
  const identity = resolveMobileSessionIdentity(session);
  const ownerScope = resolveMobileSessionAccountScope(identity);
  const webLine = request.webLine;
  const currentHref =
    Platform.OS === "web" && typeof window !== "undefined"
      ? window.location.href
      : "";
  const userAgent =
    Platform.OS === "web" && typeof navigator !== "undefined"
      ? navigator.userAgent
      : "";
  const supportContext: StepUpMethodSupportContext = {
    hasEmail: email !== "",
    hasPhone: toAccountPhoneE164(phone) !== "",
    miniPayRuntime: isMiniPayRuntime(),
    nativeFacebookConfigured: isNativeFacebookSignInEnabled(),
    // #3670 s3b: the same check as the native LINE sign-in button.
    nativeLineConfigured: isNativeLineSignInEnabled(),
    platform: Platform.OS,
    purpose: request.purpose,
    restrictedInAppBrowser:
      Platform.OS === "web" && isRestrictedInAppBrowser(userAgent),
    telegramLoginConfigured: isTelegramLoginConfigured(),
    telegramMiniApp: isTelegramMiniAppLaunch(),
    webLineOriginMatches:
      Platform.OS === "web" && isWebLineProofOrigin(currentHref),
    webLineProofConfigured: Platform.OS === "web" && isLineProofConfigured(),
    webLineRequestAllowed: Boolean(webLine && ownerScope),
  };
  return {
    email,
    openLineInExternalBrowser:
      Platform.OS === "web" && webLine
        ? () => {
            if (!currentHref) return Promise.resolve(false);
            const safePath = sanitizeCallbackPath(
              webLine.returnPath,
              LINE_PROOF_DEFAULT_RETURN_PATH,
            );
            const origin = resolveLineLoginOrigin(currentHref);
            return openUrlInExternalBrowser(`${origin}${safePath}`, {
              userAgent,
            });
          }
        : undefined,
    phone,
    start: (sendSms) => {
      // #3670 review F3: this sheet's release logs out only the LINE login its
      // own sign-in began, and only while no newer LINE login has begun. The
      // sheet runs one call at a time (its inFlightRef), so the last sign-in
      // made by this flow is the one its release belongs to.
      let proofLogin: Promise<string> | null = null;
      return createAddSignInStepUpFlow({
        accountDataSource: env.accountDataSource,
        apiUrl: env.apiUrl,
        canOpenLineInExternalBrowser: () =>
          isWebLineExternalBrowserBreakout({
            ...supportContext,
            lineInAppBrowser: isLineInAppBrowser(userAgent),
          }),
        confirmSms: async (confirmation, code, options) =>
          (await loadFirebasePhoneAuth()).confirmPhoneOtp(
            confirmation,
            code,
            options,
          ),
        email,
        getStore: () => getSharedSessionStore(),
        isMethodSupported: (method) =>
          resolveStepUpMethodSupport(method, supportContext),
        owner: {
          accessToken: identity?.accessToken ?? "",
          accountId: identity?.accountId ?? null,
        },
        phone,
        purpose: request.purpose,
        sendSms,
        signInWithEmail: async (address, password) =>
          (await loadEmailPasswordAuth()).signInWithEmail(address, password),
        signInWithFacebook: async () => {
          if (Platform.OS === "web") {
            return {
              idToken: await (
                await loadWebFacebookAuth()
              ).requestFirebaseSocialLinkToken("facebook"),
            };
          }
          return (
            await import("@mobile/auth/nativeFacebookAuth")
          ).signInWithNativeFacebook();
        },
        // #3670 s3a: sign-in's Telegram pop-up, with the numeric bot id.
        signInWithTelegram: () => requestTelegramLogin(getTelegramBotId()),
        // #3670 s3a: MiniPay signs the proof nonce; nothing is kept.
        signWithMiniPay: (nonce) => signMiniPayReauthMessage(nonce),
        // #3670 s3b (native) and s3c-1b (web): on native, a proof-only LINE
        // SDK login; on web, clears proof LIFF state, writes the marker and
        // leaves for LINE through the dedicated proof LIFF app.
        signInWithLine: async () => {
          if (Platform.OS === "web") {
            if (!webLine || !ownerScope) {
              throw new LineProofStartError("not-configured");
            }
            return beginLineProofConfirm({
              addId: webLine.addId,
              ownerScope,
              purpose: request.purpose,
              returnPath: webLine.returnPath,
            });
          }
          proofLogin = requestNativeLineIdToken();
          return { idToken: await proofLogin };
        },
        // #3670: on native, that login's own LINE session goes once the proof
        // request has settled; on web, beginLineProofConfirm clears LIFF state.
        releaseLine: () =>
          Platform.OS === "web" || !proofLogin
            ? Promise.resolve()
            : logoutNativeLineAfterProof(proofLogin),
      });
    },
  };
}

/**
 * #4417 and #3670: one "Confirm it's you" sheet per page. `requestProof`
 * opens it for one add and resolves with the proof, or null when the member
 * closes it. #4417 s3d: `requestTelegramAgain` opens the short step that asks
 * a Telegram link's member to sign in to Telegram once more; it resolves with
 * that confirmation, or null when they close it. Render `sheet` once on the
 * page. The proof is never kept in state.
 */
export function useAddSignInStepUp(): {
  requestProof: RequestStepUpProof;
  requestTelegramAgain: RequestTelegramAgain;
  sheet: ReactElement;
} {
  const session = useMobileSessionSnapshot();
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const [open, setOpen] = useState<
    | { key: number; kind: "proof"; request: StepUpProofRequest }
    | { key: number; kind: "telegramAgain" }
    | null
  >(null);
  const resolveRef = useRef<((proof: string | null) => void) | null>(null);
  // #4417 s3d: answers the Telegram step with Telegram's pop-up, started in the
  // member's tap, or with null.
  const resolveTelegramRef = useRef<
    ((started: Promise<TelegramAuthPayload> | null) => void) | null
  >(null);
  // The key of the last opening. It only goes up, so a sheet still sliding out
  // never shares a key with the next opening.
  const lastKeyRef = useRef(0);
  // The key of the opening that may still answer. A sheet from any other
  // opening answers nothing.
  const liveKeyRef = useRef(0);

  /** Whatever is open answers null: a new opening closes it, and so does the page going. */
  const closeLive = useCallback(() => {
    resolveRef.current?.(null);
    resolveRef.current = null;
    resolveTelegramRef.current?.(null);
    resolveTelegramRef.current = null;
  }, []);

  // A sheet still open when the page goes answers "closed": no add waits forever.
  useEffect(() => closeLive, [closeLive]);

  const requestProof = useCallback<RequestStepUpProof>(
    (request) => {
      // A second request closes the first.
      closeLive();
      // #3670 s3c-1b: on web, a matching proof already held in memory from a
      // LINE proof redirect skips the sheet — unless the server asked again
      // (spent/expired), in which case drop the stale held proof first.
      if (
        Platform.OS === "web" &&
        request.webLine &&
        !request.support &&
        isLineWebProofPurpose(request.purpose)
      ) {
        const ownerScope = resolveMobileSessionAccountScope(
          resolveMobileSessionIdentity(sessionRef.current),
        );
        if (ownerScope) {
          const key = {
            addId: request.webLine.addId,
            ownerScope,
            purpose: request.purpose,
          };
          if (request.again) {
            if (getHeldLineProof(key)) {
              dropHeldLineProof();
            }
          } else {
            const held = getHeldLineProof(key);
            if (held) {
              return Promise.resolve(held);
            }
          }
        }
      }
      if (Platform.OS === "web") void loadWebFacebookAuth();
      return new Promise<string | null>((resolve) => {
        lastKeyRef.current += 1;
        liveKeyRef.current = lastKeyRef.current;
        resolveRef.current = resolve;
        setOpen({ key: lastKeyRef.current, kind: "proof", request });
      });
    },
    [closeLive],
  );

  const requestTelegramAgain = useCallback<RequestTelegramAgain>(() => {
    closeLive();
    return new Promise<TelegramAuthPayload | null>((resolve) => {
      lastKeyRef.current += 1;
      liveKeyRef.current = lastKeyRef.current;
      resolveTelegramRef.current = resolve;
      setOpen({ key: lastKeyRef.current, kind: "telegramAgain" });
    });
  }, [closeLive]);

  /** Answers for the opening `key`, and only while that opening is the live one. */
  const settle = useCallback((key: number, proof: string | null) => {
    if (key !== liveKeyRef.current) return;
    const resolve = resolveRef.current;
    resolveRef.current = null;
    setOpen(null);
    resolve?.(proof);
  }, []);

  /**
   * #4417 s3d: the Telegram step answers once, and only while it is the live
   * opening. Telegram's pop-up starts right here, inside the member's tap, so
   * the browser lets it open. A second tap starts nothing.
   */
  const settleTelegram = useCallback((key: number, start: boolean) => {
    const resolve = resolveTelegramRef.current;
    if (key !== liveKeyRef.current || !resolve) return;
    resolveTelegramRef.current = null;
    setOpen(null);
    resolve(start ? requestTelegramLogin(getTelegramBotId()) : null);
  }, []);

  // Each host draws this element on every render, so the presence stays mounted
  // and the sheet slides out on close, as ProfileInfoGuide's sheets do.
  const sheet = (
    <GuideSheetPresence>
      {open?.kind === "proof" ? (
        <AddSignInStepUpSheet
          actions={stepUpActionsFor(sessionRef.current, open.request)}
          key={open.key}
          onClose={() => settle(open.key, null)}
          onProven={(proof) => settle(open.key, proof)}
          request={open.request}
        />
      ) : open?.kind === "telegramAgain" ? (
        <TelegramAgainSheet
          key={open.key}
          onClose={() => settleTelegram(open.key, false)}
          onContinue={() => settleTelegram(open.key, true)}
        />
      ) : null}
    </GuideSheetPresence>
  );
  return { requestProof, requestTelegramAgain, sheet };
}
