"use client";

import { useMutation } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type Ref,
} from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import {
  featureReportedOff,
  useFeatureStatus,
} from "@/lib/api/featureStatusApi";
import {
  applyPartnerRefresh,
  newIdempotencyKey,
  previewPartnerRefresh,
  type PartnerRefreshSummary,
} from "@/lib/api/moneyOperationsApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { AdminFeatureKey } from "@/types/adminModules";

import PageHeader from "../PageHeader";
import { FrameIcon } from "../frame/frameIcons";
import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import { NumberedSteps, type NumberedStep } from "../ui/ProgressSteps";
import StateBlock from "../ui/StateBlock";
import Toast, { type ToastMessage } from "../ui/Toast";
import RefreshByIds from "./RefreshByIds";
import RefreshPreview, { QuietLine } from "./RefreshPreview";
import {
  PARTNER_NAME,
  PARTNER_OPTIONS,
  RECONCILIATION_SWITCH,
  applyFailure,
  applyOutcome,
  confirmConsequence,
  countWords,
  monthOptions,
  monthWords,
  nothingWouldChange,
  previewFrames,
  reasonProblem,
  refreshGates,
  sameAsPartner,
  sentence,
  switchOffReason,
  type ApplyOutcome,
} from "./refreshModel";
import PageContainer from "../ui/PageContainer";

const SUBTITLE =
  "Read the partner's statuses again for one month and move ours forward. The same check runs every night on its own; use this when a partner fixed their numbers.";

/** The feature-status key (#4362) for INVOLVE_RECONCILIATION_ENABLED. */
const RECONCILIATION_FEATURE: AdminFeatureKey = "partner_reread";

type PreviewAnswer = {
  summary: PartnerRefreshSummary;
  previewToken: string | undefined;
  readAt: Date;
};

/**
 * Which state the page body is in. When it changes and the control that had
 * focus went with it, focus moves to the new state's own anchor instead of
 * dropping to the page body.
 */
type View =
  "loading" | "reading" | "error" | "nothing" | "report" | "notice" | "pick";

/** A programmatic focus target: reachable by script, not by Tab. */
const ANCHOR = "outline-none";

/**
 * Page 22 · Refresh from partner (#4207). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=refresh.
 *
 * Boards: 1A three numbered steps (pick a month, what the partner reports
 * now, apply) and "Refresh these conversion IDs"; 1B confirm with a reason;
 * 1C applied; 1D reading the partner; 1E nothing would change; 1F the partner
 * could not be read. Involve Asia only (decision 1, 27 Oct). The preview only
 * reads; Apply is the server's bounded, forward-only re-read, for a Super
 * Admin, with a reason saved in Platform activity.
 */
