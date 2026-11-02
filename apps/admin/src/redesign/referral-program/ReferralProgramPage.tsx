"use client";

import { useEffect, useRef, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { isSuperadminApiRole } from "@/lib/rbac/roles";
import type { Referral } from "@/types/adminModules";

import PageHeader from "../PageHeader";
import ConfirmDialog from "../ui/ConfirmDialog";
import DetailPanelDock from "../ui/DetailPanelDock";
import Notice from "../ui/Notice";
import PausePanel from "./PausePanel";
import PerformanceFrames from "./PerformanceFrames";
import PlanBonusPanel from "./PlanBonusPanel";
import ProgrammeCards from "./ProgrammeCards";
import ReferralPanel from "./ReferralPanel";
import ReferralsTable from "./ReferralsTable";
import { serverWords, type Programme } from "./referralProgramModel";
import { useProgramme, useSaveProgramme } from "./useReferralProgramData";

const SUBTITLE =
  "Members earn a share of the cashback of friends they invite. Thailand only.";
const RULES_DONE = "You saved how inviters earn.";
const PAUSED_DONE =
  "You paused referral payouts. Held bonuses are paid when payouts resume.";
const NOT_PAUSED =
  "Payouts were not paused. The server still reports them running.";
const RESUMED_DONE =
  "You resumed referral payouts. Held bonuses are paid on the next nightly run.";
const NOT_RESUMED =
  "Payouts were not resumed. The server still reports them paused.";
const RESUME_CONSEQUENCE =
  "Held bonuses are paid on the first nightly run, and new bonuses are paid as usual.";
const RESUME_CHECK = "I checked that held bonuses should be paid now.";
const WORDING_REFUSED =
  "The referral card wording breaks today's wording rules, so saving how inviters earn is refused until it is fixed on Referral offer. Pause and Resume still work.";

type Panel =
  | { kind: "referral"; row: Referral }
  | { kind: "plan" }
  | { kind: "pause" }
  | null;

type Done = { text: string; tone: "confirmation" | "rule"; n: number };

/**
 * Referral program, redesign page 44 (#4233), behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=referral-program on /referral.
 *
 * Boards: 1A the page (four frames, How inviters earn, Special bonus period,
 * Referrals); 1B How inviters earn on edit mode; 1C Plan a bonus period
 * (drawn and greyed: the API refuses the period's fields today); 1D Pause
 * payouts; 1E one referral; 1F loading; 1G could not load. The rules, the
 * period and the pause read and save through a Super Admin only route
 * (point.controller.ts); every other role sees the server's refusal there,
 * while the frames, the table and a referral still load.
 */
export default function ReferralProgramPage() {
  const { apiRole } = usePermissions();
  const canChange = isSuperadminApiRole(apiRole);
  const programmeQ = useProgramme();
  const resume = useSaveProgramme();
  const [panel, setPanel] = useState<Panel>(null);
  const [resumeOpen, setResumeOpen] = useState(false);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const doneRef = useRef<HTMLDivElement>(null);

  // A save closes its panel or edit mode, so focus goes to the message, which also reads it out.
  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);

  function say(text: string, tone: Done["tone"]) {
    setDone((previous) => ({ text, tone, n: (previous?.n ?? 0) + 1 }));
  }

  function paused(programme: Programme) {
    setPanel(null);
    if (programme.paused === true) say(PAUSED_DONE, "confirmation");
    else say(NOT_PAUSED, "rule");
  }

  function confirmResume() {
    setResumeError(null);
    resume.mutate(
      { referral_bonus_paused: false },
      {
        onSuccess: (programme) => {
          setResumeOpen(false);
          if (programme.paused === false) say(RESUMED_DONE, "confirmation");
          else say(NOT_RESUMED, "rule");
        },
        onError: (error) => setResumeError(serverWords(error)),
      },
    );
  }

  const programme = programmeQ.data ?? null;

  return (
    <div className="relative flex min-w-0 flex-col gap-6">
      <PageHeader
        title="Referral program"
        icon="gift"
        tile="plus"
        subtitle={SUBTITLE}
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
      />
      {done ? (
        <Notice ref={doneRef} tabIndex={-1} tone={done.tone}>
          {done.text}
        </Notice>
      ) : null}
      <PerformanceFrames />
      {programme?.wordingRefused ? (
        <Notice tone="rule">{WORDING_REFUSED}</Notice>
      ) : null}
      <ProgrammeCards
        programme={programme}
        pending={programmeQ.isPending}
        fetching={programmeQ.isFetching}
        error={programmeQ.isError ? programmeQ.error : null}
        onRetry={() => void programmeQ.refetch()}
        canChange={canChange}
        onSaved={() => say(RULES_DONE, "confirmation")}
        onPlan={() => setPanel({ kind: "plan" })}
        onPause={() => setPanel({ kind: "pause" })}
        onResume={() => {
          setResumeError(null);
          setResumeOpen(true);
        }}
      />
      <ReferralsTable
        selectedId={panel?.kind === "referral" ? panel.row.friendId : null}
        onOpen={(row) => setPanel({ kind: "referral", row })}
      />
      <DetailPanelDock>
        <ReferralPanel
          row={panel?.kind === "referral" ? panel.row : null}
          onClose={() => setPanel(null)}
        />
        <PlanBonusPanel
          open={panel?.kind === "plan"}
          period={programme?.period ?? null}
          percent={programme?.percent ?? null}
          onClose={() => setPanel(null)}
        />
        <PausePanel
          open={panel?.kind === "pause"}
          onClose={() => setPanel(null)}
          onDone={paused}
          busy={resume.isPending}
        />
      </DetailPanelDock>
      <ConfirmDialog
        open={resumeOpen}
        title="Resume referral payouts?"
        consequence={RESUME_CONSEQUENCE}
        confirmLabel="Resume payouts"
        check={RESUME_CHECK}
        busy={resume.isPending}
        error={resumeError}
        onConfirm={() => confirmResume()}
        onCancel={() => setResumeOpen(false)}
      />
    </div>
  );
}
