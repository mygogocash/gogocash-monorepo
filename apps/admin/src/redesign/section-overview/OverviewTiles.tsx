"use client";

import type { UseQueryResult } from "@tanstack/react-query";
import Link from "next/link";
import type { ReactNode } from "react";

import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import { focusablePage } from "../frame/focusablePage";
import { isLoopoThemeOn } from "../loopoTheme";
import { FrameIcon } from "../frame/frameIcons";
import Button from "../ui/Button";
import KeepFocus from "../ui/KeepFocus";
import RefusalLine, { useRefusalFocus } from "../ui/RefusalLine";
import { isRefusal } from "../ui/refusal";
import StateBlock from "../ui/StateBlock";

const COUNT = new Intl.NumberFormat("en-US");

/** A summary frame's card (SummaryFrames), as one cell of the grid. */
const CELL =
  "rounded-ggc-2xl border-ggc-line bg-ggc-surface text-ggc-ink flex min-w-0 flex-1 flex-col gap-1.5 border px-6 py-5";

const LABEL = "text-ggc-body text-ggc-ink-muted";

/**
 * A tile in the Loopo look (`loopo` piece), as Loopo's KPI card draws it
 * (`components/kpi-card.tsx`, Ingot UI, MIT): the label on the card, the
 * number and its lines in an inner well, the card shadow under the hairline.
 */
const CELL_LOOPO =
  "rounded-ggc-2xl border-ggc-line bg-ggc-surface text-ggc-ink shadow-ggc-selected flex min-w-0 flex-1 flex-col gap-3 border p-3";
const LABEL_LOOPO = "px-1";
const WELL_LOOPO =
  "rounded-ggc-md bg-ggc-subtle flex min-w-0 flex-auto flex-col gap-1.5 p-3";

/**
 * The overview's tiles: as many 240px columns as fit (four on a desktop, two
 * on a tablet, one on a phone). `KeepFocus` keeps focus off the page body when
 * a control inside the grid goes while the grid itself updates, as it does
 * when the read that draws the grid sits above it (the Inbox). A read inside
 * a tile updates only that tile, so its Try again parks focus itself
 * (`OverviewRead`).
 */
export function OverviewGrid({
  label,
  children,
}: {
  /** The list's name for a screen reader: "Money numbers". */
  label: string;
  children: ReactNode;
}) {
  return (
    <KeepFocus className="contents">
      <ul
        aria-label={label}
        className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(min(240px,100%),1fr))] items-stretch gap-4 p-0"
      >
        {children}
      </ul>
    </KeepFocus>
  );
}

/**
 * One number a manager scans: its label, the count and its unit, and up to two
 * short lines (an amount, the oldest wait). With `href`, the whole card opens
 * the page that explains the number. Without it, the card shows the number
 * and opens nothing: the caller leaves it out while the page behind the
 * number is still the classic page, which does not read the tile's filter and
 * so would not show the same number (review C1-M2).
 */
export function OverviewTile({
  label,
  href,
  value,
  unit,
  lines = [],
}: {
  label: string;
  href?: string;
  value: number;
  unit: string;
  lines?: readonly string[];
}) {
  const loopo = isLoopoThemeOn();
  const cell = loopo ? CELL_LOOPO : CELL;
  const figure = (
    <>
      <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="text-ggc-stat-large text-ggc-ink font-bold tabular-nums">
          {COUNT.format(value)}
        </span>
        <span className={LABEL}>{unit}</span>
      </span>
      {lines.map((line) => (
        <span key={line} className="text-ggc-caption text-ggc-ink-faint">
          {line}
        </span>
      ))}
    </>
  );
  const heading = (
    <span
      className={`${LABEL}${loopo ? ` ${LABEL_LOOPO}` : ""} flex items-start justify-between gap-2`}
    >
      {label}
      {href ? (
        <FrameIcon
          name="chevronRight"
          size={16}
          className="text-ggc-ink-faint mt-0.5 shrink-0"
        />
      ) : null}
    </span>
  );
  const body = loopo ? (
    <>
      {heading}
      <span className={WELL_LOOPO}>{figure}</span>
    </>
  ) : (
    <>
      {heading}
      {figure}
    </>
  );
  return (
    <li className="flex min-w-0">
      {href ? (
        <Link
          href={href}
          className={`${cell} hover:border-ggc-line-strong focus-visible:outline-ggc-focus font-ggc no-underline focus-visible:outline-2 focus-visible:outline-offset-2`}
        >
          {body}
        </Link>
      ) : (
        <div className={`${cell} font-ggc`}>{body}</div>
      )}
    </li>
  );
}

/**
 * One read and the tiles it draws. While it reads, and while it reads again
 * after a failure, each tile shows its label over grey lines; one status names
 * the read. A failure takes one cell: the server refusing (403) shows its own
 * words and no Try again, since trying again cannot change a refusal; any other
 * failure says why, with Try again.
 *
 * Each visit waits for its own read. The app's client keeps an answer for 30
 * minutes after a page closes, so on a return visit `query.data` is the copy
 * from the earlier visit until the new read answers; drawing it would show old
 * numbers as live links (review C1-M1). Until `isFetchedAfterMount`, the
 * tiles show their loading lines instead, as the Conversions page does for
 * its status counts (#5375). A caller's read asks again on every visit
 * (`refetchOnMount: "always"`), so this never waits for nothing.
 */
export function OverviewRead<T>({
  name,
  about,
  labels,
  query,
  children,
}: {
  /** The failure cell's label: "Withdraw requests". */
  name: string;
  /** What is read, for its lines: "the withdrawal totals". */
  about: string;
  /** The labels of the tiles the read draws, in order. */
  labels: readonly string[];
  query: UseQueryResult<T>;
  children: (data: T) => ReactNode;
}) {
  const failed = query.isError && !query.isFetching;
  const refused = failed && isRefusal(query.error);
  const focus = useRefusalFocus(refused);

  if (failed) {
    return (
      <li className={CELL}>
        <span className={LABEL}>{name}</span>
        {refused ? (
          <RefusalLine
            ref={focus.ref}
            error={query.error}
            about={`Could not load ${about}.`}
          />
        ) : (
          <>
            <p role="alert" className="text-ggc-body text-ggc-danger m-0">
              {`Could not load ${about}. ${getApiErrorMessage(query.error, "It did not answer.")}`}
            </p>
            <div>
              <Button
                variant="secondary"
                size="sm"
                onClick={(event) => {
                  // The button goes while the read runs. Money's reads sit
                  // inside the tiles, below the grid's KeepFocus, which then
                  // never updates, so focus waits on the page's main panel
                  // here (rule 8, CodeRabbit on #8910). A refusal then takes
                  // it on to the server's words (useRefusalFocus).
                  const main =
                    event.currentTarget.closest("main") ??
                    document.querySelector("main");
                  focusablePage(main)?.focus();
                  focus.retried();
                  void query.refetch();
                }}
              >
                Try again
              </Button>
            </div>
          </>
        )}
      </li>
    );
  }

  if (query.isError || query.data === undefined || !query.isFetchedAfterMount) {
    return labels.map((label, index) => (
      <li key={label} className={CELL}>
        <span className={LABEL}>{label}</span>
        {index === 0 ? (
          <StateBlock
            variant="loading"
            shape="lines"
            count={2}
            label={`Loading ${about}`}
          />
        ) : (
          <div aria-hidden="true">
            <StateBlock variant="loading" shape="lines" count={2} />
          </div>
        )}
      </li>
    ));
  }

  return children(query.data);
}
