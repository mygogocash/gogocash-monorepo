"use client";

import Link from "next/link";
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";

import { publishAdminHeaderBottom } from "@/lib/adminResponsive";

import FrameProfileMenu from "./FrameProfileMenu";
import { IconButton } from "../ui/Button";
import { FrameIcon } from "./frameIcons";
import type { FrameCrumb } from "./frameNav";

/**
 * The search box is the command palette's door (#5796): a click, Enter, the
 * down arrow or the first typed character opens the palette, with what was
 * typed, and the box itself stays empty. In the palette, Enter on a search
 * still opens Find linked records (page 23, `/ops-search`, #4354), below the
 * pages whose names match; nothing searches in place. Only an exact ID goes
 * in the address (`?q=`); an email, a phone number, an order number or a name
 * is handed to the page in memory (#5796 L4, `opsSearchHref`). Its look
 * follows the board to the pixel: 36px with a hairline border, the 16px icon
 * 12px inside the border, the text 2px after the icon's 8px gap, and "⌘K" as
 * one word 8px inside the border. The placeholder, in `ink-faint`: the board drew the
 * browser's #757575, which is 3.85:1 on the dark field, and ink-faint reads
 * 5.44:1 and 6.03:1 (#5705). It says what the box finds, since "Search members,
 * orders" promised a name search it does not do: the server matches a whole
 * ID, email, phone number or order number (#5707, UX review P1-4). The
 * palette it opens also lists members and records by name, email or phone
 * from three characters (#5796, slice 2b); the box's own words stay as drawn.
 * The box is drawn from 640px only: below that the bar's search icon is the
 * palette's door, so the ⌘K hint never shows on a phone, which has no ⌘ key.
 *
 * An input method (Japanese, Vietnamese) builds a word in the box before it
 * commits it, so the door waits: it opens the palette when the word is done
 * (`compositionend`), with the whole word, never part-way. Meanwhile the box
 * keeps what the method put in it, since React would otherwise reset a
 * controlled box and break the word (#5796 review L2).
 */
const SEARCH_CLASSES = {
  // design-ok: pl-[38px] is the board's text start, past the 16px icon at 13px and its gap.
  input:
    "h-9 w-full min-w-0 rounded-ggc-md border border-ggc-line bg-ggc-field pr-12 pl-[38px] text-ggc-body text-ggc-ink placeholder:text-ggc-ink-faint focus:border-ggc-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-accent",
  shortcut:
    "pointer-events-none absolute top-1/2 right-[9px] inline-flex -translate-y-1/2 items-center rounded-ggc-sm border border-ggc-line bg-ggc-subtle px-1.5 py-0.5 text-ggc-caption text-ggc-ink-muted",
  icon: "pointer-events-none absolute top-1/2 left-[13px] flex -translate-y-1/2 text-ggc-ink-faint",
};

/**
 * The box's name, with "order number" in full: a screen reader reads "no." as
 * the word "no" (#5707 review round 1 L5).
 */
const SEARCH_NAME = "Find by ID, email, phone or order number";

/** The placeholder from 640px, where the box is 180 to 300px wide. */
const SEARCH_PLACEHOLDER = "Find by ID, email, phone or order no.";

type Props = {
  breadcrumb: ReactNode;
  /** False when the admin's role cannot open Find linked records. */
  showSearch: boolean;
  /**
   * True when the phone dock has no More, so the account menu carries the
   * day and night switch below 768px (#5705 S5b review L1).
   */
  phoneThemeSwitch?: boolean;
  /** Opens the command palette with what was typed in the box (#5796). */
  onOpenPalette: (query: string) => void;
};

