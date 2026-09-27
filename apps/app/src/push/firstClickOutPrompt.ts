/**
 * First click-out push pre-prompt: pure policy (Welcome & Get started D7,
 * owner 2026-09-27).
 *
 * - One pre-prompt the first time the member comes back to the app after a
 *   cashback click-out. It is about *confirmed* cashback only: that is the one
 *   money event push delivers (`cashback.tracked` is email-only in
 *   apps/api/src/notification/notification-event.catalog.ts).
 * - "Not now" earns exactly one more ask, on a click-out at least 7 days after
 *   the first ask. After that, and after "Turn on" whatever the OS answers,
 *   push is only ever switched on from Account Settings.
 * - A return is the app coming back from the background in the same JS
 *   session as the click-out. A cold start is never a return: a click-out
 *   stored by an earlier session is spent at launch, however recent, so an
 *   old shop can never raise the sheet at the next launch.
 * - It asks on Home only. The return usually lands on the shop screen, so it
 *   waits for Home during the visit that followed the return; a visit that ends
 *   (the app goes to the background again) before Home spends the click-out.
 * - One return is one chance. A return that cannot ask on Home (consent still
 *   open, permission already decided) spends that click-out, so an unrelated
 *   foreground later can never raise the sheet out of context. An overlay on
 *   screen (the Terms notice or its status re-poll, another prompt) is not an
 *   answer: the host waits for it to close during the same visit, and only the
 *   visit ending spends the click-out.
 * - Never beside the analytics consent alert: the member must have answered
 *   consent in an earlier session, so the two never share a session.
 * - Native only. The OS dialog opens only after "Turn on".
 *
 * Also the tiny click-out signal `trackAffiliateLinkOpened` calls. It has no
 * imports so the click-out money path stays light, and it never throws.
 */

import type { PeekPushPermissionStatus } from "@mobile/push/peekPushPermission";

export const FIRST_CLICK_OUT_PROMPT_CONTEXT = "first_click_out";
export const FIRST_CLICK_OUT_PROMPT_STORAGE_KEY =
  "gogocash.push.firstClickOutPrompt.v1";
export const PUSH_PRE_PROMPT_REASK_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
/** The first ask plus the one re-ask. */
export const PUSH_PRE_PROMPT_MAX_OFFERS = 2;

/** English values are `tc()` lookup keys (mobile-overlay th/vi). */
export const PUSH_PRE_PROMPT_COPY = {
  title: "Get told when your cashback is confirmed",
  body: "Turn on notifications and we will let you know when a store confirms your cashback.",
  previewTitle: "Cashback confirmed",
  previewBody: "It is now part of your withdrawable balance.",
  turnOn: "Turn on",
  notNow: "Not now",
  footnote: "You can turn this off anytime in Settings.",
} as const;

export type FirstClickOutPromptRecord = {
  /** Latest cashback click-out still waiting for its return; null when none. */
  readonly pendingClickOutAt: number | null;
  /** Pre-prompts shown so far, 0..PUSH_PRE_PROMPT_MAX_OFFERS. */
  readonly offers: number;
  readonly lastOfferAt: number | null;
  /** The member tapped Turn on. The pre-prompt never shows again. */
  readonly done: boolean;
};

export const EMPTY_FIRST_CLICK_OUT_PROMPT_RECORD: FirstClickOutPromptRecord = {
  pendingClickOutAt: null,
  offers: 0,
  lastOfferAt: null,
  done: false,
};

function isTimestampOrNull(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isFinite(value));
}

/** Anything damaged reads as a fresh record rather than a guess. */
export function parseFirstClickOutPromptRecord(
  raw: unknown,
): FirstClickOutPromptRecord {
  if (typeof raw !== "string" || raw === "") {
    return EMPTY_FIRST_CLICK_OUT_PROMPT_RECORD;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return EMPTY_FIRST_CLICK_OUT_PROMPT_RECORD;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return EMPTY_FIRST_CLICK_OUT_PROMPT_RECORD;
  }
  const value = parsed as Record<string, unknown>;
  const { offers, done, pendingClickOutAt, lastOfferAt } = value;
  if (
    typeof offers !== "number" ||
    !Number.isInteger(offers) ||
    offers < 0 ||
    typeof done !== "boolean" ||
    !isTimestampOrNull(pendingClickOutAt) ||
    !isTimestampOrNull(lastOfferAt)
  ) {
    return EMPTY_FIRST_CLICK_OUT_PROMPT_RECORD;
  }
  return {
    pendingClickOutAt,
    offers: Math.min(offers, PUSH_PRE_PROMPT_MAX_OFFERS),
    lastOfferAt,
    done,
  };
}