export default function RefreshFromPartnerPage() {
  const { isHq, can, apiRole, ready } = usePermissions();
  const gates = refreshGates({ isHq, apiRole, can });
  const featureStatus = useFeatureStatus();

  const [now] = useState(() => new Date());
  const months = useMemo(() => monthOptions(now), [now]);
  const [cohort, setCohort] = useState(() => months[0]?.value ?? "");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [attemptKey, setAttemptKey] = useState("");
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [notice, setNotice] = useState<ApplyOutcome | null>(null);

  const preview = useMutation({
    mutationFn: async (month: string): Promise<PreviewAnswer> => {
      const answer = await previewPartnerRefresh(month);
      return {
        summary: answer.summary,
        previewToken: answer.preview_token,
        readAt: new Date(),
      };
    },
    // A preview is one decision, so one request id for it. Every press on it
    // sends the same id, whatever the last press answered, so the server
    // replays a run instead of running the month twice. Only a new preview
    // starts a new id.
    onSuccess: () => setAttemptKey(newIdempotencyKey()),
  });
  const apply = useMutation({ mutationFn: applyPartnerRefresh });

  // The one element the current state hands focus to (see `View`).
  const anchorRef = useRef<HTMLElement | null>(null);
  const anchor = useCallback((node: HTMLElement | null) => {
    anchorRef.current = node;
  }, []);

  const answer = preview.data;
  const summary = answer?.summary;
  const reportedOff = featureReportedOff(
    featureStatus.data,
    RECONCILIATION_FEATURE,
  );
  const switchOff = summary?.enabled === false || reportedOff !== null;
  const switchLabel = reportedOff?.label.trim() || RECONCILIATION_SWITCH;
  const whenOff = reportedOff?.whenOff.trim() ?? "";

  function runPreview(month: string) {
    setNotice(null);
    preview.mutate(month);
  }

  function pickMonth(month: string) {
    setCohort(month);
    setNotice(null);
    // A preview names one month; a new month drops it, so Apply can never
    // send a month the admin did not preview.
    preview.reset();
  }

  function openConfirm() {
    setConfirmError(null);
    setConfirmOpen(true);
  }

  function closeConfirm() {
    if (apply.isPending) return;
    setConfirmOpen(false);
    setConfirmError(null);
  }

  function confirm(reason: string) {
    const problem = reasonProblem(reason);
    if (problem) {
      setConfirmError(problem);
      return;
    }
    if (!summary || !answer?.previewToken || !attemptKey) return;
    const month = summary.cohort;
    setConfirmError(null);
    apply.mutate(
      {
        cohort: month,
        reason: reason.trim(),
        confirm: true,
        preview_token: answer.previewToken,
        idempotency_key: attemptKey,
      },
      {
        onSuccess: (result) => {
          const outcome = applyOutcome(result, month);
          setConfirmOpen(false);
          // The preview is used: the next apply needs a fresh one.
          preview.reset();
          if (outcome.kind === "toast") {
            setToast({ title: outcome.title, text: outcome.text });
          } else {
            setNotice(outcome);
          }
        },
        // The request id stays. A refusal stored nothing under it, so the
        // next press runs as a new id would; a run that is still going, or
        // that finished behind a dropped answer, is replayed, never re-run;
        // a run that failed answers so, and a new preview starts a new id.
        onError: (error) => setConfirmError(applyFailure(error)),
      },
    );
  }

  let view: View;
  if (!ready) view = "loading";
  else if (preview.isPending) view = "reading";
  else if (preview.isError) view = "error";
  else if (summary && nothingWouldChange(summary)) view = "nothing";
  else if (summary) view = "report";
  else if (notice) view = "notice";
  else view = "pick";

  // A state change that took the focused control with it (Preview changes,
  // Try again, Pick another month, an apply that closed the dialog) hands
  // focus to the new state's anchor. Focus that still sits on something on
  // the page stays where it is, and the first draw never takes focus.
  const lastView = useRef(view);
  useEffect(() => {
    const before = lastView.current;
    if (before === view) return;
    lastView.current = view;
    if (before === "loading") return;
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      active.isConnected
    ) {
      return;
    }
    anchorRef.current?.focus();
  }, [view]);

  let body: ReactNode;
  if (view === "loading") {
    body = (
      <StateBlock
        variant="loading"
        shape="lines"
        count={3}
        label="Loading your access"
      />
    );
  } else if (view === "reading") {
    body = (
      <ReadingPartner month={preview.variables ?? cohort} focusRef={anchor} />
    );
  } else if (view === "error") {
    const month = preview.variables ?? cohort;
    body = (
      <div
        ref={anchor}
        tabIndex={-1}
        className={`flex flex-col gap-3 ${ANCHOR}`}
      >
        <StateBlock
          variant="error"
          what={PARTNER_NAME}
          reason={`${sentence(
            getApiErrorMessage(
              preview.error,
              `The partner did not answer for ${monthWords(month)}`,
            ),
          )} Nothing was changed for ${monthWords(month)}.`}
          onRetry={() => runPreview(month)}
        />
        {/* A month the server refuses is not fixed by Try again: the way
            back to the month box. */}
        <div className="flex justify-center">
          <Button variant="secondary" onClick={() => preview.reset()}>
            Pick another month
          </Button>
        </div>
      </div>
    );
  } else if (view === "nothing" && summary) {
    const same = sameAsPartner(summary);
    const read = `${countWords(previewFrames(summary).read)} rows read.`;
    body = (
      <div
        ref={anchor}
        tabIndex={-1}
        className={`flex flex-col gap-3 ${ANCHOR}`}
      >
        <StateBlock
          variant="empty"
          title={same ? "Nothing would change" : "Nothing would move forward"}
          text={
            same
              ? `${PARTNER_NAME} reports the same statuses we have for ${monthWords(summary.cohort)}. ${read}`
              : `No status would move forward for ${monthWords(summary.cohort)}. ${read}`
          }
          action={
            <Button variant="secondary" onClick={() => preview.reset()}>
              Pick another month
            </Button>
          }
        />
        {same ? null : <QuietLine summary={summary} />}
      </div>
    );
  } else {
    // A step is current only for someone who can act on it: a viewer is
    // never asked to preview, and Apply is never the next step for someone
    // who may not apply, or while the switch keeps it off.
    const steps: NumberedStep[] = [
      {
        title: "Pick a month",
        sub: `The preview only reads from the partner. Nothing changes until ${gates.mayApply ? "you apply" : "a Super Admin applies"}.`,
        state: summary ? "done" : gates.mayPreview ? "current" : "todo",
        content: gates.mayPreview ? (
          <PickMonth
            months={months}
            cohort={cohort}
            onPick={pickMonth}
            onPreview={() => runPreview(cohort)}
            previewRef={view === "pick" ? anchor : undefined}
          />
        ) : (
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            Reading the partner again needs head office access and permission to
            manage conversions.
          </p>
        ),
      },
      {
        title: summary
          ? `What ${PARTNER_NAME} reports now · ${monthWords(summary.cohort)}`
          : "What the partner reports now",
        sub: summary
          ? undefined
          : gates.mayPreview
            ? "Preview a month to see what would change."
            : "What would change shows here after a preview.",
        state: summary ? "done" : "todo",
        content:
          answer && summary ? (
            <div
              ref={anchor}
              tabIndex={-1}
              role="group"
              aria-label={`What ${PARTNER_NAME} reports now · ${monthWords(summary.cohort)}`}
              className={ANCHOR}
            >
              <RefreshPreview summary={summary} readAt={answer.readAt} />
            </div>
          ) : undefined,
      },
      {
        title: "Apply",
        sub: "Statuses only move forward. In a month older than 4 months, only orders still open are touched.",
        state: summary && gates.mayApply && !switchOff ? "current" : "todo",
        content: summary ? (
          <ApplyStep
            month={monthWords(summary.cohort)}
            mayApply={gates.mayApply}
            canApply={Boolean(answer?.previewToken)}
            switchOff={switchOff}
            switchLabel={switchLabel}
            whenOff={whenOff}
            onApply={openConfirm}
          />
        ) : undefined,
      },
    ];
    body = <NumberedSteps steps={steps} label="Refresh from partner, steps" />;
  }

  return (
    <PageContainer width="reading">
      <PageHeader
        title="Refresh from partner"
        icon="refresh"
        tile="accent"
        subtitle={SUBTITLE}
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
      />
      {notice ? (
        // Announced, and focus moves here after the apply: a refusal as an
        // alert, a partial run as a status.
        <div
          ref={view === "notice" ? anchor : undefined}
          tabIndex={-1}
          role={notice.kind === "refusal" ? "alert" : "status"}
          className={ANCHOR}
        >
          <Notice tone="rule">
            <p className="text-ggc-body m-0 font-bold">{notice.title}</p>
            <p className="text-ggc-body m-0">{notice.text}</p>
          </Notice>
        </div>
      ) : null}
      {body}
      {/* Outside the state switch, so a running batch, its results and the
          typed IDs survive a preview, an apply and every state between. The
          switch that keeps Apply off greys this box too, with the same
          reason: one switch stops every partner re-read (founder, 2 Nov). */}
      {ready && gates.mayPreview ? (
        <RefreshByIds
          switchedOff={
            switchOff ? { switchName: switchLabel, reason: whenOff } : null
          }
        />
      ) : null}
      <ConfirmDialog
        open={confirmOpen && summary !== undefined}
        title={`Apply the refresh for ${summary ? monthWords(summary.cohort) : ""}?`}
        consequence={summary ? confirmConsequence(summary) : ""}
        confirmLabel="Apply refresh"
        reason={{ required: true }}
        busy={apply.isPending}
        error={confirmError}
        onConfirm={confirm}
        onCancel={closeConfirm}
      />
      <Toast message={toast} onClose={() => setToast(null)} />
    </PageContainer>
  );
}

