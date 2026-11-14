import Link from "next/link";
import type { ReactNode } from "react";

import Glide, { useGlideMemory } from "./Glide";
import { PRESS } from "./interactiveMotion";

export type TabItem = {
  key: string;
  label: string;
  /** A tab that opens its own address (a link). Without it, give `onSelect`. */
  href?: string;
  /** A tab that switches the view on this page (a button). */
  onSelect?: () => void;
  current?: boolean;
  /**
   * A count chip after the label, e.g. brands in a country. A string is drawn
   * as given: "—" for a count the server has not given yet, never 0 (#5710).
   */
  count?: number | string;
  /** Keep the Next router from scrolling to the top when a link tab opens. */
  scroll?: boolean;
};

/** What a count counts, read out after the number: "brand" and "brands". */
export type TabCountUnit = { readonly one: string; readonly many: string };

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

/**
 * The one tab look: body text on a 2px underline. The current tab is `ink`
 * and bold on an `ink` underline; the others are `ink-muted` on a clear
 * underline. A control beside the tabs (a menu button) takes `tabLook` and
 * sits in a `TAB_SLOT`, so its underline lands on the row's line like theirs.
 */
export function tabLook(current: boolean): string {
  return `font-ggc text-ggc-body cursor-pointer border-0 border-b-2 border-solid bg-transparent px-0 pb-2.5 ${
    current
      ? "border-ggc-ink text-ggc-ink font-bold"
      : "text-ggc-ink-muted hover:text-ggc-ink border-transparent font-medium"
  } ${PRESS} ${FOCUS}`;
}

/** Pulls a tab 1px down so its underline covers the row's line. */
export const TAB_SLOT = "-mb-px";

/**
 * A tab in the Tabs row: the one tab look, but its underline is the gliding
 * underline (owner's pick, 14 Nov 2026, "Like the app"), so the border
 * itself stays clear.
 */
function tabClass(current: boolean): string {
  return `${TAB_SLOT} relative ${tabLook(current).replace("border-ggc-ink ", "border-transparent ")}`;
}

function Count({
  count,
  unit,
}: {
  count: number | string;
  unit?: TabCountUnit;
}) {
  // A dash is not a number of anything, so it has no unit.
  const known = typeof count === "number";
  return (
    <span className="rounded-ggc-pill bg-ggc-subtle text-ggc-caption text-ggc-ink-muted ml-2 px-1.5 py-px font-medium tabular-nums">
      <span className="sr-only">{unit && known ? ", " : " "}</span>
      {known ? count.toLocaleString("en-US") : count}
      {unit && known ? (
        <span className="sr-only">{` ${count === 1 ? unit.one : unit.many}`}</span>
      ) : null}
    </span>
  );
}

/**
 * The Tabs card: one row of view tabs for every redesign page. Each tab is a
 * link (its own address, so a reload and Back keep the view) or a button
 * (a view on the same address); the current one carries `aria-current="page"`.
 * `trailing` holds a control that belongs to the row, such as "More countries".
 */
export default function Tabs({
  label,
  items,
  countUnit,
  trailing,
  className,
  as = "nav",
}: {
  /** The nav's name, read out with "navigation": "Withdraw views". */
  label: string;
  items: readonly TabItem[];
  countUnit?: TabCountUnit;
  trailing?: ReactNode;
  className?: string;
  /**
   * `group` for a choice inside a tool rather than a set of views (Group
   * links' country): a labelled group whose button tabs are pressed or not,
   * never a navigation landmark or a "current page" (#5812 review L5).
   */
  as?: "nav" | "group";
}) {
  const Row = as === "group" ? "div" : "nav";
  const glide = useGlideMemory();
  return (
    <Row
      data-ggc-glide-group=""
      role={as === "group" ? "group" : undefined}
      aria-label={label}
      className={`border-ggc-line flex flex-wrap items-end gap-x-6 border-b ${className ?? ""}`.trim()}
    >
      {items.map((item) => {
        const current = Boolean(item.current);
        const inside = (
          <>
            {item.label}
            {item.count !== undefined ? (
              <Count count={item.count} unit={countUnit} />
            ) : null}
            {/* The current tab's underline glides to the next tab. */}
            {current ? (
              <Glide
                memory={glide}
                className="bg-ggc-ink inset-x-0 -bottom-0.5 h-0.5"
              />
            ) : null}
          </>
        );
        return item.href !== undefined ? (
          <Link
            key={item.key}
            href={item.href}
            scroll={item.scroll}
            aria-current={current ? "page" : undefined}
            className={tabClass(current)}
          >
            {inside}
          </Link>
        ) : (
          <button
            key={item.key}
            type="button"
            aria-current={as === "nav" && current ? "page" : undefined}
            aria-pressed={as === "group" ? current : undefined}
            onClick={item.onSelect}
            className={tabClass(current)}
          >
            {inside}
          </button>
        );
      })}
      {trailing}
    </Row>
  );
}
