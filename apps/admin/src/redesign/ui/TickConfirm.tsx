"use client";

import { useEffect, useRef, useState, type ChangeEvent } from "react";

import type { DateInput } from "@/lib/dateFormat";

import { formatDateTimeLine } from "../format";
import Button from "./Button";
import Notice from "./Notice";

/** Who recorded the action and when: "Submitted by ploy.k · 13/10/2026 · 10:20". */
export type TickRecord = { by: string; at: DateInput };

type RecordsProps = {
  /**
   * A tick that records an action (Missing conversions: "I filed this order
   * in Involve Asia's Missing Conversion Tool."). One-way: once ticked it is
   * replaced by the record line and there is no untick or undo control.
   */
  mode: "records";
  /** The sentence beside the box: what the tick confirms. */
  text: string;
  /** The signed-in admin, for the record line the tick writes ("admin.ad (you)"). */
  admin: string;
  /** A record that already exists. Once one is shown, the box never comes back. */
  record?: TickRecord | null;
  /** Called once, with the moment of the tick. */
  onRecord: (at: Date) => void;
  disabled?: boolean;
};

type UnlocksProps = {
  /**
   * A tick that only unlocks a final button (Rewards and compensation: "I
   * checked all 3 members, amounts and paid dates" unlocks "Give 3 rewards").
   * It can be unticked until the button is pressed; pressing it is final.
   */
  mode: "unlocks";
  text: string;
  /** Names the result, from the count: "Give 2 rewards". */
  actionLabel: string;
  onAction: () => void;
  /**
   * Changes whenever the list changes (a count, or a hash of the IDs). Any
   * change unticks the box and re-enables it after a press.
   */
  resetKey: string | number;
  /** Shows "Clear list" (or `clearLabel`), always enabled. */
  onClear?: () => void;
  clearLabel?: string;
  /** Holds the box and the action off, e.g. while the list is empty. */
  disabled?: boolean;
};

export type TickConfirmProps = RecordsProps | UnlocksProps;

const CHECKBOX =
  "accent-ggc-accent mt-px size-4.5 shrink-0 cursor-pointer disabled:cursor-not-allowed";
const SENTENCE = "font-ggc text-ggc-body text-ggc-ink";

/**
 * The TickConfirm card: a tick box that confirms one step. `records` is the
 * standalone box in a claim panel and is one-way by construction: it takes no
 * `checked` prop, and the first tick swaps the box for the green record line.
 * `unlocks` is the list footer (tick, Clear list, Give N rewards).
 */
export default function TickConfirm(props: TickConfirmProps) {
  return props.mode === "records" ? (
    <RecordsTick {...props} />
  ) : (
    <UnlocksTick {...props} />
  );
}

function RecordsTick({
  text,
  admin,
  record,
  onRecord,
  disabled,
}: RecordsProps) {
  // The first record ever shown is kept, so neither a parent re-render
  // without `record` nor a stale prop can bring the box back.
  const [kept, setKept] = useState<TickRecord | null>(record ?? null);
  if (record && !kept) setKept(record);
  const shown = record ?? kept;

  const ticked = useRef(false);
  const focusLine = useRef(false);
  const lineRef = useRef<HTMLDivElement>(null);

  // The box the admin just ticked is gone; move focus to the line that
  // replaced it, so a keyboard user is not dropped at the top of the page.
  useEffect(() => {
    if (shown && focusLine.current) {
      focusLine.current = false;
      lineRef.current?.focus();
    }
  }, [shown]);

  function onChange(event: ChangeEvent<HTMLInputElement>) {
    if (!event.target.checked || ticked.current) return;
    ticked.current = true;
    focusLine.current = true;
    const at = new Date();
    setKept({ by: admin, at });
    onRecord(at);
  }

  if (shown) {
    return (
      <Notice ref={lineRef} tabIndex={-1} tone="confirmation">
        {`Submitted by ${shown.by} · ${formatDateTimeLine(shown.at)}`}
      </Notice>
    );
  }

  return (
    <div className="rounded-ggc-xl border-ggc-accent-tint-line bg-ggc-accent-tint flex flex-col gap-3 border px-4 py-3.5">
      <label className="flex cursor-pointer items-start gap-2.5">
        <input
          type="checkbox"
          checked={false}
          disabled={disabled}
          onChange={onChange}
          className={CHECKBOX}
        />
        <span className={SENTENCE}>{text}</span>
      </label>
    </div>
  );
}

type UnlockState = { key: string | number; ticked: boolean; pressed: boolean };

function UnlocksTick({
  text,
  actionLabel,
  onAction,
  resetKey,
  onClear,
  clearLabel = "Clear list",
  disabled = false,
}: UnlocksProps) {
  const [state, setState] = useState<UnlockState>({
    key: resetKey,
    ticked: false,
    pressed: false,
  });
  // Derived, not synced: state from an older list reads as unticked.
  const current = Object.is(state.key, resetKey)
    ? state
    : { key: resetKey, ticked: false, pressed: false };
  const canAct = current.ticked && !current.pressed && !disabled;

  function onChange(event: ChangeEvent<HTMLInputElement>) {
    if (current.pressed) return;
    setState({ key: resetKey, ticked: event.target.checked, pressed: false });
  }

  function onPress() {
    if (!canAct) return;
    // Final: the box and the button stay locked until the list changes.
    setState({ key: resetKey, ticked: true, pressed: true });
    onAction();
  }

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pt-0.5">
      <label className="flex flex-[1_1_360px] cursor-pointer items-start gap-2.5">
        <input
          type="checkbox"
          checked={current.ticked}
          disabled={disabled || current.pressed}
          onChange={onChange}
          className={CHECKBOX}
        />
        <span className={SENTENCE}>{text}</span>
      </label>
      {onClear ? (
        <Button variant="secondary" onClick={onClear}>
          {clearLabel}
        </Button>
      ) : null}
      <Button variant="primary" disabled={!canAct} onClick={onPress}>
        {actionLabel}
      </Button>
    </div>
  );
}
