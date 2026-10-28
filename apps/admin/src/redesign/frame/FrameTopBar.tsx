"use client";

import { useRouter } from "next/navigation";
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type Ref,
} from "react";

import { publishAdminHeaderBottom } from "@/lib/adminResponsive";
import { opsSearchHref } from "@/lib/globalDashboardSearch";

import FrameProfileMenu from "./FrameProfileMenu";
import { FrameIcon } from "./frameIcons";

/**
 * The search box opens Find linked records (page 23, `/ops-search?q=`) with
 * what was typed (#4354); it no longer searches in place. Its look follows the
 * board to the pixel: 36px with a hairline border, the 16px icon 12px inside
 * the border, the text 2px after the icon's 8px gap, the browser's own
 * placeholder grey, and "⌘K" as one word 8px inside the border. Placeholder
 * "Search members, orders" (owner's pick on the AdminShell card).
 */
const SEARCH_CLASSES = {
  // design-ok: #757575 is the placeholder grey the board renders (it sets none).
  input:
    "h-9 w-full min-w-0 rounded-ggc-md border border-ggc-line bg-ggc-field pr-12 pl-[38px] text-ggc-body text-ggc-ink placeholder:text-[#757575] focus:border-ggc-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-accent",
  shortcut:
    "pointer-events-none absolute top-1/2 right-[9px] inline-flex -translate-y-1/2 items-center rounded-ggc-sm border border-ggc-line bg-ggc-subtle px-1.5 py-0.5 text-ggc-caption text-ggc-ink-muted",
  icon: "pointer-events-none absolute top-1/2 left-[13px] flex -translate-y-1/2 text-ggc-ink-faint",
};

const SEARCH_PLACEHOLDER = "Search members, orders";

type Props = {
  breadcrumb: ReactNode;
  onOpenMenu: () => void;
  /** The phone menu button, so closing the drawer returns focus to it. */
  menuButtonRef?: Ref<HTMLButtonElement>;
  /** False when the admin's role cannot open Find linked records. */
  showSearch: boolean;
};

/**
 * Breadcrumb, global search and the account button, as the page boards draw
 * the bar (owner's pick A, 25 Oct 2026: no market label, no alerts bell).
 */
export default function FrameTopBar({
  breadcrumb,
  onOpenMenu,
  menuButtonRef,
  showSearch,
}: Props) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const barRef = useRef<HTMLElement>(null);
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;
    router.push(opsSearchHref(trimmed));
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "k") {
        // Without a search box (no conversion:view) the browser keeps Cmd+K.
        if (!inputRef.current) return;
        event.preventDefault();
        inputRef.current.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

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
      className="border-ggc-line bg-ggc-surface sticky top-0 z-40 flex flex-wrap items-center gap-3 border-b px-4 py-3 sm:px-6"
    >
      <button
        ref={menuButtonRef}
        type="button"
        onClick={onOpenMenu}
        aria-label="Open menu"
        className="rounded-ggc-md border-ggc-line text-ggc-ink-muted flex h-9 w-9 items-center justify-center border lg:hidden"
      >
        <FrameIcon name="menu" size={18} />
      </button>
      <div className="min-w-0 flex-[1_1_220px]">{breadcrumb}</div>
      {showSearch ? (
        <div className="w-full min-w-45 sm:w-auto sm:flex-[0_1_300px]">
          <form
            role="search"
            aria-label="Find linked records"
            onSubmit={onSubmit}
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
                aria-label="Search linked records"
                placeholder={SEARCH_PLACEHOLDER}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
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
      <FrameProfileMenu />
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
            className="flex min-w-0 items-center gap-1.5"
          >
            {index > 0 ? (
              <FrameIcon
                name="chevronRight"
                size={14}
                strokeWidth={2}
                className="shrink-0"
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
