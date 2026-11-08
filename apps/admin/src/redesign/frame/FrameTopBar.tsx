"use client";

import { usePathname, useRouter } from "next/navigation";
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";

import { publishAdminHeaderBottom } from "@/lib/adminResponsive";
import { opsSearchHref } from "@/lib/globalDashboardSearch";

import FrameProfileMenu from "./FrameProfileMenu";
import { IconButton } from "../ui/Button";
import { FrameIcon } from "./frameIcons";
import { isPhoneWindow } from "./phoneWindow";

/**
 * The search box opens Find linked records (page 23, `/ops-search?q=`) with
 * what was typed (#4354); it no longer searches in place. Its look follows the
 * board to the pixel: 36px with a hairline border, the 16px icon 12px inside
 * the border, the text 2px after the icon's 8px gap, and "⌘K" as one word 8px
 * inside the border. The placeholder, in `ink-faint`: the board drew the
 * browser's #757575, which is 3.85:1 on the dark field, and ink-faint reads
 * 5.44:1 and 6.03:1 (#5705). It says what the box finds, since "Search members,
 * orders" promised a name search it does not do: the server matches a whole
 * ID, email, phone number or order number (#5707, UX review P1-4). The
 * name-and-email search is the Cmd+K palette's card (#5796). Below 640px the
 * ⌘K hint is hidden and the box gives back its room: the phone row's box is
 * narrow, and a phone has no ⌘ key.
 */
const SEARCH_CLASSES = {
  // design-ok: pl-[38px] is the board's text start, past the 16px icon at 13px and its gap.
  input:
    "h-9 w-full min-w-0 rounded-ggc-md border border-ggc-line bg-ggc-field pr-12 pl-[38px] max-sm:pr-3 text-ggc-body text-ggc-ink placeholder:text-ggc-ink-faint focus:border-ggc-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-accent",
  shortcut:
    "pointer-events-none absolute top-1/2 right-[9px] inline-flex max-sm:hidden -translate-y-1/2 items-center rounded-ggc-sm border border-ggc-line bg-ggc-subtle px-1.5 py-0.5 text-ggc-caption text-ggc-ink-muted",
  icon: "pointer-events-none absolute top-1/2 left-[13px] flex -translate-y-1/2 text-ggc-ink-faint",
};

/**
 * The box's name, with "order number" in full: a screen reader reads "no." as
 * the word "no" (#5707 review round 1 L5).
 */
const SEARCH_NAME = "Find by ID, email, phone or order number";

/** The placeholder from 640px, where the box is 180 to 300px wide. */
const SEARCH_PLACEHOLDER = "Find by ID, email, phone or order no.";

/**
 * The placeholder in the phone row, where the long one was cut at "…or ord…"
 * on a 360px window (#5707 review round 1 L5).
 */
const SEARCH_PLACEHOLDER_PHONE = "ID, email, phone or order no.";

/**
 * Without matchMedia, Cmd+K treats the bar as a phone's and opens the row: on
 * a wide window that changes nothing drawn, and on a phone it is the only way
 * to show the box.
 */
const ROW_WITHOUT_MATCH_MEDIA = true;