/**
 * Breadcrumb, global search and the account button, as the page boards draw
 * the bar (owner's pick A, 25 Oct 2026: no market label, no alerts bell).
 * There is no menu button: below 768px the dock and from 768px the rail
 * reach every section (#5707).
 *
 * Below 640px the bar is one row 69px tall (#5707, UX review P1-5): the last
 * crumb, a 44px search icon and the 44px avatar, with 12px above and below
 * and the 1px rule. It used to wrap to three rows (about 141px, sticky). The
 * icon opens the command palette, which fills the window there (#5796); its
 * Escape, Close or a press beside it put focus back on the icon, and a new
 * page closes it. From 640px the bar is as drawn.
 */
export default function FrameTopBar({
  breadcrumb,
  showSearch,
  phoneThemeSwitch = false,
  onOpenPalette,
}: Props) {
  const barRef = useRef<HTMLElement>(null);
  // What is in the box: empty for good, but for a word an input method is
  // still building.
  const [draft, setDraft] = useState("");
  const composing = useRef(false);
  // The palette takes what was typed, and the box stays empty.
  const handOver = (typed: string) => {
    setDraft("");
    if (typed !== "") onOpenPalette(typed);
  };
  // Enter on the empty box opens the palette; Cmd+K and Ctrl+K are the
  // frame's own (AdminFrame), with or without this box, at every width.
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onOpenPalette("");
  };

  // Overlays that sit under the header (the coupon editor) read this edge,
  // exactly as they do under the old header.
  useEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const publish = () => publishAdminHeaderBottom(el);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(el);
    window.addEventListener("resize", publish);
    window.addEventListener("scroll", publish, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", publish);
      window.removeEventListener("scroll", publish);
      publishAdminHeaderBottom(null);
    };
  }, []);

  return (
    <header
      ref={barRef}
      // Frame chrome inside <main>: a page's Clear filters never hands focus
      // to this bar's search (`focusFilterRow`, #5812 review r2 L1).
      data-frame-chrome=""
      className="border-ggc-line bg-ggc-surface sticky top-0 z-40 flex items-center gap-3 border-b px-4 py-3 max-sm:flex-nowrap sm:flex-wrap sm:px-6"
    >
      <div className="min-w-0 flex-[1_1_220px]">{breadcrumb}</div>
      {showSearch ? (
        <IconButton
          label="Open search"
          icon="search"
          aria-haspopup="dialog"
          onClick={(event) => {
            // The palette hands focus back to what had it as it opened. A tap
            // does not focus a button in Safari, so the icon takes focus
            // first and Escape or Close return to it, never the page body.
            event.currentTarget.focus();
            onOpenPalette("");
          }}
          className="max-sm:h-11 max-sm:w-11 sm:hidden"
        />
      ) : null}
      {showSearch ? (
        <div className="min-w-0 max-sm:hidden sm:w-auto sm:min-w-45 sm:flex-[0_1_300px]">
          <form
            role="search"
            aria-label="Find linked records"
            onSubmit={onSubmit}
          >
            <div className="relative">
              <span className={SEARCH_CLASSES.icon}>
                <FrameIcon name="search" size={16} />
              </span>
              <input
                type="search"
                // No `name`: a pre-hydration GET must not put a typed email or
                // phone into `?q=` (#5816 / #5887 address rule).
                enterKeyHint="search"
                autoComplete="off"
                aria-label={SEARCH_NAME}
                placeholder={SEARCH_PLACEHOLDER}
                // Empty for good: what is typed goes to the palette.
                value={draft}
                onChange={(event) => {
                  const typed = event.target.value;
                  if (composing.current) {
                    // The method is still building a word: the box keeps it.
                    setDraft(typed);
                    return;
                  }
                  handOver(typed);
                }}
                onCompositionStart={() => {
                  composing.current = true;
                }}
                onCompositionEnd={(event) => {
                  composing.current = false;
                  handOver(event.currentTarget.value);
                }}
                onClick={() => onOpenPalette("")}
                onKeyDown={(event) => {
                  // Keys that steer an input method (its candidate list, the
                  // Enter that confirms a word) are the method's. Safari has
                  // ended the composition by that Enter, so its default,
                  // submitting the form, is cancelled.
                  if (event.nativeEvent.isComposing || event.keyCode === 229) {
                    if (event.key === "Enter") event.preventDefault();
                    return;
                  }
                  if (event.key !== "ArrowDown") return;
                  event.preventDefault();
                  onOpenPalette("");
                }}
                className={SEARCH_CLASSES.input}
              />
              <span className={SEARCH_CLASSES.shortcut}>
                <span aria-hidden="true">⌘</span>
                <span>K</span>
              </span>
            </div>
          </form>
        </div>
      ) : null}
      <FrameProfileMenu phoneThemeSwitch={phoneThemeSwitch} />
    </header>
  );
}

