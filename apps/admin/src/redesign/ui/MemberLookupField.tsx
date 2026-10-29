"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
} from "react";

import {
  ADMIN_V2_MEMBER_LOOKUP_INVALID_MESSAGE,
  ADMIN_V2_MEMBER_LOOKUP_MAX_QUERY_LENGTH,
} from "@gogocash/contracts";
import type {
  AdminV2MemberLookupHit,
  AdminV2MemberLookupMatch,
} from "@gogocash/contracts";

import { lookupMember } from "@/lib/api/adminV2SharedApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import type { FrameIconName } from "../frame/frameIcons";
import { formatDateTimeLine } from "../format";
import Button from "./Button";
import FormField, { type FormFieldState } from "./FormField";
import IdCopy from "./IdCopy";
import MemberCell from "./MemberCell";
import StatusPill from "./StatusPill";

export type MemberLookupFieldProps = {
  /** Visible above the box: "Member". */
  label: string;
  /** The typed text. */
  value: string;
  onValueChange: (next: string) => void;
  /**
   * Called with the member when a lookup finds one (a frozen wallet or a
   * disabled account too: check `walletFrozen` and `status`), and with null as
   * soon as the text changes after that.
   */
  onMemberChange: (member: AdminV2MemberLookupHit | null) => void;
  /** The helper line before anything is found. */
  hint?: string;
  /** What a frozen wallet means on this page, after "Wallet frozen since …": "Can't receive rewards." */
  frozenNote?: string;
  disabled?: boolean;
};

/**
 * How long typing must pause before a lookup runs. The route allows 30
 * lookups a minute per admin (BE-05), so this waits a little longer than the
 * 300ms list searches do.
 */
const LOOKUP_PAUSE_MS = 400;

const MEMBER_ID = /^[0-9a-f]{24}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^\+?[\d\s\-()]+$/;

const DEFAULT_HINT =
  "An email, a phone number or a member ID. It is checked when you stop typing.";
// The Merge board's words (#4337, step 1).
const NOT_FOUND =
  "No member with this member ID, email or phone. Check it and try again.";
const AMBIGUOUS =
  "More than one member matches this. Search by member ID instead.";

const MATCH_WORDS: Record<AdminV2MemberLookupMatch, string> = {
  email: "email",
  phone: "phone number",
  user_id: "member ID",
};

/**
 * Whole enough to look up: a 24-character member ID, a full email, or a phone
 * number with at least 9 digits. The route matches exactly, so half a text
 * could only miss; waiting spends no lookup on it.
 */
function isWhole(q: string): boolean {
  if (q.length > ADMIN_V2_MEMBER_LOOKUP_MAX_QUERY_LENGTH) return false;
  if (MEMBER_ID.test(q)) return true;
  if (q.includes("@")) return EMAIL.test(q);
  return PHONE.test(q) && q.replace(/\D/g, "").length >= 9;
}

type Outcome =
  | { kind: "found"; member: AdminV2MemberLookupHit }
  | { kind: "none" }
  | { kind: "ambiguous" }
  | { kind: "failed"; message: string; retry: boolean };

/** One lookup: the text it was for, its number, and where it stands. */
type Check =
  | { q: string; id: number; kind: "looking" }
  | { q: string; id: number; kind: "done"; outcome: Outcome };

function statusOf(error: unknown): number | undefined {
  if (error && typeof error === "object" && "status" in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number") return status;
  }
  return undefined;
}

/**
 * A refusal (403), a bad text (400) or the rate limit (429) shows the API's
 * own words as they came; a server or network failure is "Could not look up".
 */
function failure(error: unknown): Outcome {
  const status = statusOf(error);
  const words = getApiErrorMessage(error);
  if (status !== undefined && status < 500) {
    return { kind: "failed", message: words, retry: status === 429 };
  }
  return {
    kind: "failed",
    message: `Could not look up the member. ${words}`,
    retry: true,
  };
}

type Look = {
  state: FormFieldState;
  icon?: FrameIconName;
  pill?: ReactNode;
  help: string;
};

/** The box's look and its helper line for what is known about the text. */
function lookFor(
  outcome: Outcome | null,
  tooLong: boolean,
  hint: string,
  frozenNote: string | undefined,
): Look {
  if (tooLong) {
    return { state: "invalid", help: ADMIN_V2_MEMBER_LOOKUP_INVALID_MESSAGE };
  }
  if (!outcome) return { state: "default", help: hint };
  if (outcome.kind === "none") {
    return { state: "invalid", icon: "crossCircle", help: NOT_FOUND };
  }
  if (outcome.kind === "ambiguous") {
    return { state: "invalid", icon: "crossCircle", help: AMBIGUOUS };
  }
  if (outcome.kind === "failed") {
    return { state: "invalid", help: outcome.message };
  }
  const { member } = outcome;
  if (member.walletFrozen) {
    const since = member.walletFrozenAt
      ? ` since ${formatDateTimeLine(member.walletFrozenAt)}`
      : "";
    return {
      state: "invalid",
      icon: "walletOff",
      pill: <StatusPill status="Freeze" />,
      help: `Wallet frozen${since}.${frozenNote ? ` ${frozenNote}` : ""}`,
    };
  }
  const found = `Member found by ${MATCH_WORDS[member.matchedBy]}.`;
  if (member.status === "disabled") {
    return {
      state: "default",
      pill: <StatusPill label="Disabled" tone="neutral" />,
      help: `${found} This account is disabled.`,
    };
  }
  return { state: "valid", icon: "tickCircle", help: found };
}

