"use client";

import { useEffect, useRef, type ReactNode, type Ref } from "react";

import {
  isRefusal,
  refusalWords,
} from "../referral-payouts/referralPayoutsModel";
import Button from "../ui/Button";

import { BackLink } from "./MemberHub";
import type { MemberChip } from "./memberModel";

/** The board's form block: fields that wrap, 12px apart, in a 16px box. */
export const FORM_BOX =
  "border-ggc-line rounded-ggc-xl flex flex-wrap items-start gap-3 border p-4";
/** One labelled field; the caller adds its share of the row (`flex-[1_1_240px]`). */
export const FORM_FIELD = "flex min-w-40 flex-col gap-1.5";
export const FORM_LABEL = "text-ggc-body text-ggc-ink font-medium";
// control-ok: the board's 36px form controls, on the strong line.
/** A control of its own width (the 112px code box). */
export const FORM_CONTROL_FIXED =
  "box-border h-9 min-w-0 rounded-ggc-md border border-ggc-line-strong bg-ggc-field font-ggc text-ggc-body text-ggc-ink placeholder:text-ggc-ink-faint disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";
/** A control filling its field. */
export const FORM_CONTROL = `${FORM_CONTROL_FIXED} w-full`;

/**
 * The head every member section page draws (MemberC board, isDrill): the
 * back link to the hub, then the title, the member chip and the page's action
 * on one row over a hairline.
 */
export function DrillHeader({
  backHref,
  backLabel,
  title,
  chip,
  action,
  danger = false,
}: {
  backHref: string;
  backLabel: string;
  title: string;
  chip: MemberChip;
  action?: ReactNode;
  /** The delete page draws its title in the danger colour. */
  danger?: boolean;
}) {
  return (
    <>
      <BackLink href={backHref} label={backLabel} />
      <div className="border-ggc-line flex flex-wrap items-center gap-3 border-b pb-4">
        <h1
          className={`text-ggc-page-title m-0 font-bold ${danger ? "text-ggc-danger" : "text-ggc-ink"}`}
        >
          {title}
        </h1>
        <span className="rounded-ggc-pill border-ggc-line text-ggc-body text-ggc-ink-muted inline-flex min-w-0 items-center gap-2 border py-[3px] pr-2.5 pl-[3px]">
          <span
            aria-hidden="true"
            className="bg-ggc-accent-soft text-ggc-caption text-ggc-accent-strong flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-bold"
          >
            {chip.initials}
          </span>
          {chip.text}
        </span>
        <span className="flex-auto" />
        {action}
      </div>
    </>
  );
}

/**
 * One block of a section page: its heading (16px, or 20px for a part's own
 * head), a faint note, a count chip, tools on the right, a line under it.
 */
export function DrillBlock({
  title,
  big = false,
  note,
  chip,
  aside,
  desc,
  titleRef,
  children,
}: {
  title?: string;
  /** The board's H2 head (20/28): "Benefits", "Credit score". */
  big?: boolean;
  /** Caption beside the title: "Last updated 10/10/2026". */
  note?: string;
  chip?: string;
  /** At the row's right edge: a range toggle, the head's button. */
  aside?: ReactNode;
  desc?: string;
  /**
   * Makes the title a focus target (tabIndex -1), for a dialog's return focus
   * when its opener has left the page (#5478).
   */
  titleRef?: Ref<HTMLHeadingElement>;
  children?: ReactNode;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-2.5">
      {title ? (
        <div className="flex min-h-8 flex-wrap items-center gap-2">
          <h2
            ref={titleRef}
            tabIndex={titleRef ? -1 : undefined}
            className={`text-ggc-ink m-0 font-bold ${big ? "text-ggc-section-title" : "text-ggc-card-title"}`}
          >
            {title}
          </h2>
          {note ? (
            <span className="text-ggc-caption text-ggc-ink-faint">{note}</span>
          ) : null}
          {chip ? (
            <span className="rounded-ggc-pill border-ggc-line bg-ggc-subtle text-ggc-caption text-ggc-ink-muted border px-2 py-0.5">
              {chip}
            </span>
          ) : null}
          {aside ? (
            <>
              <span className="flex-auto" />
              {aside}
            </>
          ) : null}
        </div>
      ) : null}
      {desc ? (
        <p className="text-ggc-body text-ggc-ink-muted -mt-1.5 mb-0">{desc}</p>
      ) : null}
      {children}
    </section>
  );
}

/**
 * A read that failed: what failed, in the danger colour, and Try again. A
 * refusal (403) is the server's words in one grey announced line with no Try
 * again, as page 46 draws it, since trying again cannot change it (#5363).
 *
 * A Try again that comes back refused takes the focused button away, so
 * focus goes to the refusal's words, never the page body (rule 8). Focus the
 * admin has moved since stays where it is, and a refusal on the first read
 * takes none: nothing was pressed.
 */
export function LoadError({
  message,
  error,
  onRetry,
}: {
  message: string;
  /** What the read failed with; a 403 is drawn as a refusal. */
  error: unknown;
  onRetry: () => void;
}) {
  const refused = isRefusal(error);
  // Try again was pressed here and has not met a refusal since.
  const retried = useRef(false);
  const refusalRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!refused || !retried.current) return;
    retried.current = false;
    const active = document.activeElement;
    if (active === null || active === document.body) {
      refusalRef.current?.focus();
    }
  }, [refused]);

  if (refused) {
    return (
      <p
        ref={refusalRef}
        role="alert"
        tabIndex={-1}
        className="text-ggc-body text-ggc-ink-muted m-0"
      >
        {refusalWords(error)}
      </p>
    );
  }
  return (
    <div className="flex flex-col items-start gap-3">
      <p className="text-ggc-body text-ggc-danger m-0">{message}</p>
      <Button
        variant="secondary"
        size="header"
        onClick={() => {
          retried.current = true;
          onRetry();
        }}
      >
        Try again
      </Button>
    </div>
  );
}
