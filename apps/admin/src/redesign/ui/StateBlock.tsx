"use client";

import type { ReactNode } from "react";

import { FrameIcon } from "../frame/frameIcons";
import Button from "./Button";
import ErrorLine from "./ErrorLine";
import { focusFilterRow } from "./focusFilterRow";
import { ListMotionStyle, SHIMMER } from "./listMotion";

/** `rows` for a table or list, `frames` for summary frames, `lines` for a text block or a panel section. */
export type StateBlockShape = "rows" | "frames" | "lines";

export type StateBlockProps =
  | {
      /** Grey blocks in the shape of the content while it loads. One sheen sweeps the block and stops when the block unmounts. Reduced motion keeps the block still. The page puts `aria-busy` on its own list container, not here. */
      variant: "loading";
      shape: StateBlockShape;
      /** How many rows, frames or lines. Default 5 rows, 4 frames, 3 lines. */
      count?: number;
      /** Read to screen readers: "Loading brands". Default "Loading". */
      label?: string;
    }
  | {
      /** Nothing to show. */
      variant: "empty";
      /** One sentence: "No brands match these filters in Thailand". */
      title: string;
      /** One more sentence, the way out: "Check the spelling, or search by offer ID." */
      text?: string;
      /** The list is filtered: shows "Clear filters", which calls this. */
      onClearFilters?: () => void;
      /** The next step for a list that is empty without filters: a Button or ButtonLink ("Create brand"). */
      action?: ReactNode;
    }
  | {
      /** A read that failed. */
      variant: "error";
      /** What did not load, after "Could not load": "brands" reads "Could not load brands". */
      what: string;
      /** The API's reason as it came: `getApiErrorMessage(error)`. */
      reason: string;
      onRetry: () => void;
    }
  | {
      /**
       * A list's read in one place, loading or failed (#5710 UX 17): grey
       * blocks in the content's shape while it loads, then the dashed Could
       * not load box with the E1 error kit's line (`ErrorLine`: the case's
       * words, the support code and only the buttons that case allows), so
       * every list page fails in the same words. Draw it at one place for as
       * long as the read is pending or failed. The line stays on the page in
       * both states: its status region is there before a wait arrives
       * (LESSONS #5226), and Try again, which turns the box back into grey
       * blocks, hands focus to the page's main panel, never the body
       * (`KeepFocus`, review L2).
       */
      variant: "read";
      /** What did not load, after "Could not load": "claims" reads "Could not load claims". */
      what: string;
      shape: StateBlockShape;
      /** How many rows, frames or lines while it loads. */
      count?: number;
      /** Read to screen readers while it loads: "Loading claims". Default "Loading". */
      label?: string;
      /** What the read failed with, as the client rejected it; null while it loads. */
      error: unknown;
      onRetry: () => void;
    }
  | {
      /** A number the server does not have yet. Never drawn as 0. */
      variant: "notYet";
      /** What is not available yet: "Clicks today". */
      label: string;
    }
  | {
      /** A drawn part whose server is not live yet (guideline section 6). */
      variant: "waiting";
      /** The drawn part. It shows greyed, and it cannot be used or focused. */
      children: ReactNode;
    }
  | {
      /** A feature behind a switch that is off. */
      variant: "off";
      /** The switch as admins know it: "Extra cashback". */
      switchName: string;
    };

const DEFAULT_COUNT: Record<StateBlockShape, number> = {
  rows: 5,
  frames: 4,
  lines: 3,
};

const LINE_WIDTHS = ["w-full", "w-4/5", "w-3/5"] as const;

// The approved states board's dashed box (BrandsStates.dc.html, "No results").
const BOX =
  "rounded-ggc-xl border-ggc-line-strong font-ggc flex flex-col items-center gap-2 border border-dashed px-6 py-10 text-center";

function Loading({
  shape,
  count,
  label,
}: {
  shape: StateBlockShape;
  count: number;
  label: string;
}) {
  const keys = Array.from({ length: count }, (_, index) => index);
  const sheen = <span aria-hidden="true" data-shimmer="" className={SHIMMER} />;
  return (
    <>
      <div role="status" className="font-ggc">
        <span className="sr-only">{label}</span>
        {shape === "rows" ? (
          <div className="rounded-ggc-xl border-ggc-line relative overflow-hidden border">
            <div className="bg-ggc-subtle h-9" />
            {keys.map((key) => (
              <div
                key={key}
                data-block="row"
                className="border-ggc-line flex items-center gap-3 border-t px-4 py-3.5"
              >
                <span className="rounded-ggc-lg bg-ggc-subtle size-10 shrink-0" />
                <span className="flex min-w-0 flex-auto flex-col gap-2">
                  <span className="rounded-ggc-pill bg-ggc-line h-3 w-3/5" />
                  <span className="rounded-ggc-pill bg-ggc-subtle h-2.5 w-2/5" />
                </span>
              </div>
            ))}
            {sheen}
          </div>
        ) : shape === "frames" ? (
          <div className="relative flex flex-wrap gap-3">
            {keys.map((key) => (
              <div
                key={key}
                data-block="frame"
                className="rounded-ggc-xl border-ggc-line flex min-w-[180px] flex-1 flex-col gap-3 border px-4 py-3.5"
              >
                <span className="rounded-ggc-pill bg-ggc-line h-3 w-1/2" />
                <span className="rounded-ggc-pill bg-ggc-subtle h-6 w-2/3" />
              </div>
            ))}
            {sheen}
          </div>
        ) : (
          <div className="relative flex flex-col gap-2">
            {keys.map((key) => (
              <span
                key={key}
                data-block="line"
                className={`rounded-ggc-pill bg-ggc-line block h-3 ${LINE_WIDTHS[key % LINE_WIDTHS.length]}`}
              />
            ))}
            {sheen}
          </div>
        )}
      </div>
      <ListMotionStyle />
    </>
  );
}

