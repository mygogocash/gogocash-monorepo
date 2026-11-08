"use client";

import Link from "next/link";

import { useDocumentTitle } from "../frame/documentTitle";
import { frameLabel } from "../frame/frameNav";
import { FrameIcon, type FrameIconName } from "../frame/frameIcons";
import { TimeZoneNote } from "../PageHeader";

type LeadProps = {
  title: string;
  subtitle: string;
  /** The dashed "Sample data" chip, while the page reads the mock API. */
  sample?: boolean;
};

/**
 * The Withdraw board's page head (Option2): a 44px wallet tile, the H1 and
 * the dashed chip on one line, the subtitle under the title (indented past
 * the tile from 768px; at the page's edge below it, #5707). No hairline:
 * the board closes the frames with one instead.
 */
export function WithdrawLeadHeader({ title, subtitle, sample }: LeadProps) {
  useDocumentTitle(title);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-3">
        <span
          aria-hidden="true"
          className="rounded-ggc-xl bg-ggc-accent-soft text-ggc-accent flex h-11 w-11 items-center justify-center"
        >
          <FrameIcon name="wallet" size={22} />
        </span>
        {/* Below 768px the title box takes the rest of the tile's row and
            wraps inside it, so a long title wraps beside the tile instead
            of dropping to a row of its own (#5707). */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 max-md:min-w-0 max-md:flex-1">
          <h1 className="text-ggc-page-title text-ggc-ink m-0 font-bold">
            {title}
          </h1>
          {sample ? (
            <span className="rounded-ggc-pill border-ggc-line-strong text-ggc-caption text-ggc-ink-muted border border-dashed px-2.5 py-0.5">
              Sample data
            </span>
          ) : null}
        </div>
      </div>
      <p className="text-ggc-ink-muted m-0 md:ml-14">{subtitle}</p>
      <TimeZoneNote clock="viewer" className="md:ml-14" />
    </div>
  );
}

/** The two sub-pages' tile and chip colours on the board. */
const SUB_LOOK = {
  pending: {
    icon: "clock",
    tile: "bg-ggc-warning-soft text-ggc-warning",
    chip: "bg-ggc-warning-soft text-ggc-warning",
  },
  transferred: {
    icon: "checkCircle",
    tile: "bg-ggc-accent-soft text-ggc-accent",
    chip: "bg-ggc-accent-soft text-ggc-accent-strong",
  },
} as const satisfies Record<
  string,
  { icon: FrameIconName; tile: string; chip: string }
>;

export type WithdrawSubTab = {
  label: string;
  /** The count, or "—" while the totals load or failed: never 0 for a number the server has not given. */
  count?: number | string;
  href: string;
  current: boolean;
};

type SubProps = {
  look: keyof typeof SUB_LOOK;
  title: string;
  backHref: string;
  /** "3 to review", "28 requests"; left out until the totals load. */
  chip?: string;
  /** "To transfer:" or "Sent:", then its THB figure in ink. */
  total?: { label: string; value: string };
  tabs: readonly WithdrawSubTab[];
};

/**
 * The Withdraw board's sub-page head (Option2 pending and transferred views):
 * the back link, the tile, the H1 with its count chip and the total at the
 * right, then the view tabs, each with its count. Three blocks the page
 * spaces 24px apart.
 */
export function WithdrawSubHeader({
  look,
  title,
  backHref,
  chip,
  total,
  tabs,
}: SubProps) {
  // "Pending · Withdraw requests": the tab names the money page it belongs to
  // (#5705 review round 1, L1).
  useDocumentTitle(title, frameLabel("/withdraw"));
  const colours = SUB_LOOK[look];
  return (
    <>
      <Link
        href={backHref}
        className="text-ggc-accent focus-visible:outline-ggc-focus flex w-fit items-center gap-1.5 font-bold focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <FrameIcon name="arrowLeft" size={16} strokeWidth={2} />
        Back to {frameLabel("/withdraw")}
      </Link>
      <div className="flex flex-wrap items-center gap-3">
        <span
          aria-hidden="true"
          className={`rounded-ggc-xl flex h-11 w-11 items-center justify-center ${colours.tile}`}
        >
          <FrameIcon name={colours.icon} size={22} />
        </span>
        <h1 className="text-ggc-page-title text-ggc-ink m-0 font-bold">
          {title}
        </h1>
        {chip ? (
          <span
            className={`rounded-ggc-pill text-ggc-caption px-2 py-0.5 font-medium ${colours.chip}`}
          >
            {chip}
          </span>
        ) : null}
        <span className="flex-auto" />
        {total ? (
          <span className="text-ggc-ink-muted tabular-nums">
            {total.label}{" "}
            <strong className="text-ggc-ink">{total.value}</strong>
          </span>
        ) : null}
      </div>
      <TimeZoneNote clock="viewer" />
      <nav
        aria-label={`${title} views`}
        className="border-ggc-line flex flex-wrap gap-6 border-b"
      >
        {tabs.map((tab) => (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={tab.current ? "page" : undefined}
            className={`focus-visible:outline-ggc-focus -mb-px border-b-2 pb-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 ${
              tab.current
                ? "border-ggc-ink text-ggc-ink font-bold"
                : "text-ggc-ink-muted border-transparent"
            }`}
          >
            {tab.label}
            {tab.count !== undefined ? (
              <>
                {" "}
                <span className="rounded-ggc-pill bg-ggc-subtle text-ggc-caption text-ggc-ink-muted ml-1 px-[7px] py-px font-normal tabular-nums">
                  {tab.count}
                </span>
              </>
            ) : null}
          </Link>
        ))}
      </nav>
    </>
  );
}
