"use client";

import { useId, useState, type ReactNode, type Ref } from "react";

import { refusalWords } from "../referral-payouts/referralPayoutsModel";
import Button from "../ui/Button";
import KeyValueList, { type KeyValueItem } from "../ui/KeyValueList";
import StateBlock from "../ui/StateBlock";
import RulesEditor, { PayoutsValue } from "./RulesEditor";
import {
  draftFrom,
  hasPeriod,
  isRefusal,
  periodLines,
  periodStatus,
  ruleLines,
  serverWords,
  type Programme,
  type RulesDraft,
} from "./referralProgramModel";

const CARD =
  "rounded-ggc-xl bg-ggc-surface flex flex-col gap-4 border px-5 py-5";
const RULES_LINE =
  "What a member earns when a friend they invited shops. GoGoCash pays it from its own fee, so the friend's cashback is untouched.";
const EDIT_LINE =
  "Only the boxes can change. The window and the bonus switch apply to friends who sign up from now on.";
const PERIOD_LINE =
  "A short window with its own conversions and cap, for friends who join inside it.";

type Props = {
  programme: Programme | null;
  pending: boolean;
  /** A read is in flight: the card shows its loading state over any cached value. */
  fetching: boolean;
  error: unknown;
  onRetry: () => void;
  /**
   * A head-office Super Admin only: the route is `@Roles('superadmin')` and
   * `requireGlobalSettingWrite` (point.controller.ts, #5326).
   */
  canChange: boolean;
  onSaved: () => void;
  /** The rules save had no answer in time, no answer at all, or a 5xx (#5244). */
  onRulesUnconfirmed: (error: unknown) => void;
  /** A rules save was refused (4xx) (#5244 review R1). */
  onRulesRefused: () => void;
  /** A rules save answered after its deadline, with the save's number (#5244 review R3, #5281). */
  onRulesLate: (save: number) => void;
  /** The How inviters earn heading: the page focuses it when a Dismiss leaves nothing nearer (#5281). */
  rulesHeadingRef: Ref<HTMLHeadingElement>;
  onPlan: () => void;
  onPause: () => void;
  onResume: () => void;
};

function CardHead({
  id,
  headingRef,
  title,
  text,
  action,
}: {
  id: string;
  /** Given, the page can move focus to the heading (tabIndex -1: no Tab stop). */
  headingRef?: Ref<HTMLHeadingElement>;
  title: string;
  text: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start gap-3">
      <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-0.5">
        <h2
          ref={headingRef}
          id={id}
          tabIndex={headingRef ? -1 : undefined}
          className="text-ggc-section-title text-ggc-ink m-0 font-bold"
        >
          {title}
        </h2>
        <p className="text-ggc-body text-ggc-ink-muted m-0">{text}</p>
      </div>
      {action}
    </div>
  );
}

/**
 * A refusal's words, with no Try again: asking again cannot change the
 * answer. A 403 with no words reads the plain no-permission line (#5363).
 */
function Refusal({ error }: { error: unknown }) {
  return (
    <p className="text-ggc-body text-ggc-ink-muted m-0">
      {refusalWords(error)}
    </p>
  );
}

