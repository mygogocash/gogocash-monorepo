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

import { resolveAccessFromSession } from "@/lib/rbac/geoScope";

import Button from "./Button";
import type { ErrorCase, ErrorOp } from "./errorCases";
import {
  buildProblemReport,
  loadBuildSha,
  readReportEnvironment,
  type ReportAdmin,
} from "./problemReport";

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
 *   When the browser refuses the clipboard, the report is shown in a
 *   read-only box, focused and selected, to copy by hand.
 * - Escape closes the panel and puts focus back on the toggle.
 * - A new error on the same line forgets "Copied".
 */
export default function ReportProblem({
  error,
  shown,
  op,
  subject,
}: ReportProblemProps) {
  const admin = useReportAdmin();
  const panelId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const reportRef = useRef<HTMLTextAreaElement>(null);
  const [open, setOpen] = useState(false);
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
      readReportEnvironment(admin),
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

  return (
    <div
      className="flex w-full min-w-0 flex-col items-start gap-1"
      onKeyDown={onKeyDown}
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
          <p role="status" className="text-ggc-caption text-ggc-ink m-0">
            {STATUS_WORDS[current.state]}
          </p>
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
    </div>
  );
}