/**
 * The StateBlock card: one look for every state a page draws. Loading is grey
 * blocks in the content's shape; Empty and Could not load are the approved
 * dashed box; Not available yet is a dashed card that never shows 0; Waiting
 * on the server greys the drawn part; Switched off is one grey line.
 */
export default function StateBlock(props: StateBlockProps) {
  if (props.variant === "loading") {
    return (
      <Loading
        shape={props.shape}
        count={props.count ?? DEFAULT_COUNT[props.shape]}
        label={props.label ?? "Loading"}
      />
    );
  }
  if (props.variant === "empty") {
    const { title, text, onClearFilters, action } = props;
    return (
      <div className={BOX}>
        <FrameIcon
          name={onClearFilters ? "search" : "inbox"}
          size={28}
          className="text-ggc-ink-faint"
        />
        <p className="text-ggc-body text-ggc-ink m-0 font-bold">{title}</p>
        {text ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0 max-w-[420px]">
            {text}
          </p>
        ) : null}
        {onClearFilters || action ? (
          <div className="mt-2 flex flex-wrap justify-center gap-2">
            {onClearFilters ? (
              <Button
                variant="secondary"
                onClick={(event) => {
                  const button = event.currentTarget;
                  const before = document.activeElement;
                  onClearFilters();
                  // A page that moved focus itself (Fee coupons) keeps it.
                  if (document.activeElement === before) {
                    focusFilterRow(button);
                  }
                }}
              >
                Clear filters
              </Button>
            ) : null}
            {action}
          </div>
        ) : null}
      </div>
    );
  }
  if (props.variant === "read") {
    const failed = props.error !== null && props.error !== undefined;
    const title = `Could not load ${props.what}`;
    // One element tree for both states: the first child swaps between the
    // grey blocks and the box's icon and title, while the second, the error
    // line, stays mounted across the swap.
    return (
      <div className={failed ? BOX : undefined}>
        {failed ? (
          <>
            <FrameIcon
              name="warning"
              size={28}
              className="text-ggc-ink-faint"
            />
            {/* Read inside the line's alert (`about`), so not twice. */}
            <p
              aria-hidden="true"
              className="text-ggc-body text-ggc-ink m-0 font-bold"
            >
              {title}
            </p>
          </>
        ) : (
          <Loading
            shape={props.shape}
            count={props.count ?? DEFAULT_COUNT[props.shape]}
            label={props.label ?? "Loading"}
          />
        )}
        <div className={failed ? "max-w-[420px] text-left" : "contents"}>
          <ErrorLine
            error={failed ? props.error : null}
            op="read"
            about={`${title}.`}
            onRetry={props.onRetry}
          />
        </div>
      </div>
    );
  }
  if (props.variant === "error") {
    return (
      <div role="alert" className={BOX}>
        <FrameIcon name="warning" size={28} className="text-ggc-ink-faint" />
        <p className="text-ggc-body text-ggc-ink m-0 font-bold">
          {`Could not load ${props.what}`}
        </p>
        <p className="text-ggc-body text-ggc-ink-muted m-0 max-w-[420px]">
          {props.reason}
        </p>
        <div className="mt-2">
          <Button variant="secondary" onClick={props.onRetry}>
            Try again
          </Button>
        </div>
      </div>
    );
  }
  if (props.variant === "notYet") {
    return (
      <div className="rounded-ggc-xl border-ggc-line-strong font-ggc flex flex-col gap-1 border border-dashed px-4 py-3.5">
        <span className="text-ggc-caption text-ggc-ink-muted">
          {props.label}
        </span>
        <span className="text-ggc-body text-ggc-ink-muted font-medium">
          Not available yet
        </span>
      </div>
    );
  }
  if (props.variant === "waiting") {
    return (
      <div className="font-ggc flex flex-col gap-2">
        <div
          inert
          aria-hidden="true"
          className="pointer-events-none opacity-50 select-none"
        >
          {props.children}
        </div>
        <p className="text-ggc-caption text-ggc-ink-muted m-0">
          Waiting on the server
        </p>
      </div>
    );
  }
  return (
    <p className="font-ggc text-ggc-body text-ggc-ink-muted m-0">
      {`Switched off: ${props.switchName}`}
    </p>
  );
}