/**
 * The MemberLookupField card: one box for an email, a phone number or a member
 * ID (BE-05). It looks the member up by itself once typing pauses and the text
 * is whole, then shows found (the green tick, what matched, the member as a
 * MemberCell), not found, more than one, or wallet frozen (the Freeze pill and
 * since when). The route matches exactly, so there is never a list. The
 * helper line is a live region from the first render, and each lookup's answer
 * is a new node in it, so the same answer twice is announced twice. The area
 * under the box is busy while a lookup runs. It never logs the text.
 */
export default function MemberLookupField({
  label,
  value,
  onValueChange,
  onMemberChange,
  hint = DEFAULT_HINT,
  frozenNote,
  disabled = false,
}: MemberLookupFieldProps) {
  const inputId = useId();
  const [check, setCheck] = useState<Check | null>(null);
  const [attempt, setAttempt] = useState(0);
  const lookups = useRef(0);
  // The text the reported member was found for. Any other text, typed or set
  // by the page, reports null, so a page never acts on a member for old text.
  const reportedFor = useRef<string | null>(null);

  // The latest callback, for replies that land after a re-render.
  const latest = useRef(onMemberChange);
  useEffect(() => {
    latest.current = onMemberChange;
  });

  const q = value.trim();
  const tooLong = q.length > ADMIN_V2_MEMBER_LOOKUP_MAX_QUERY_LENGTH;
  const whole = isWhole(q);

  useEffect(() => {
    if (reportedFor.current !== null && reportedFor.current !== q) {
      reportedFor.current = null;
      latest.current(null);
    }
  }, [q]);

  useEffect(() => {
    if (!whole) return;
    // False once the text changes again: a late reply for old text is dropped.
    let current = true;
    const timer = setTimeout(() => {
      lookups.current += 1;
      const id = lookups.current;
      setCheck({ q, id, kind: "looking" });
      lookupMember(q).then(
        (reply) => {
          if (!current) return;
          if (!reply.member) {
            const outcome: Outcome = reply.ambiguous
              ? { kind: "ambiguous" }
              : { kind: "none" };
            setCheck({ q, id, kind: "done", outcome });
            return;
          }
          const member = reply.member;
          setCheck({ q, id, kind: "done", outcome: { kind: "found", member } });
          reportedFor.current = q;
          latest.current(member);
        },
        (error: unknown) => {
          if (current) {
            setCheck({ q, id, kind: "done", outcome: failure(error) });
          }
        },
      );
    }, LOOKUP_PAUSE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [q, whole, attempt]);

  function onTextChange(event: ChangeEvent<HTMLInputElement>) {
    const next = event.target.value;
    onValueChange(next);
    if (next.trim() === q) return;
    // The effect on `q` tells the page null once the new text renders.
    setCheck(null);
  }

  function retry() {
    setCheck(null);
    setAttempt((count) => count + 1);
    document.getElementById(inputId)?.focus();
  }

  const shown = check && check.q === q ? check : null;
  const looking = shown?.kind === "looking";
  const outcome = shown?.kind === "done" ? shown.outcome : null;
  // A new key per answered lookup: the live region gets a new node, so an
  // answer equal to the last one is still announced.
  const answerKey = shown?.kind === "done" ? shown.id : 0;
  const look = lookFor(outcome, tooLong, hint, frozenNote);
  const member = outcome?.kind === "found" ? outcome.member : null;
  const canRetry = outcome?.kind === "failed" && outcome.retry;

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <FormField
        id={inputId}
        label={label}
        value={value}
        onChange={onTextChange}
        disabled={disabled}
        autoComplete="off"
        spellCheck={false}
        state={look.state}
        icon={look.icon}
        helpPill={look.pill}
        help={<span key={answerKey}>{look.help}</span>}
        live
      />
      <div
        aria-busy={looking || undefined}
        className="flex min-w-0 flex-col items-start gap-2 empty:hidden"
      >
        {looking ? (
          <span className="font-ggc text-ggc-caption text-ggc-ink-faint">
            Looking up the member
          </span>
        ) : null}
        {member && member.name.displayName ? (
          <MemberCell name={member.name.displayName} id={member.userId} />
        ) : null}
        {member && !member.name.displayName ? (
          <IdCopy id={member.userId} copyLabel="Copy user ID" />
        ) : null}
        {canRetry ? (
          <Button variant="text" onClick={retry}>
            Try again
          </Button>
        ) : null}
      </div>
    </div>
  );
}
