import { useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  STEP_UP_BODY_COPY,
  STEP_UP_ERROR_COPY,
  STEP_UP_SUPPORT_COPY,
  type AddSignInPurpose,
} from "@mobile/auth/addSignInProof";
import {
  abandonLineProof,
  runLineProofReturnOnce,
  type LineProofFailure,
  type LineProofReturnResult,
} from "@mobile/auth/lineProofFlow";
import {
  LINE_PROOF_DEFAULT_RETURN_PATH,
  peekLineProofMarker,
} from "@mobile/auth/lineWebProof";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { useCopy } from "@mobile/i18n/useCopy";

/**
 * How long the page waits before it offers "Start again". Only the BUTTON is
 * timed: nothing here, and nothing in the flow, clears state on a timer, because
 * a slow link can still have a navigation on its way.
 */
const START_AGAIN_AFTER_MS = 15_000;

type FailedResult = Extract<LineProofReturnResult, { kind: "failed" }>;

const FAILURE_COPY: Record<
  Exclude<LineProofFailure, "cannot-confirm">,
  string
> = {
  expired: STEP_UP_ERROR_COPY.FRESH_SIGN_IN_REQUIRED,
  mismatch: STEP_UP_ERROR_COPY.SIGN_IN_MISMATCH,
  // No session, or another account's, when LINE sent the member back.
  session: STEP_UP_ERROR_COPY.SESSION_REAUTH_REQUIRED,
  // Retrying cannot help until the updated Terms are accepted.
  terms: STEP_UP_ERROR_COPY.TERMS_REACCEPTANCE_REQUIRED,
  unavailable: STEP_UP_ERROR_COPY.AUTH_SERVICE_UNAVAILABLE,
};

// A trip with no known purpose (no marker) gets the generic add wording.
const GENERIC_PURPOSE: AddSignInPurpose = "social_link";

/**
 * #3670 s3c-1: where LINE returns to after "confirm it's you" on the web
 * (`/auth/line-callback?intent=proof`). The flow does the work; this page shows
 * what it is doing and, when it fails, why, in the words the confirm sheet
 * already ships. It never starts a sign-in and never sends the member to the
 * sign-in screen.
 */
export function CustomerLineProofCallbackScreen({
  arrivedWithReturnParams = false,
}: {
  /**
   * Whether the document arrived with LIFF return parameters: the route reads it
   * when its module is evaluated, before the router can clean the address bar.
   */
  arrivedWithReturnParams?: boolean;
}) {
  const { replace } = useRouter();
  const tc = useCopy();
  // Read once, before the flow spends the marker: the add's own words and the
  // path to go back to.
  const [pending] = useState(() => {
    const marker = peekLineProofMarker();
    return {
      purpose: marker?.purpose ?? null,
      returnPath: marker?.returnPath ?? LINE_PROOF_DEFAULT_RETURN_PATH,
    };
  });
  const [failure, setFailure] = useState<FailedResult | null>(null);
  const [showStartAgain, setShowStartAgain] = useState(false);
  const completionRef = useRef<Promise<LineProofReturnResult> | null>(null);

  useEffect(() => {
    let cancelled = false;
    const completion = (completionRef.current ??= runLineProofReturnOnce({
      arrivedWithReturnParams,
    }));
    void completion.then((answer) => {
      if (cancelled) {
        return;
      }
      if (answer.kind === "proof") {
        // A soft navigation: a hard document load would drop the held proof.
        replace(answer.returnPath as never);
      } else if (answer.kind === "failed") {
        setFailure(answer);
      }
      // "navigating": the page is leaving for the final load. Keep waiting.
    });
    return () => {
      cancelled = true;
    };
  }, [arrivedWithReturnParams, replace]);

  useEffect(() => {
    const timer = setTimeout(
      () => setShowStartAgain(true),
      START_AGAIN_AFTER_MS,
    );
    return () => clearTimeout(timer);
  }, []);

  const returnPath = failure?.returnPath ?? pending.returnPath;

  const startAgain = useCallback(async () => {
    try {
      await abandonLineProof();
    } catch {
      // The next start clears again, and refuses to start if it cannot.
    }
    replace(returnPath as never);
  }, [replace, returnPath]);

  const backToProfile = useCallback(() => {
    replace(returnPath as never);
  }, [replace, returnPath]);

  const purpose = failure?.purpose ?? pending.purpose ?? GENERIC_PURPOSE;
  const startAgainAction = { label: tc("Start again"), onPress: startAgain };

  let body: string = STEP_UP_BODY_COPY[purpose];
  let action: { label: string; onPress: () => void } | undefined =
    showStartAgain ? startAgainAction : undefined;
  if (failure) {
    if (failure.reason === "cannot-confirm") {
      body = STEP_UP_SUPPORT_COPY[purpose];
      action = { label: tc("Back to profile"), onPress: backToProfile };
    } else {
      body = FAILURE_COPY[failure.reason];
      action = startAgainAction;
    }
  }

  return (
    <CustomerRouteState
      action={action}
      body={tc(body)}
      loadingPresentation="status"
      testID="line-proof-callback-state"
      title={tc("Confirm it's you")}
      variant={failure ? "error" : "loading"}
    />
  );
}
