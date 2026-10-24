"use client";

import { useEffect, useRef, type ReactNode } from "react";

import { GlobalSearchForm } from "@/components/header/GlobalSearchForm";
import NotificationDropdown from "@/components/header/NotificationDropdown";
import UserDropdown from "@/components/header/UserDropdown";
import { useGlobalAdminSearch } from "@/hooks/useGlobalAdminSearch";
import { usePermissions } from "@/hooks/usePermissions";
import { publishAdminHeaderBottom } from "@/lib/adminResponsive";
import { formatAdminScopeLabel } from "@/lib/rbac/geoScope";

import { FrameIcon } from "./frameIcons";

/**
 * The search box keeps today's search (members, MyCashBack accounts, brands,
 * withdrawals, partner records); only its look follows the board: 36px, the
 * hairline border and the ⌘K hint.
 */
const SEARCH_CLASSES = {
  input:
    "h-9 w-full min-w-0 rounded-ggc-md border border-ggc-line bg-ggc-surface pr-12 pl-11 text-ggc-body text-ggc-ink placeholder:text-ggc-ink-faint focus:border-ggc-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-accent",
  shortcut:
    "pointer-events-none absolute top-1/2 right-2 inline-flex -translate-y-1/2 items-center gap-0.5 rounded-ggc-sm border border-ggc-line bg-ggc-subtle px-1.5 py-0.5 text-ggc-caption text-ggc-ink-muted",
};

type Props = {
  breadcrumb: ReactNode;
  onOpenMenu: () => void;
};

/** Breadcrumb, the admin's market scope, global search, alerts and account. */
export default function FrameTopBar({ breadcrumb, onOpenMenu }: Props) {
  const {
    searchQuery,
    setSearchQuery,
    previewOpen,
    setPreviewOpen,
    searchLoading,
    previewResults,
    boundaryRef,
    onSubmit,
  } = useGlobalAdminSearch();
  const inputRef = useRef<HTMLInputElement>(null);
  const barRef = useRef<HTMLElement>(null);
  const { scope, countrySet } = usePermissions();
  const scopeLabel = formatAdminScopeLabel({ scope, countrySet });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "k") {
        event.preventDefault();
        inputRef.current?.focus();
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
        type="button"
        onClick={onOpenMenu}
        aria-label="Open menu"
        className="rounded-ggc-md border-ggc-line text-ggc-ink-muted flex h-9 w-9 items-center justify-center border lg:hidden"
      >
        <FrameIcon name="menu" size={18} />
      </button>
      <div className="min-w-0 flex-1 basis-56">{breadcrumb}</div>
      <span
        title={scopeLabel}
        className="rounded-ggc-pill border-ggc-line text-ggc-body text-ggc-ink hidden h-9 max-w-64 items-center gap-2 border px-3 sm:flex"
      >
        <span
          className="rounded-ggc-pill bg-ggc-accent h-2 w-2 shrink-0"
          aria-hidden="true"
        />
        <span className="truncate">{scopeLabel}</span>
      </span>
      <div
        ref={boundaryRef}
        className="w-full min-w-44 sm:w-auto sm:flex-[0_1_300px]"
      >
        <GlobalSearchForm
          variant="desktop"
          inputRef={inputRef}
          searchQuery={searchQuery}
          onSearchQueryChange={setSearchQuery}
          previewOpen={previewOpen}
          onPreviewOpenChange={setPreviewOpen}
          searchLoading={searchLoading}
          previewResults={previewResults}
          onSubmit={onSubmit}
          classNames={SEARCH_CLASSES}
        />
      </div>
      <div className="flex items-center gap-2">
        <NotificationDropdown />
        <UserDropdown compact />
      </div>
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
