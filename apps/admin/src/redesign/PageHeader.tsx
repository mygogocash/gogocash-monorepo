import Link from "next/link";
import type { ReactNode } from "react";

import { FrameIcon, type FrameIconName } from "./frame/frameIcons";

export type PageHeaderTab = {
  label: string;
  href: string;
  current?: boolean;
};

type Props = {
  title: string;
  icon: FrameIconName;
  /** A small grey pill after the title, e.g. "Sample data". */
  badge?: string;
  /** Buttons on the right of the title row. */
  actions?: ReactNode;
  /** The page's view tabs; omit for a page without views. */
  tabs?: readonly PageHeaderTab[];
  tabsLabel?: string;
};

/**
 * The redesign's page header (incident.io anatomy, owner 14 Oct 2026): an icon
 * tile, the one H1, then the page's tab row. A redesigned page renders this as
 * its first block inside the frame.
 */
export default function PageHeader({
  title,
  icon,
  badge,
  actions,
  tabs,
  tabsLabel,
}: Props) {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="rounded-ggc-xl bg-ggc-accent-soft text-ggc-accent flex h-11 w-11 shrink-0 items-center justify-center">
          <FrameIcon name={icon} size={22} />
        </div>
        <h1 className="text-ggc-page-title text-ggc-ink m-0 font-bold">
          {title}
        </h1>
        {badge ? (
          <span className="rounded-ggc-pill border-ggc-line bg-ggc-subtle text-ggc-caption text-ggc-ink-muted border px-2.5 py-0.5">
            {badge}
          </span>
        ) : null}
        {actions ? (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {actions}
          </div>
        ) : null}
      </div>
      {tabs && tabs.length > 0 ? (
        <nav
          aria-label={tabsLabel ?? `${title} views`}
          className="border-ggc-line flex flex-wrap gap-6 border-b"
        >
          {tabs.map((tab) => (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={tab.current ? "page" : undefined}
              className={`text-ggc-body -mb-px pb-2.5 ${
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
