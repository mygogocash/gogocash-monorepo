"use client";

import {
  useId,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";

import Button from "../ui/Button";
import KeyValueList, { type KeyValueItem } from "../ui/KeyValueList";
import { isRefusal } from "../ui/refusal";
import StateBlock from "../ui/StateBlock";
import RulesEditor, { PayoutsValue } from "./RulesEditor";
import {
  draftFrom,
  hasPeriod,
  periodLines,
  periodStatus,
  ruleLines,
  serverWords,
  type Programme,
  type RulesDraft,
} from "./referralProgramModel";
import { RefusalWords, useTryAgainFocus } from "./tryAgainFocus";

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
  /**
   * When the programme shown was answered (TanStack `dataUpdatedAt`, epoch
   * ms): the bonus period's Status compares its dates with this, so a re-read
   * moves Scheduled to Running (#5281 L4).
   */
  readAt: number;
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
  /**
   * The How inviters earn heading: the page focuses it when a Dismiss leaves
   * nothing nearer, and the card when a Try again's read answers (#5281).
   */
  rulesHeadingRef: RefObject<HTMLHeadingElement | null>;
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
  /** Given, focus can move to the heading (tabIndex -1: no Tab stop). */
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

/** Board 1A's two Super Admin cards, How inviters earn and Special bonus period, from one read. */
export default function ProgrammeCards({
  programme,
  readAt,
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
  const draft = programme ? draftFrom(programme) : null;
  const periodHeadingRef = useRef<HTMLHeadingElement>(null);
  const rulesRefusalRef = useRef<HTMLParagraphElement>(null);
  const periodRefusalRef = useRef<HTMLParagraphElement>(null);
  // Each card's Try again sends focus to that card's refusal words or its
  // heading, never the page body (#5281 follow-ups, rule 8). The editor's
  // Try again is the rules card's.
  const pressedTryAgain = useTryAgainFocus(fetching);

  function retry(card: "rules" | "period") {
    pressedTryAgain(
      card === "rules"
        ? {
            home: () => rulesHeadingRef.current,
            words: () => rulesRefusalRef.current,
          }
        : {
            home: () => periodHeadingRef.current,
            words: () => periodRefusalRef.current,
          },
    );
    onRetry();
  }

  // A failed read in the card's own words. The card shows it in place of the
  // rules; an open editor shows it above its boxes (#5281 review M1).
  const readProblem: ReactNode = error ? (
    isRefusal(error) ? (
      <RefusalWords ref={rulesRefusalRef} error={error} />
    ) : (
      <StateBlock
        variant="error"
        what="how inviters earn"
        reason={serverWords(error)}
        onRetry={() => retry("rules")}
      />
    )
  ) : null;

  let rules: ReactNode;
  let period: ReactNode;
  if (error) {
    rules = readProblem;
    period = isRefusal(error) ? (
      <RefusalWords ref={periodRefusalRef} error={error} />
    ) : (
      <StateBlock
        variant="error"
        what="the special bonus period"
        reason={serverWords(error)}
        onRetry={() => retry("period")}
      />
    );
  } else if (pending || !programme || fetching) {
    // While a read runs, neither card shows the cached state as current, and
    // Edit, Plan, Pause and Resume are off. An open editor keeps its own copy
    // (below), so a read that lands meanwhile does not disturb it; the bonus
    // period card has none, so it shows the read running even with the editor
    // open (#5281 follow-up).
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
      const status = periodStatus(programme.period, readAt);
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
        disabled={draft === null || fetching}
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
          headingRef={periodHeadingRef}
          title="Special bonus period"
          text={PERIOD_LINE}
          action={planButton}
        />
        {period}
      </section>
    </>
  );
}
