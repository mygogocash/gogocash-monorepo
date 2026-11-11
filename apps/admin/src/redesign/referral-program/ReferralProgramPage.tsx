"use client";

import { useEffect, useRef, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { isSuperadminApiRole } from "@/lib/rbac/roles";
import type { Referral } from "@/types/adminModules";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DetailPanelDock from "../ui/DetailPanelDock";
import Notice from "../ui/Notice";
import PausePanel from "./PausePanel";
import PerformanceFrames from "./PerformanceFrames";
import PlanBonusPanel from "./PlanBonusPanel";
import ProgrammeCards from "./ProgrammeCards";
import ReferralPanel from "./ReferralPanel";
import ReferralsTable from "./ReferralsTable";
import {
  dismissLabel,
  hasStoredPeriod,
  lateWords,
  saveOf,
  saveRefused,
  serverWords,
  unconfirmedWords,
  type Programme,
} from "./referralProgramModel";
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
/** Above both cards, for a Super Admin outside head office (#5367). */
const HEAD_OFFICE_NOTE =
  "How inviters earn, the special bonus period and Pause payouts are set by head office for every country, so they are read only here.";
const PERIOD_SAVED = "You saved the special bonus period.";
const PERIOD_CLEARED = "You cleared the special bonus period.";
const NOT_CLEARED =
  "The bonus period was not cleared. The server still reports it.";
/** Each save as its line names it (unconfirmedWords, lateWords, dismissLabel). */
const SAVING_RULES = "Saving the rules";
const SAVING_PERIOD = "Saving the bonus period";
const CLEARING_PERIOD = "Clearing the bonus period";
const PAUSING = "Pausing payouts";
const RESUMING = "Resuming payouts";

type Panel =
  | { kind: "referral"; row: Referral }
  | { kind: "plan" }
  | { kind: "pause" }
  | null;

type Done = {
  text: string;
  tone: "confirmation" | "rule";
  /** False while a modal dialog that shows the same words keeps focus. */
  focus: boolean;
  n: number;
};

/**
 * The saves whose "not confirmed" words keep a line of their own (#5244
 * review R1). A bonus period save and a Clear share one line.
 */
type LineAction = "rules" | "period" | "pause" | "resume";

/** The lines are drawn in this order, one per action. */
const LINE_ORDER: readonly LineAction[] = [
  "rules",
  "period",
  "pause",
  "resume",
];

type Line = {
  /** The save, as the line names it: "Pausing payouts". */
  what: string;
  text: string;
  /**
   * The save that drew the line (useSaveProgramme numbers each one), or null
   * when a 5xx or a failed connection ended it: no late answer follows those.
   * A late answer never replaces a newer save's line (lateTakesLine).
   */
  save: number | null;
};

type Lines = Partial<Record<LineAction, Line>>;

function withLine(lines: Lines, action: LineAction, line: Line): Lines {
  const next: Lines = { ...lines };
  next[action] = line;
  return next;
}

function withoutLine(lines: Lines, action: LineAction): Lines {
  if (!lines[action]) return lines;
  const next: Lines = { ...lines };
  delete next[action];
  return next;
}

/**
 * Whether save `save`'s late answer may take its action's line (#5281): when
 * the action has none, or when the line shown is this save's own or an older
 * save's (a smaller number), even one that came back after a Dismiss. A newer
 * save's line stays. So does a line with no number (a 5xx or a failed
 * connection): saves run one at a time, so it came from a save that started
 * after this one's deadline.
 */
function lateTakesLine(shown: Line | undefined, save: number): boolean {
  return !shown || (shown.save !== null && shown.save <= save);
}

/**
 * Referral program, redesign page 44 (#4233), behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=referral-program on /referral.
 *
 * Boards: 1A the page (four frames, How inviters earn, Special bonus period,
 * Referrals); 1B How inviters earn on edit mode; 1C Plan a bonus period
 * (live since #5239; its rate is greyed, the server has none); 1D Pause
 * payouts; 1E one referral; 1F loading; 1G could not load. The rules, the
 * period and the pause read and save through a Super Admin only route
 * (point.controller.ts); every other role sees the server's refusal there,
 * while the frames, the table and a referral still load.
 *
 * Every save's success or refusal shows in the outcome notice under the
 * header, whatever panel is open (#5244). A save that is not confirmed keeps
 * a line of its own under it, one per action, until that action answers again
 * or the admin dismisses it, so a queued save's outcome never hides it
 * (#5244 review R1); a late answer turns that line into "has now answered"
 * (R3). The stored-wording notice under the frames is a standing state of the
 * last read (#5255).
 *
 * The programme is one offer for every country, so it is head office's
 * (founder decisions, 2 and 3 Nov 2026, #5326 and #5367): a Super Admin who
 * is a region lead or assigned to countries reads both cards with a note,
 * and gets no Edit, Plan, Pause or Resume. The server refuses their saves too
 * (`requireGlobalSettingWrite`).
 */
export default function ReferralProgramPage() {
  const { apiRole, canChangeGlobalSetting } = usePermissions();
  const superAdmin = isSuperadminApiRole(apiRole);
  const canChange = superAdmin && canChangeGlobalSetting;
  const programmeQ = useProgramme();
  const [panel, setPanel] = useState<Panel>(null);
  const [resumeOpen, setResumeOpen] = useState(false);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [lines, setLines] = useState<Lines>({});
  const [lineFocus, setLineFocus] = useState<{
    action: LineAction;
    n: number;
  } | null>(null);
  const doneRef = useRef<HTMLDivElement>(null);
  const lineRef = useRef<HTMLDivElement>(null);
  const rulesHeadingRef = useRef<HTMLHeadingElement>(null);
  const dismissRefs = useRef<
    Partial<Record<LineAction, HTMLButtonElement | null>>
  >({});
  const resume = useSaveProgramme((_payload, save) =>
    answeredLate("resume", RESUMING, save),
  );

  // An outcome's message takes focus, which also reads it out.
  useEffect(() => {
    if (done?.focus) doneRef.current?.focus();
  }, [done]);

  // A new "not confirmed" line takes focus: the panel, dialog or editor that sent the save has just closed.
  useEffect(() => {
    if (lineFocus) lineRef.current?.focus();
  }, [lineFocus]);

  function say(text: string, tone: Done["tone"], focus = true) {
    setDone((previous) => ({ text, tone, focus, n: (previous?.n ?? 0) + 1 }));
  }

  /** Closes the named panel only while it is still the open one: an answer never closes a panel opened since (#5244). */
  function closeOnly(kind: "pause" | "plan") {
    setPanel((current) => (current?.kind === kind ? null : current));
  }

  /** Not confirmed: the action's own line, which no outcome of another action replaces or clears (R1). */
  function notConfirmed(action: LineAction, what: string, error: unknown) {
    const line: Line = {
      what,
      text: unconfirmedWords(what, error),
      save: saveOf(error),
    };
    setLines((current) => withLine(current, action, line));
    setLineFocus((previous) => ({ action, n: (previous?.n ?? 0) + 1 }));
  }

  /**
   * A stalled save answered after its deadline (R3): its line says so, added
   * again if it was gone, and stays until dismissed or until the action
   * answers again. A newer save's line stays as it is, so an older save's
   * late answer never replaces it (#5281 item 1), while a newer save's late
   * answer replaces an older save's line (#5281 review L4). It takes no
   * focus: it can arrive while the admin is in a dialog, a panel or the
   * editor; the lines' status region reads it out (#5281 item 4).
   */
  function answeredLate(action: LineAction, what: string, save: number) {
    setLines((current) => {
      if (!lateTakesLine(current[action], save)) return current;
      return withLine(current, action, { what, text: lateWords(what), save });
    });
  }

  /** The same action answered again, a success or a refusal: its line goes (R1). */
  function answered(action: LineAction) {
    setLines((current) => withoutLine(current, action));
  }

  function dismiss(action: LineAction) {
    setLines((current) => withoutLine(current, action));
    // The button leaves with its line (#5281 item 4): focus goes to the next
    // line's Dismiss, else the outcome notice, else the How inviters earn
    // heading, never the page body.
    const next = LINE_ORDER.slice(LINE_ORDER.indexOf(action) + 1).find(
      (later) => lines[later] !== undefined,
    );
    const target =
      (next ? dismissRefs.current[next] : null) ??
      doneRef.current ??
      rulesHeadingRef.current;
    target?.focus();
  }

  function paused(saved: Programme) {
    answered("pause");
    closeOnly("pause");
    if (saved.paused === true) say(PAUSED_DONE, "confirmation");
    else say(NOT_PAUSED, "rule");
  }

  function confirmResume() {
    setResumeError(null);
    resume.mutate(
      { referral_bonus_paused: false },
      {
        onSuccess: (saved) => {
          answered("resume");
          setResumeOpen(false);
          if (saved.paused === false) say(RESUMED_DONE, "confirmation");
          else say(NOT_RESUMED, "rule");
        },
        onError: (error) => {
          if (!saveRefused(error)) {
            setResumeOpen(false);
            notConfirmed("resume", RESUMING, error);
            return;
          }
          answered("resume");
          const words = serverWords(error);
          setResumeError(words);
          // The dialog keeps focus and shows the words; the page keeps them after Cancel.
          say(`Payouts were not resumed: ${words}`, "rule", false);
        },
      },
    );
  }

  function periodSaved(saved: Programme, cleared: boolean) {
    answered("period");
    closeOnly("plan");
    if (!cleared) say(PERIOD_SAVED, "confirmation");
    else if (hasStoredPeriod(saved.period)) say(NOT_CLEARED, "rule");
    else say(PERIOD_CLEARED, "confirmation");
  }

  function periodRefused(words: string, cleared: boolean) {
    answered("period");
    if (cleared) {
      // The Clear dialog stays open with the words in it, so it keeps focus.
      say(`The bonus period was not cleared: ${words}`, "rule", false);
    } else {
      say(`The bonus period was not saved: ${words}`, "rule");
    }
  }

  function periodUnconfirmed(error: unknown, cleared: boolean) {
    closeOnly("plan");
    notConfirmed("period", cleared ? CLEARING_PERIOD : SAVING_PERIOD, error);
  }

  const programme = programmeQ.data ?? null;
  const reading = programmeQ.isFetching;
  const hasLines = LINE_ORDER.some((action) => lines[action] !== undefined);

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
      {/* The lines' stack is a polite status region, there before the first
          line, so a screen reader reads out each new or changed line and only
          that line; with no line it stays out of the layout (#5281 item 4). */}
      <div
        role="status"
        aria-label="Notes on saves"
        aria-atomic="false"
        className={hasLines ? "flex flex-col gap-4" : "sr-only"}
      >
        {LINE_ORDER.map((action) => {
          const line = lines[action];
          if (!line) return null;
          return (
            <div key={action} className="flex flex-wrap items-start gap-3">
              <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-0.5">
                <Notice
                  ref={lineFocus?.action === action ? lineRef : undefined}
                  tabIndex={-1}
                  tone="rule"
                >
                  {line.text}
                </Notice>
              </div>
              <Button
                ref={(button) => {
                  dismissRefs.current[action] = button;
                }}
                variant="secondary"
                size="header"
                aria-label={dismissLabel(line.what)}
                onClick={() => dismiss(action)}
              >
                Dismiss
              </Button>
            </div>
          );
        })}
      </div>
      <PerformanceFrames />
      {/* Outside head office nothing here can change, so the head-office note
          stands in for the stored-wording notice, whose "Pause and Resume
          still work" would not hold for this admin (#5367). */}
      {superAdmin && !canChangeGlobalSetting ? (
        <Notice tone="rule">{HEAD_OFFICE_NOTE}</Notice>
      ) : programme?.wordingRefused ? (
        <Notice tone="rule">{WORDING_REFUSED}</Notice>
      ) : null}
      <ProgrammeCards
        programme={programme}
        readAt={programmeQ.dataUpdatedAt}
        pending={programmeQ.isPending}
        fetching={reading}
        error={programmeQ.isError ? programmeQ.error : null}
        onRetry={() => void programmeQ.refetch()}
        canChange={canChange}
        onSaved={() => {
          answered("rules");
          say(RULES_DONE, "confirmation");
        }}
        onRulesRefused={() => answered("rules")}
        onRulesUnconfirmed={(error) =>
          notConfirmed("rules", SAVING_RULES, error)
        }
        onRulesLate={(save) => answeredLate("rules", SAVING_RULES, save)}
        rulesHeadingRef={rulesHeadingRef}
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
          reading={reading}
          onClose={() => setPanel(null)}
          onSaved={periodSaved}
          onRefused={periodRefused}
          onUnconfirmed={periodUnconfirmed}
          onLate={(cleared, save) =>
            answeredLate(
              "period",
              cleared ? CLEARING_PERIOD : SAVING_PERIOD,
              save,
            )
          }
        />
        <PausePanel
          open={panel?.kind === "pause"}
          busy={resume.isPending}
          reading={reading}
          onClose={() => setPanel(null)}
          onDone={paused}
          onRefused={(words) => {
            answered("pause");
            say(`Payouts were not paused: ${words}`, "rule");
          }}
          onUnconfirmed={(error) => {
            closeOnly("pause");
            notConfirmed("pause", PAUSING, error);
          }}
          onLate={(save) => answeredLate("pause", PAUSING, save)}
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
