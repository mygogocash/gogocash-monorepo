"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { timeZoneNoteText, type TimeClock } from "./format";
import { useDocumentTitle } from "./frame/documentTitle";
import { FrameIcon, type FrameIconName } from "./frame/frameIcons";

export type PageHeaderTab = {
  label: string;
  href: string;
  current?: boolean;
};

/**
 * The icon tile's soft fill and its own ink, one family each: Missing
 * conversions is `warning`, Rewards and compensation is `plus`.
 */
export type PageHeaderTile =
  "accent" | "info" | "warning" | "danger" | "gold" | "violet" | "plus";

const TILE_CLASSES: Record<PageHeaderTile, string> = {
  accent: "bg-ggc-accent-soft text-ggc-accent-strong",
  info: "bg-ggc-info-soft text-ggc-info",
  warning: "bg-ggc-warning-soft text-ggc-warning",
  danger: "bg-ggc-danger-soft text-ggc-danger",
  gold: "bg-ggc-gold-soft text-ggc-gold",
  violet: "bg-ggc-violet-soft text-ggc-violet",
  plus: "bg-ggc-plus-soft text-ggc-plus",
};

type Props = {
  title: string;
  /**
   * The record the page is about (a brand's name), added to the browser tab's
   * title after the heading: `<title> · <record> | GoGoCash Admin`. Never drawn.
   */
  record?: string | null;
  icon: FrameIconName;
  /** The tile's colour family. */
  tile?: PageHeaderTile;
  /** One or two lines in `ink-muted` that state the page's rule. */
  subtitle?: ReactNode;
  /** Adds the dashed "Sample data" chip; every mocked page sets it. */
  sample?: boolean;
  /** The chip with other words; overrides `sample`. */
  badge?: string;
  /** Buttons on the right of the header. The card keeps the header to tile, title, chip and subtitle; use sparingly. */
  actions?: ReactNode;
  /** Replaces the icon tile, e.g. a brand's own logo on its page (Page 6). */
  media?: ReactNode;
  /** Status pills after the H1, before the chip: a brand's "Live" (Page 6). */
  pills?: ReactNode;
  /** The page's view tabs; omit for a page without views. */
  tabs?: readonly PageHeaderTab[];
  tabsLabel?: string;
  /**
   * Adds the one zone note under the subtitle, on a page that shows times,
   * set to the clock those times are printed on: `"viewer"` for the kit's
   * list cells (`DateTimeCell`, `formatDateTimeLine`), `"bangkok"` when every
   * time on the page is on the Bangkok clock. The line then names that clock
   * for each viewer (`timeZoneNoteText`).
   */
  timeZoneNote?: TimeClock;
};

/**
 * The zone note's line, for a header that is not `PageHeader` (Withdraw's
 * heads): "Times in Bangkok time", or the viewer's own zone when the page's
 * cells are on a viewer clock that is not Bangkok's.
 */
export function TimeZoneNote({
  clock,
  className = "",
}: {
  clock: TimeClock;
  className?: string;
}) {
  return (
    <p className={`text-ggc-caption text-ggc-ink-faint m-0 ${className}`}>
      {timeZoneNoteText(clock)}
    </p>
  );
}

/**
 * The PageHeader card: a 40px tinted icon tile, the one H1, the dashed Sample
 * data chip and a one-line subtitle, closed by a `line` hairline. With view
 * tabs, the tab row's own line closes the header instead, so there is one
 * hairline, not two. A redesigned page renders this as its first block inside
 * the frame.
 */
export default function PageHeader({
  title,
  record,
  icon,
  tile = "accent",
  subtitle,
  sample = false,
  badge,
  actions,
  media,
  pills,
  tabs,
  tabsLabel,
  timeZoneNote,
}: Props) {
  useDocumentTitle(title, record);
  const chip = badge ?? (sample ? "Sample data" : undefined);
  const hasTabs = Boolean(tabs && tabs.length > 0);

  return (
    <div className="flex flex-col">
      <div
        className={`flex flex-wrap items-start gap-3 pb-4 max-md:grid max-md:grid-cols-[auto_minmax(0,1fr)] ${
          hasTabs ? "" : "border-ggc-line border-b"
        }`}
      >
        {media ?? (
          <span
            aria-hidden="true"
            className={`rounded-ggc-lg flex h-10 w-10 flex-[0_0_40px] items-center justify-center ${TILE_CLASSES[tile]}`}
          >
            <FrameIcon name={icon} size={20} />
          </span>
        )}
        <div className="flex min-w-0 flex-[1_1_360px] flex-col gap-0.5 max-md:contents">
          <div className="flex min-w-0 flex-wrap items-center gap-2 max-md:self-center">
            <h1 className="text-ggc-page-title text-ggc-ink m-0 font-bold">
              {title}
            </h1>
            {pills}
            {chip ? (
              <span className="rounded-ggc-pill border-ggc-line-strong text-ggc-caption text-ggc-ink-muted border border-dashed px-2.5 py-0.5">
                {chip}
              </span>
            ) : null}
          </div>
          {subtitle ? (
            <p className="text-ggc-body text-ggc-ink-muted m-0 max-w-[75ch] max-md:col-span-2">
              {subtitle}
            </p>
          ) : null}
          {timeZoneNote ? (
            <TimeZoneNote clock={timeZoneNote} className="max-md:col-span-2" />
          ) : null}
        </div>
        {actions ? (
          <div className="ml-auto flex flex-wrap items-center gap-2 max-md:col-span-2 max-md:ml-0">
            {actions}
          </div>
        ) : null}
      </div>
      {hasTabs && tabs ? (
        <nav
          aria-label={tabsLabel ?? `${title} views`}
          className="border-ggc-line flex flex-wrap gap-6 border-b"
        >
          {tabs.map((tab) => (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={tab.current ? "page" : undefined}
              className={`text-ggc-body focus-visible:outline-ggc-focus -mb-px pb-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 ${
                tab.current
                  ? "border-ggc-ink text-ggc-ink border-b-2 font-bold"
                  : "text-ggc-ink-muted hover:text-ggc-ink"
              }`}
            >
              {tab.label}
            </Link>
          ))}
        </nav>
      ) : null}
    </div>
  );
}
