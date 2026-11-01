"use client";

import { useMutation } from "@tanstack/react-query";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";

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
import RefreshPreview from "./RefreshPreview";
import {
  PARTNER_NAME,
  PARTNER_OPTIONS,
  applyOutcome,
  confirmConsequence,
  countWords,
  monthOptions,
  monthWords,
  nothingWouldChange,
  previewFrames,
  reasonProblem,
  refreshGates,
  type ApplyOutcome,
} from "./refreshModel";

const SUBTITLE =
  "Read the partner's statuses again for one month and move ours forward. The same check runs every night on its own; use this when a partner fixed their numbers.";

/** The feature-status key (#4362) for INVOLVE_RECONCILIATION_ENABLED. */
const RECONCILIATION_FEATURE = "partner_reread" as AdminFeatureKey;

/** The switch as the preview names it, when the switch read does not. */
const RECONCILIATION_SWITCH = "Involve reconciliation";

type PreviewAnswer = {
  summary: PartnerRefreshSummary;
  previewToken: string | undefined;
  readAt: Date;
};

function hasServerAnswer(error: unknown): boolean {
  return Boolean(
    error &&
    typeof error === "object" &&
    "response" in error &&
    (error as { response?: unknown }).response,
  );
}

/** "Insufficient role" > "Insufficient role." */
function sentence(words: string): string {
  return /[.!?]$/.test(words) ? words : `${words}.`;
}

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
  const { isHq, can, apiRole } = usePermissions();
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
  });
  const apply = useMutation({ mutationFn: applyPartnerRefresh });

  const answer = preview.data;
  const summary = answer?.summary;
  const reportedOff = featureReportedOff(
    featureStatus.data,
    RECONCILIATION_FEATURE,
  );
  const switchOff = summary?.enabled === false || reportedOff !== null;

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
    setAttemptKey(newIdempotencyKey());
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
    if (!summary || !answer?.previewToken) return;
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
        onError: (error) => {
          setConfirmError(
            getApiErrorMessage(
              error,
              "The refresh was not applied. Nothing was written.",
            ),
          );
          // The server answered: the next press is a new attempt. No answer:
          // the retry is the same attempt, so the server replays it.
          if (hasServerAnswer(error)) setAttemptKey(newIdempotencyKey());
        },
      },
    );
  }

  let body: ReactNode;
  if (preview.isPending) {
    body = <ReadingPartner month={preview.variables} />;
  } else if (preview.isError) {
    const month = preview.variables;
    body = (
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
    );
  } else if (answer && summary && nothingWouldChange(summary)) {
    body = (
      <StateBlock
        variant="empty"
        title="Nothing would change"
        text={`${PARTNER_NAME} reports the same statuses we have for ${monthWords(summary.cohort)}. ${countWords(previewFrames(summary).read)} rows read.`}
        action={
          <Button variant="secondary" onClick={() => preview.reset()}>
            Pick another month
          </Button>
        }
      />
    );
  } else {
    const steps: NumberedStep[] = [
      {
        title: "Pick a month",
        sub: "The preview only reads from the partner. Nothing changes until you apply.",
        state: summary ? "done" : "current",
        content: gates.mayPreview ? (
          <PickMonth
            months={months}
            cohort={cohort}
            onPick={pickMonth}
            onPreview={() => runPreview(cohort)}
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
        sub: summary ? undefined : "Preview a month to see what would change.",
        state: summary ? "done" : "todo",
        content:
          answer && summary ? (
            <RefreshPreview summary={summary} readAt={answer.readAt} />
          ) : undefined,
      },
      {
        title: "Apply",
        sub: "Statuses only move forward. In a month older than 4 months, only orders still open are touched.",
        state: summary ? "current" : "todo",
        content: summary ? (
          <ApplyStep
            month={monthWords(summary.cohort)}
            mayApply={gates.mayApply}
            canApply={Boolean(answer?.previewToken)}
            switchOff={switchOff}
            switchLabel={reportedOff?.label.trim() || RECONCILIATION_SWITCH}
            whenOff={reportedOff?.whenOff.trim() ?? ""}
            onApply={openConfirm}
          />
        ) : undefined,
      },
    ];
    body = (
      <>
        <NumberedSteps steps={steps} label="Refresh from partner, steps" />
        {gates.mayPreview ? <RefreshByIds /> : null}
      </>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-6">
      <PageHeader
        title="Refresh from partner"
        icon="refresh"
        tile="accent"
        subtitle={SUBTITLE}
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
      />
      {notice ? (
        <Notice tone="rule">
          <p className="text-ggc-body m-0 font-bold">{notice.title}</p>
          <p className="text-ggc-body m-0">{notice.text}</p>
        </Notice>
      ) : null}
      {body}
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
    </div>
  );
}

/** Step 1: the partner, the month and Preview changes. */
function PickMonth({
  months,
  cohort,
  onPick,
  onPreview,
}: {
  months: readonly { value: string; label: string }[];
  cohort: string;
  onPick: (month: string) => void;
  onPreview: () => void;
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
      <Button type="submit" disabled={!cohort}>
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
          {`${whenOff || `${RECONCILIATION_SWITCH} is switched off on this server.`} Apply waits until it is back on.`}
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
function ReadingPartner({ month }: { month: string }) {
  return (
    <div className="flex flex-col gap-4">
      <div
        role="status"
        className="rounded-ggc-2xl border-ggc-line bg-ggc-surface flex items-start gap-3 border px-6 py-5"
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