type BreadcrumbProps = {
  /** A crumb that opens no page may be its words alone. */
  trail: readonly (string | FrameCrumb)[];
};

/**
 * A crumb that opens its page: the trail's faint ink, the page's ink and an
 * underline on hover, and the accent focus ring the frame's controls share.
 * 2px above and below make a 24px target with the 20px line (WCAG 2.5.8).
 */
const CRUMB_LINK =
  "rounded-ggc-sm py-0.5 underline-offset-2 hover:text-ggc-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-accent";

/** Each crumb's box and text, by where it sits in the trail. */
const CRUMB_LOOK = {
  // The section you are in: short menu words that never give way.
  first: { box: "shrink-0", text: "" },
  // Between: truncated where room runs out, the full name on hover.
  middle: { box: "min-w-0", text: "max-w-[10rem] truncate" },
  // The page you are on: it may shrink, and its words wrap inside the bar,
  // so a long record name never runs under the search box or off the bar
  // (#5705 review round 1, M2).
  last: { box: "min-w-0", text: "min-w-0 [overflow-wrap:anywhere]" },
} as const;

/**
 * "Money › Money out › Withdraw requests": section, group, then the open page.
 * Where room runs out (768px), only the crumbs between the first and the last
 * truncate, and their full name stays on hover (#5705 P2-13): the section you
 * are in and the page you are on never lose their words; the page you are on
 * wraps instead.
 *
 * Each crumb that names a page opens it (founder, 10 Dec 2026), except the
 * page you are on: it stays words, marked `aria-current`, since a link would
 * only open it again. That is the last crumb unless the trail says otherwise:
 * on a page found under a menu item (`/quest/q1/edit` under Quest list), the
 * trail ends on that item, and it stays a link back (review r2 on #8894, L1).
 */
export function FrameBreadcrumb({ trail }: BreadcrumbProps) {
  if (trail.length === 0) return null;
  return (
    <nav
      aria-label="Breadcrumb"
      className="text-ggc-body text-ggc-ink-faint flex min-w-0 flex-wrap items-center gap-x-1.5"
    >
      {trail.map((entry, index) => {
        const crumb = typeof entry === "string" ? { label: entry } : entry;
        const last = index === trail.length - 1;
        const current = crumb.current ?? last;
        const middle = index > 0 && !last;
        const look = CRUMB_LOOK[last ? "last" : middle ? "middle" : "first"];
        const title = middle ? crumb.label : undefined;
        return (
          <span
            key={`${index}-${crumb.label}`}
            // One crumb on a phone: the page's own, under its name (#5707).
            className={`flex items-center gap-1.5 ${look.box} ${last ? "" : "max-sm:hidden"}`}
          >
            {index > 0 ? (
              <FrameIcon
                name="chevronRight"
                size={14}
                className="shrink-0 max-sm:hidden"
              />
            ) : null}
            {crumb.href && !current ? (
              <Link
                href={crumb.href}
                title={title}
                className={`${CRUMB_LINK} ${look.text}`.trim()}
              >
                {crumb.label}
              </Link>
            ) : (
              <span
                aria-current={current ? "page" : undefined}
                title={title}
                className={`${current ? "text-ggc-ink font-medium" : ""} ${look.text}`.trim()}
              >
                {crumb.label}
              </span>
            )}
          </span>
        );
      })}
    </nav>
  );
}