/** Board 1A's two Super Admin cards, How inviters earn and Special bonus period, from one read. */
export default function ProgrammeCards({
  programme,
  pending,
  fetching,
  error,
  onRetry,
  canChange,
  onSaved,
  onRulesUnconfirmed,
  onRulesRefused,
  onRulesLate,
  rulesHeadingRef,
  onPlan,
  onPause,
  onResume,
}: Props) {
  const rulesId = useId();
  const periodId = useId();
  // The boxes as Edit opened them, null while the editor is closed. The editor
  // works from this copy and stays through every read, a failed one included,
  // so a save in it always reports its outcome (#5281 item 2).
  const [opened, setOpened] = useState<RulesDraft | null>(null);
  const editing = opened !== null;
  const [nowMs] = useState(() => Date.now());
  const draft = programme ? draftFrom(programme) : null;
  // While a read runs, the cached state is not shown and Edit, Pause and Resume are off.
  // An open editor keeps its own copy, so a read that lands meanwhile does not disturb it.
  const reading = fetching && !editing;

  // A failed read in the card's own words. The card shows it in place of the
  // rules; an open editor shows it above its boxes (#5281 review M1).
  const readProblem: ReactNode = error ? (
    isRefusal(error) ? (
      <Refusal error={error} />
    ) : (
      <StateBlock
        variant="error"
        what="how inviters earn"
        reason={serverWords(error)}
        onRetry={onRetry}
      />
    )
  ) : null;

  let rules: ReactNode;
  let period: ReactNode;
  if (error) {
    rules = readProblem;
    period = isRefusal(error) ? (
      <Refusal error={error} />
    ) : (
      <StateBlock
        variant="error"
        what="the special bonus period"
        reason={serverWords(error)}
        onRetry={onRetry}
      />
    );
  } else if (pending || !programme || reading) {
    rules = (
      <StateBlock
        variant="loading"
        shape="lines"
        count={8}
        label="Loading how inviters earn"
      />
    );
    period = (
      <StateBlock
        variant="loading"
        shape="lines"
        count={2}
        label="Loading the special bonus period"
      />
    );
  } else {
    rules = (
      <KeyValueList
        labelWidth={170}
        parts={[
          {
            items: [
              ...ruleLines(programme),
              {
                label: "Payouts",
                value: (
                  <PayoutsValue
                    paused={programme.paused}
                    onPause={canChange ? onPause : undefined}
                    onResume={canChange ? onResume : undefined}
                  />
                ),
              },
            ],
          },
        ]}
      />
    );
    if (hasPeriod(programme.period)) {
      const items: KeyValueItem[] = periodLines(
        programme.period,
        programme.percent,
      );
      const status = periodStatus(programme.period, nowMs);
      if (status) items.unshift({ label: "Status", pill: status });
      period = <KeyValueList labelWidth={170} parts={[{ items }]} />;
    } else {
      period = (
        <p className="text-ggc-body text-ggc-ink-muted m-0">None planned</p>
      );
    }
  }
  // An open editor stays through a read that fails or lands without a rule:
  // unmounting it mid-save would drop its outcome and its "not confirmed" line
  // (#5281 item 2). It keeps its own copy of the boxes, and it stays the one
  // element here, so it is never rebuilt mid-save. Until a read answers, it
  // shows a failed read above its boxes and a dash for Payouts and the start
  // date, never the last good read as current (#5281 review M1).
  if (opened && programme) {
    rules = (
      <RulesEditor
        programme={programme}
        initial={opened}
        readProblem={readProblem}
        unknown={Boolean(error) || fetching}
        onCancel={() => setOpened(null)}
        onSaved={() => {
          setOpened(null);
          onSaved();
        }}
        onUnconfirmed={(error) => {
          setOpened(null);
          onRulesUnconfirmed(error);
        }}
        onRefused={onRulesRefused}
        onLate={onRulesLate}
      />
    );
  }

  const editButton =
    canChange && programme && !editing ? (
      <Button
        variant="secondary"
        size="header"
        icon="sliders"
        disabled={draft === null || reading}
        title={
          draft === null
            ? "Some rules did not load, so they cannot be edited"
            : undefined
        }
        aria-label="Edit how inviters earn"
        onClick={() => setOpened(draft)}
      >
        Edit
      </Button>
    ) : undefined;
  // Plan stays off during any read, even with the editor open: the form takes its opening copy from the read (#5244 review R2).
  const planButton =
    canChange && programme ? (
      <Button
        variant="secondary"
        size="header"
        icon="calendar"
        disabled={fetching}
        onClick={onPlan}
      >
        Plan a bonus period
      </Button>
    ) : undefined;

  return (
    <>
      <section
        aria-labelledby={rulesId}
        className={`${CARD} ${editing ? "border-ggc-accent" : "border-ggc-line"}`}
      >
        <CardHead
          id={rulesId}
          headingRef={rulesHeadingRef}
          title="How inviters earn"
          text={editing ? EDIT_LINE : RULES_LINE}
          action={editButton}
        />
        {rules}
      </section>
      <section aria-labelledby={periodId} className={`${CARD} border-ggc-line`}>
        <CardHead
          id={periodId}
          title="Special bonus period"
          text={PERIOD_LINE}
          action={planButton}
        />
        {period}
      </section>
    </>
  );
}
