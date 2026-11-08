"use client";

import { SessionContext } from "next-auth/react";
import {
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";

import { recentCalls } from "@/lib/diagnostics/problemLog";
import { resolveAccessFromSession } from "@/lib/rbac/geoScope";

import Button from "./Button";
import type { ErrorCase, ErrorOp } from "./errorCases";
import {
  buildProblemReport,
  loadBuildSha,
  readReportEnvironment,
  type ReportAdmin,
} from "./problemReport";
import { ReportOutcomeSlot } from "./reportOutcomeSlot";

type CopyState = "idle" | "copied" | "failed";

export type ReportProblemProps = {
  /** The failure, as the client rejected it. */
  error: unknown;
  /** The case the line or toast shows. */
  shown: ErrorCase;
  op?: ErrorOp;
  /** A toast's subject: what failed. */
  subject?: string;
};

/**
 * The signed-in admin's role and scope kind, read without `useSession`, which
 * throws outside a `SessionProvider` (a kit test, a guide card): no session
 * reads as not known.
 */
function useReportAdmin(): ReportAdmin {
  const session = useContext(SessionContext);
  const user = session?.data?.user;
  if (!user) return { role: null, scopeKind: null, ownValues: [] };
  return {
    role: user.apiRole ?? user.role ?? null,
    scopeKind: resolveAccessFromSession(user).scope.kind,
    ownValues: [user.name, user.email, user.id],
  };
}

const STATUS_WORDS: Record<CopyState, string> = {
  idle: "",
  copied: "Copied. Paste it into your AI chat.",
  failed: "Could not copy. Select the report below and copy it.",
};

/**
 * "Report this problem" (#5710 E3), under every error line and in every
 * error toast of the kit: a disclosure that offers Copy for AI, which copies
 * the redacted problem report (`problemReport.ts`) to the clipboard. Nothing
 * is sent anywhere. E4's Capture screen and E7's Send to Super Admin join the
 * same panel.
 *
 * - The toggle is a text button with a 36px target; the panel opens under it
 *   in the flow, so it fits a phone-width toast and a dialog alike.
 * - The outcome is said in a status that is on the panel from when it opens.
 *   Inside a live region (a toast, a wait line), the part is
 *   `aria-live="off"` and the status sits outside the region
 *   (`ReportOutcomeSlot`), so nothing of the panel is read as an alert and
 *   no status nests in one. When the browser refuses the clipboard, the
 *   report is shown in a read-only box, focused and selected, to copy by hand.
 * - Escape closes the panel and puts focus back on the toggle, inside a
 *   `Dialog` too (`data-owns-escape` while open); the next Escape is the
 *   dialog's or the side panel's.
 * - A new error on the same line forgets "Copied".
 * - The report lists the API calls as they were when this error came, so the
 *   refetches that follow a failed write never push the failing call out.
 */
export default function ReportProblem({
  error,
  shown,
  op,
  subject,
}: ReportProblemProps) {
  const admin = useReportAdmin();
  const region = useContext(ReportOutcomeSlot);
  const panelId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const reportRef = useRef<HTMLTextAreaElement>(null);
  const [open, setOpen] = useState(false);
  // The calls as they were when this error arrived (the failing call is the
  // newest of them), read again only for a new error: React's "adjust state
  // when a prop changes" pattern, so no effect paints the old list first.
  const [atError, setAtError] = useState(() => ({
    error,
    calls: recentCalls(),
  }));
  if (atError.error !== error) setAtError({ error, calls: recentCalls() });
  const [copy, setCopy] = useState<{
    error: unknown;
    state: CopyState;
    text: string;
  }>({ error, state: "idle", text: "" });
  // A copy belongs to the error it was made for.
  const current =
    copy.error === error ? copy : { error, state: "idle" as const, text: "" };

  useEffect(() => {
    if (current.state !== "failed") return;
    reportRef.current?.focus();
    reportRef.current?.select();
  }, [current.state, current.text]);

  const toggle = () => {
    if (!open) void loadBuildSha();
    setOpen(!open);
  };

  const copyForAi = async () => {
    const { text } = buildProblemReport(
      { error, shown, op, subject },
      readReportEnvironment(admin, { error, calls: atError.calls }),
    );
    try {
      if (!navigator.clipboard?.writeText) throw new Error("No clipboard");
      await navigator.clipboard.writeText(text);
      setCopy({ error, state: "copied", text });
    } catch {
      setCopy({ error, state: "failed", text });
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || !open) return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    toggleRef.current?.focus();
  };

  const outcome = STATUS_WORDS[current.state];
  const outcomeClass = "text-ggc-caption text-ggc-ink m-0";

  return (
    <div
      className="flex w-full min-w-0 flex-col items-start gap-1"
      onKeyDown={onKeyDown}
      aria-live={region ? "off" : undefined}
      data-owns-escape={open ? "" : undefined}
    >
      <Button
        ref={toggleRef}
        variant="text"
        icon="flag"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={toggle}
        className="min-h-9"
      >
        Report this problem
      </Button>
      {open ? (
        <div id={panelId} className="flex w-full min-w-0 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              icon="copy"
              onClick={() => void copyForAi()}
            >
              Copy for AI
            </Button>
          </div>
          <p className="text-ggc-caption text-ggc-ink-muted m-0">
            Copies a report for an AI to read, with personal data removed.
            Nothing is sent.
          </p>
          {region ? (
            // Shown here, said once by the status in the region's slot.
            <p aria-hidden="true" className={outcomeClass}>
              {outcome}
            </p>
          ) : (
            <p role="status" className={outcomeClass}>
              {outcome}
            </p>
          )}
          {current.state === "failed" ? (
            <textarea
              ref={reportRef}
              readOnly
              aria-label="Problem report"
              value={current.text}
              rows={8}
              className="rounded-ggc-md border-ggc-line bg-ggc-surface-raised text-ggc-caption text-ggc-ink font-ggc-mono focus-visible:outline-ggc-focus box-border w-full min-w-0 resize-y border px-3 py-2.5 focus-visible:outline-2 focus-visible:outline-offset-2"
            />
          ) : null}
        </div>
      ) : null}
      {open && region?.slot
        ? createPortal(
            <p role="status" className="sr-only">
              {outcome}
            </p>,
            region.slot,
          )
        : null}
    </div>
  );
}
