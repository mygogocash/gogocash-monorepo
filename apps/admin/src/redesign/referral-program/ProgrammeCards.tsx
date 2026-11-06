"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";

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

/**
 * A refusal's words, with no Try again: asking again cannot change the
 * answer. A 403 with no words reads the plain no-permission line (#5363).
 * They take focus when they answer a Try again (tabIndex -1: no Tab stop).
 */
function Refusal({
  error,
  ref,
}: {
  error: unknown;
  ref: Ref<HTMLParagraphElement>;
}) {
  return (
    <p ref={ref} tabIndex={-1} className="text-ggc-body text-ggc-ink-muted m-0">
      {refusalWords(error)}
    </p>
  );
}

/** The two cards, each with its own Try again. */
type Card = "rules" | "period";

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
  const periodHeadingRef = useRef<HTMLHeadingElement>(null);
  const rulesRefusalRef = useRef<HTMLParagraphElement>(null);
  const periodRefusalRef = useRef<HTMLParagraphElement>(null);
  // The card whose Try again was pressed, until the read it started answers.
  const retried = useRef<Card | null>(null);

  function retry(card: Card) {
    retried.current = card;
    onRetry();
  }

  // Try again leaves with its block once the read answers: the rules, the
  // period, the editor's boxes or a refusal take its place. Focus then goes to
  // that card's refusal words, else its heading, never the page body (#5281
  // follow-up, rule 8). Focus the admin has moved since stays where it is, a
  // Try again whose read fails again keeps its own button, and a read nobody
  // asked for takes no focus.
  useEffect(() => {
    const card = retried.current;
    if (fetching || card === null) return;
    retried.current = null;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    const target =
      card === "rules"
        ? (rulesRefusalRef.current ?? rulesHeadingRef.current)
        : (periodRefusalRef.current ?? periodHeadingRef.current);
    target?.focus();
  }, [fetching, rulesHeadingRef]);

  // A failed read in the card's own words. The card shows it in place of the
  // rules; an open editor shows it above its boxes (#5281 review M1).
  const readProblem: ReactNode = error ? (
    isRefusal(error) ? (
      <Refusal ref={rulesRefusalRef} error={error} />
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
      <Refusal ref={periodRefusalRef} error={error} />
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