export function serializeFirstClickOutPromptRecord(
  record: FirstClickOutPromptRecord,
): string {
  return JSON.stringify(record);
}

function isFinished(record: FirstClickOutPromptRecord): boolean {
  return record.done || record.offers >= PUSH_PRE_PROMPT_MAX_OFFERS;
}

/** A successful cashback click-out. Ignored once the pre-prompt is finished. */
export function recordCashbackClickOut(
  record: FirstClickOutPromptRecord,
  now: number,
): FirstClickOutPromptRecord {
  if (isFinished(record)) return record;
  return { ...record, pendingClickOutAt: now };
}

/**
 * The app started cold. A click-out stored by an earlier JS session is never a
 * return (the member's visit to that store is over), so it is spent. Returns
 * the same record when nothing was pending, so the caller can skip the write.
 */
export function recordAppColdStart(
  record: FirstClickOutPromptRecord,
): FirstClickOutPromptRecord {
  return record.pendingClickOutAt === null
    ? record
    : { ...record, pendingClickOutAt: null };
}

export function recordPushPrePromptAnswer(
  record: FirstClickOutPromptRecord,
  answer: "turn_on" | "not_now",
): FirstClickOutPromptRecord {
  return answer === "turn_on" ? { ...record, done: true } : record;
}

export type PushPrePromptReturnInput = {
  readonly platform: string;
  /** App-chrome `feature.welcome_v2` is live for the member's market. */
  readonly welcomeV2Live: boolean;
  readonly signedIn: boolean;
  /** Peeked without prompting. Only "undetermined" can still reach the OS dialog. */
  readonly osPermission: PeekPushPermissionStatus;
  /** A PDPA analytics decision was already on record when this check ran. */
  readonly consentDecided: boolean;
  /** The native consent alert ran (or is running) in this JS session. */
  readonly consentAlertShownThisSession: boolean;
  /** The consent alert's blockers: the app-open popup, the Terms notice, sign-in or another prompt. */
  readonly overlayOnScreen: boolean;
  readonly now: number;
  readonly record: FirstClickOutPromptRecord;
};

export type PushPrePromptDecision = {
  readonly offer: boolean;
  /** For `push_permission_*` `is_reprompt`. */
  readonly isReprompt: boolean;
  /** Persist this whatever the decision. */
  readonly record: FirstClickOutPromptRecord;
};

/** Decide at the member's return from a click-out, once Home is focused. */
export function decidePushPrePromptOnReturn(
  input: PushPrePromptReturnInput,
): PushPrePromptDecision {
  const { record } = input;
  const pending = record.pendingClickOutAt;
  if (pending === null) {
    return { offer: false, isReprompt: false, record };
  }
  const spent: FirstClickOutPromptRecord = { ...record, pendingClickOutAt: null };
  const isReprompt = record.offers > 0;
  const dueByTime =
    !isReprompt ||
    (record.lastOfferAt !== null &&
      pending - record.lastOfferAt >= PUSH_PRE_PROMPT_REASK_AFTER_MS);
  const offer =
    (input.platform === "ios" || input.platform === "android") &&
    input.welcomeV2Live &&
    input.signedIn &&
    input.osPermission === "undetermined" &&
    input.consentDecided &&
    !input.consentAlertShownThisSession &&
    !input.overlayOnScreen &&
    !isFinished(record) &&
    dueByTime;
  if (!offer) {
    return { offer: false, isReprompt, record: spent };
  }
  return {
    offer: true,
    isReprompt,
    record: { ...spent, offers: record.offers + 1, lastOfferAt: input.now },
  };
}

// --- Click-out signal -------------------------------------------------------

let latestClickOutAt: number | null = null;
const clickOutListeners = new Set<(at: number) => void>();

/**
 * Called from `trackAffiliateLinkOpened`, which runs only after a click-out
 * really opened. NEVER THROWS: that is the affiliate money path.
 */
export function noteCashbackClickOut(now: number = Date.now()): void {
  try {
    latestClickOutAt = now;
    for (const listener of clickOutListeners) {
      try {
        listener(now);
      } catch {
        // A pre-prompt bug must never break an earning journey.
      }
    }
  } catch {
    // Same containment for anything above.
  }
}

export function readLatestCashbackClickOut(): number | null {
  return latestClickOutAt;
}

export function subscribeCashbackClickOuts(
  listener: (at: number) => void,
): () => void {
  clickOutListeners.add(listener);
  return () => {
    clickOutListeners.delete(listener);
  };
}

export function resetCashbackClickOutSignalForTests(): void {
  latestClickOutAt = null;
  clickOutListeners.clear();
}
