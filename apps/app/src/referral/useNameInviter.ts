import { useCallback, useEffect, useRef, useState } from "react";

import { trackReferralInviterNamed } from "@mobile/analytics/events";
import { resolveMobileSessionAccountScope } from "@mobile/auth/session";
import { useMobileSessionHydrated } from "@mobile/auth/useMobileSessionHydrated";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import {
  isCompleteInviteCode,
  lookUpInviter,
  normalizeInviteCode,
} from "@mobile/auth/inviterLookup";
import { getMobileEnv } from "@mobile/config/env";

import {
  nameMyInviter,
  type NameInviterRefusal,
  type NameInviterResult,
  type NameInviterSource,
} from "./nameInviterClient";
import {
  readNameInviterMemory,
  rememberNameInviterResolved,
  rememberNameInviterSkipped,
} from "./nameInviterMemory";

/** Long enough that a six-character code is typed, short enough to feel live. */
const LOOKUP_DEBOUNCE_MS = 400;

/** The short-link form members share, `...?ref=K7M2QX` (pendingReferral.ts). */
const REF_PARAM_PATTERN = /[?&]ref=([^&#\s]+)/i;

/**
 * A pasted invite link becomes its code; anything else is kept as typed, in
 * capitals. Only the `ref=` form carries a code the lookup can check.
 */
function extractInviteCode(text: string): string {
  let decoded = text;
  try {
    decoded = decodeURIComponent(text);
  } catch {
    // Malformed percent-encoding: read the raw text.
  }
  const fromLink = REF_PARAM_PATTERN.exec(decoded)?.[1];
  return (fromLink ?? text).toUpperCase();
}

export type NameInviterLookup = "idle" | "checking" | "found" | "missed";

/**
 * What the card says after Confirm. `done` closes the question (the entry UI
 * collapses to the sentence); `retry` keeps the field so the member can fix
 * the code or try again.
 */
export type NameInviterFeedback =
  | { kind: "success"; inviterName: string | null }
  | { kind: "closed"; reason: "already_referred" | "window_closed" }
  | {
      kind: "retry";
      reason:
        | Exclude<NameInviterRefusal, "already_referred" | "window_closed">
        | "unknown";
    }
  | { kind: "retry"; reason: "rate_limited" | "error" };

export type UseNameInviterOptions = {
  source: NameInviterSource;
  /** Injectable for tests; production posts to our own backend. */
  submit?: typeof nameMyInviter;
  /** Injectable for tests; production uses the public inviter lookup. */
  lookUp?: typeof lookUpInviter;
};

function outcomeOf(result: NameInviterResult) {
  if (result.kind === "named") return "named" as const;
  if (result.kind === "refused") return result.reason ?? ("refused" as const);
  return result.kind;
}

function feedbackOf(
  result: NameInviterResult,
  inviterName: string | null,
): NameInviterFeedback {
  switch (result.kind) {
    case "named":
      return { kind: "success", inviterName };
    case "rate_limited":
      return { kind: "retry", reason: "rate_limited" };
    case "error":
      return { kind: "retry", reason: "error" };
    case "refused":
      if (
        result.reason === "already_referred" ||
        result.reason === "window_closed"
      ) {
        return { kind: "closed", reason: result.reason };
      }
      return { kind: "retry", reason: result.reason ?? "unknown" };
  }
}

/*
 * One hook behind both places the friend is asked "Did a friend invite you?":
 * the post-signup card on You're in and the row on the Referral page.
 *
 * - The code is checked live against the public lookup (debounced, one request
 *   per settled code, a late answer never overwrites a newer one), so the
 *   friend sees WHO before confirming.
 * - Confirm posts the code; every answer maps to its own sentence.
 * - An answer that closes the question (named, already has an inviter, window
 *   closed) is remembered on the device, for this account only, so neither
 *   surface asks this member again. Skip is remembered too, but only hides the
 *   post-signup card. Another member signing in on the same phone is asked
 *   afresh.
 */
export function useNameInviter({
  source,
  submit = nameMyInviter,
  lookUp = lookUpInviter,
}: UseNameInviterOptions) {
  const [hydrated, setHydrated] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [typed, setTyped] = useState("");
  const [lookup, setLookup] = useState<NameInviterLookup>("idle");
  const [inviterName, setInviterName] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<NameInviterFeedback | null>(null);
  const requestRef = useRef(0);
  const session = useMobileSessionSnapshot();
  const sessionHydrated = useMobileSessionHydrated();
  // Whose answer this is. Native reads the session asynchronously, so wait for
  // it rather than read (and show) another account's memory first.
  const account = resolveMobileSessionAccountScope(session);
  const sessionKnown = sessionHydrated || session !== null;

  useEffect(() => {
    setHydrated(false);
    if (!sessionKnown) return;
    let alive = true;
    void readNameInviterMemory(account).then((memory) => {
      if (!alive) return;
      setHidden(
        memory.resolved || (source === "post_signup" && memory.skipped),
      );
      setHydrated(true);
    });
    return () => {
      alive = false;
    };
  }, [account, sessionKnown, source]);

  const code = normalizeInviteCode(typed);
  const ready = isCompleteInviteCode(code);

  useEffect(() => {
    if (!ready) {
      requestRef.current += 1;
      setLookup("idle");
      setInviterName(null);
      return;
    }
    const ticket = ++requestRef.current;
    setLookup("checking");
    setInviterName(null);
    const timer = setTimeout(() => {
      void lookUp({ apiUrl: getMobileEnv().apiUrl, code }).then((found) => {
        if (ticket !== requestRef.current) return;
        setInviterName(found?.username ?? null);
        setLookup(found ? "found" : "missed");
      });
    }, LOOKUP_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [code, lookUp, ready]);

  const onChangeText = useCallback((text: string) => {
    setTyped(extractInviteCode(text));
    // A new code is a new question: the last answer no longer applies.
    setFeedback(null);
  }, []);

  const done = feedback?.kind === "success" || feedback?.kind === "closed";
  const canConfirm = ready && lookup !== "checking" && !submitting && !done;

  const confirm = useCallback(() => {
    if (!canConfirm) return;
    setSubmitting(true);
    setFeedback(null);
    const nameAtSubmit = inviterName;
    void Promise.resolve()
      .then(() => submit({ apiUrl: getMobileEnv().apiUrl, code, source }))
      .catch((): NameInviterResult => ({ kind: "error" }))
      .then((result) => {
        setSubmitting(false);
        const next = feedbackOf(result, nameAtSubmit);
        setFeedback(next);
        if (next.kind === "success" || next.kind === "closed") {
          rememberNameInviterResolved(account);
        }
        try {
          trackReferralInviterNamed({ source, outcome: outcomeOf(result) });
        } catch {
          // Analytics never costs the member their answer.
        }
      });
  }, [account, canConfirm, code, inviterName, source, submit]);

  const skip = useCallback(() => {
    setHidden(true);
    rememberNameInviterSkipped(account);
    try {
      trackReferralInviterNamed({ source, outcome: "skipped" });
    } catch {
      // Analytics never costs the member their answer.
    }
  }, [account, source]);

  return {
    /** False until this account's memory is read; render nothing before then. */
    hydrated,
    /** Resolved earlier, or skipped (post-signup card only). */
    hidden,
    typed,
    onChangeText,
    lookup,
    inviterName,
    canConfirm,
    submitting,
    feedback,
    /** The question is answered: show only the feedback sentence. */
    done,
    confirm,
    skip,
  };
}