/** Step 1: the partner, the month and Preview changes. */
function PickMonth({
  months,
  cohort,
  onPick,
  onPreview,
  previewRef,
}: {
  months: readonly { value: string; label: string }[];
  cohort: string;
  onPick: (month: string) => void;
  onPreview: () => void;
  /** Focus lands on Preview changes after an apply or "Pick another month". */
  previewRef?: Ref<HTMLButtonElement>;
}) {
  function submit(event: FormEvent) {
    event.preventDefault();
    if (cohort) onPreview();
  }
  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
      <FormField
        as="select"
        className="min-w-[200px] flex-[1_1_220px]"
        label="Partner"
        defaultValue={PARTNER_OPTIONS[0]?.value}
        options={PARTNER_OPTIONS}
      />
      <FormField
        as="select"
        className="min-w-[200px] flex-[1_1_220px]"
        label="Month"
        value={cohort}
        options={months}
        onChange={(event) => onPick(event.target.value)}
      />
      <Button ref={previewRef} type="submit" disabled={!cohort}>
        Preview changes
      </Button>
    </form>
  );
}

/** Step 3: Apply for a Super Admin, or why it is not offered. */
function ApplyStep({
  month,
  mayApply,
  canApply,
  switchOff,
  switchLabel,
  whenOff,
  onApply,
}: {
  month: string;
  mayApply: boolean;
  canApply: boolean;
  switchOff: boolean;
  switchLabel: string;
  whenOff: string;
  onApply: () => void;
}) {
  if (switchOff) {
    return (
      <div className="flex flex-col gap-1">
        <StateBlock variant="off" switchName={switchLabel} />
        <p className="text-ggc-caption text-ggc-ink-faint m-0">
          {`${switchOffReason(whenOff)} Apply waits until it is back on.`}
        </p>
      </div>
    );
  }
  if (!mayApply) {
    return (
      <p className="text-ggc-body text-ggc-ink-muted m-0">
        Only a Super Admin can apply.
      </p>
    );
  }
  return (
    <div className="flex flex-col items-start gap-2">
      <Button disabled={!canApply} onClick={onApply}>
        {`Apply refresh for ${month}`}
      </Button>
      <p className="text-ggc-caption text-ggc-ink-faint m-0">
        Only a Super Admin can apply. You give a reason first; it goes into
        Platform activity.
      </p>
    </div>
  );
}

/** Board 1D: the partner is being read; the frames and rows load. */
function ReadingPartner({
  month,
  focusRef,
}: {
  month: string;
  /** The status line takes focus from the Preview changes or Try again it replaced. */
  focusRef: Ref<HTMLDivElement>;
}) {
  return (
    <div className="flex flex-col gap-4">
      <div
        ref={focusRef}
        tabIndex={-1}
        role="status"
        className={`rounded-ggc-2xl border-ggc-line bg-ggc-surface flex items-start gap-3 border px-6 py-5 ${ANCHOR}`}
      >
        <FrameIcon
          name="refresh"
          size={20}
          className="text-ggc-accent mt-0.5 shrink-0"
        />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="text-ggc-body text-ggc-ink font-bold">
            Reading the partner
          </span>
          <span className="text-ggc-body text-ggc-ink-muted">
            {`Reading ${PARTNER_NAME} for ${monthWords(month)}. This takes about a minute.`}
          </span>
        </span>
      </div>
      <StateBlock
        variant="loading"
        shape="frames"
        count={3}
        label="Loading what will change"
      />
      <StateBlock
        variant="loading"
        shape="rows"
        count={5}
        label="Loading the changes"
      />
    </div>
  );
}