type Props = {
  breadcrumb: ReactNode;
  /** False when the admin's role cannot open Find linked records. */
  showSearch: boolean;
  /**
   * True when the phone dock has no More, so the account menu carries the
   * day and night switch below 768px (#5705 S5b review L1).
   */
  phoneThemeSwitch?: boolean;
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
 * icon opens the search across the whole row, with a Close button; Escape,
 * Close and sending a search put the row back with focus on the icon, and a
 * new page closes it. From 640px the bar is as drawn.
 */
export default function FrameTopBar({
  breadcrumb,
  showSearch,
  phoneThemeSwitch = false,
}: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const barRef = useRef<HTMLElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  // Phones only: the search drawn across the row in place of the crumb, kept
  // as the page it was opened on. The frame keeps this bar mounted across
  // pages, so a new page closes the row for good, as the dock's sheet does,
  // and that page's crumb and the avatar show (#5707 review round 1 L3).
  const [openOn, setOpenOn] = useState<string | null>(null);
  if (openOn !== null && openOn !== pathname) setOpenOn(null);
  const searchOpen = openOn !== null;
  // Where focus goes once the row has changed: set by the open and close paths.
  const pendingFocus = useRef<"input" | "icon" | null>(null);
  const closeSearch = () => {
    pendingFocus.current = "icon";
    setOpenOn(null);
  };
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;
    router.push(opsSearchHref(trimmed));
    // The closed row hides the box (display:none), so focus left on it would
    // fall to the page body: it goes to the search icon instead (#5707 review
    // round 1 L1). From 640px the row is never open and the box keeps focus.
    if (searchOpen) closeSearch();
  };
  const onSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape" && searchOpen) closeSearch();
  };

  useEffect(() => {
    const target = pendingFocus.current;
    if (!target) return;
    pendingFocus.current = null;
    (target === "input" ? inputRef.current : openRef.current)?.focus();
  }, [searchOpen]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "k") {
        // Without a search box (no conversion:view) the browser keeps Cmd+K.
        if (!inputRef.current) return;
        event.preventDefault();
        if (isPhoneWindow(ROW_WITHOUT_MATCH_MEDIA)) {
          // The box is not drawn until the row opens it, on this page: the
          // listener is renewed on each page, so it never opens the row for
          // the page before, which the render above would close at once.
          pendingFocus.current = "input";
          setOpenOn(pathname);
        }
        inputRef.current.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [pathname]);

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
      className="border-ggc-line bg-ggc-surface sticky top-0 z-40 flex items-center gap-3 border-b px-4 py-3 max-sm:flex-nowrap sm:flex-wrap sm:px-6"
    >
      <div
        className={`min-w-0 flex-[1_1_220px] ${searchOpen ? "max-sm:hidden" : ""}`}
      >
        {breadcrumb}
      </div>
      {showSearch ? (
        <IconButton
          ref={openRef}
          label="Open search"
          icon="search"
          aria-expanded={searchOpen}
          onClick={() => {
            pendingFocus.current = "input";
            setOpenOn(pathname);
          }}
          className={`max-sm:h-11 max-sm:w-11 sm:hidden ${searchOpen ? "max-sm:hidden" : ""}`}
        />
      ) : null}
      {showSearch ? (
        <div
          className={`min-w-0 max-sm:flex max-sm:flex-1 max-sm:items-center max-sm:gap-2 sm:w-auto sm:min-w-45 sm:flex-[0_1_300px] ${searchOpen ? "" : "max-sm:hidden"}`}
        >
          <form
            role="search"
            aria-label="Find linked records"
            onSubmit={onSubmit}
            className="min-w-0 flex-1"
          >
            <div className="relative">
              <span className={SEARCH_CLASSES.icon}>
                <FrameIcon name="search" size={16} strokeWidth={2} />
              </span>
              <input
                ref={inputRef}
                type="search"
                name="q"
                enterKeyHint="search"
                autoComplete="off"
                aria-label={SEARCH_NAME}
                placeholder={
                  searchOpen ? SEARCH_PLACEHOLDER_PHONE : SEARCH_PLACEHOLDER
                }
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={onSearchKeyDown}
                className={SEARCH_CLASSES.input}
              />
              <span className={SEARCH_CLASSES.shortcut}>
                <span aria-hidden="true">⌘</span>
                <span>K</span>
              </span>
            </div>
          </form>
          <IconButton
            label="Close search"
            icon="close"
            onClick={closeSearch}
            className="max-sm:h-11 max-sm:w-11 sm:hidden"
          />
        </div>
      ) : null}
      <FrameProfileMenu
        className={searchOpen ? "max-sm:hidden" : undefined}
        phoneThemeSwitch={phoneThemeSwitch}
      />
    </header>
  );
}

type BreadcrumbProps = {
  trail: readonly string[];
};

/** "Money › Payouts › Withdraw": section, group, then the open page. */
export function FrameBreadcrumb({ trail }: BreadcrumbProps) {
  if (trail.length === 0) return null;
  return (
    <nav
      aria-label="Breadcrumb"
      className="text-ggc-body text-ggc-ink-faint flex min-w-0 items-center gap-1.5"
    >
      {trail.map((crumb, index) => {
        const last = index === trail.length - 1;
        return (
          <span
            key={`${index}-${crumb}`}
            // One crumb on a phone: the page's own, under its name (#5707).
            className={`flex min-w-0 items-center gap-1.5 ${last ? "" : "max-sm:hidden"}`}
          >
            {index > 0 ? (
              <FrameIcon
                name="chevronRight"
                size={14}
                strokeWidth={2}
                className="shrink-0 max-sm:hidden"
              />
            ) : null}
            {last ? (
              <span
                aria-current="page"
                className="text-ggc-ink truncate font-medium"
              >
                {crumb}
              </span>
            ) : (
              <span className="truncate">{crumb}</span>
            )}
          </span>
        );
      })}
    </nav>
  );
}
