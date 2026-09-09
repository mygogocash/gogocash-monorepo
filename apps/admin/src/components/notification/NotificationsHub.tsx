"use client";

import { usePathname, useSearchParams } from "next/navigation";
import Link from "next/link";

import {
  ADMIN_SUBNAV_SCROLL_CLASS,
  ADMIN_SUBNAV_TAB_CLASS,
  scrollAdminSubnavTabIntoView,
} from "@/lib/adminResponsive";
import { parseMarketFilter } from "@/lib/marketFilter";

import EmailCatalogPanel from "./EmailCatalogPanel";
import MemberEmailList from "./MemberEmailList";
import NotificationCampaignComposer from "./NotificationCampaignComposer";
import OpsRoutingPanel from "./OpsRoutingPanel";

const TABS = [
  { id: "campaigns", label: "Campaigns" },
  { id: "members", label: "Member emails" },
  { id: "catalog", label: "Transactional catalog" },
  { id: "ops", label: "Ops routing" },
] as const;

export type NotificationsTabId = (typeof TABS)[number]["id"];

function tabFromSearch(value: string | null): NotificationsTabId {
  if (value === "members" || value === "catalog" || value === "ops") {
    return value;
  }
  return "campaigns";
}

function tabClass(selected: boolean): string {
  return `inline-flex items-center -mb-px border-b-2 px-4 py-2.5 text-head-sm font-medium transition-colors ${ADMIN_SUBNAV_TAB_CLASS} ${
    selected
      ? "border-brand-500 text-brand-700 dark:border-brand-400 dark:text-brand-400"
      : "border-transparent text-gray-600 hover:border-gray-300 hover:text-gray-800 dark:text-gray-400 dark:hover:border-gray-600 dark:hover:text-gray-300"
  }`;
}

export default function NotificationsHub() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const market = parseMarketFilter(searchParams.get("market")) ?? "TH";
  const tab = tabFromSearch(searchParams.get("tab"));

  const hrefFor = (id: NotificationsTabId) => {
    const params = new URLSearchParams(searchParams.toString());
    if (id === "campaigns") params.delete("tab");
    else params.set("tab", id);
    const query = params.toString();
    return query ? `${pathname}?${query}` : pathname;
  };

  return (
    <div className="space-y-6">
      <nav
        aria-label="Notification sections"
        className={`flex gap-1 border-b border-gray-200 dark:border-gray-800 ${ADMIN_SUBNAV_SCROLL_CLASS}`}
        role="tablist"
      >
        {TABS.map((item) => {
          const selected = tab === item.id;
          return (
            <Link
              key={item.id}
              href={hrefFor(item.id)}
              role="tab"
              aria-selected={selected}
              className={tabClass(selected)}
              ref={(node) => {
                if (selected) scrollAdminSubnavTabIntoView(node);
              }}
            >
              {item.label}
            </Link>
          );
        })}
      </nav>
      {tab === "campaigns" ? (
        <NotificationCampaignComposer />
      ) : tab === "members" ? (
        <MemberEmailList key={market} market={market} />
      ) : tab === "catalog" ? (
        <EmailCatalogPanel />
      ) : (
        <OpsRoutingPanel />
      )}
    </div>
  );
}
