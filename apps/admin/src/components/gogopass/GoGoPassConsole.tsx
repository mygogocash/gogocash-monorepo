"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import {
  ADMIN_SUBNAV_SCROLL_CLASS,
  ADMIN_SUBNAV_TAB_CLASS,
} from "@/lib/adminResponsive";
import { getGoGoPassSummary } from "@/lib/api/gogopassConsoleApi";
import { formatDateTime } from "@/lib/dateFormat";

import {
  InboxFailuresPanel,
  LedgerPanel,
  MembersPanel,
  RedemptionsPanel,
  StaleVerificationPanel,
} from "./GoGoPassConsolePanels";
import {
  GGP_DESCRIPTION,
  GGP_HEADING,
  GGP_SECTION,
  GGP_TILE,
  GGP_TILE_FOOT,
  GGP_TILE_LABEL,
  GGP_TILE_VALUE,
} from "./gogopassConsoleStyle";

/**
 * The GoGoPass admin console (brief slice C1): members, the billing ledger,
 * webhook failures, stale verification and waiver redemptions.
 *
 * READ-ONLY BY DESIGN. Paid state comes from the stores through RevenueCat,
 * so the only correct place to change a subscription is the store or
 * RevenueCat. A button here that "fixed" a member would create exactly the
 * paid-but-not-member / member-but-not-paid drift the reconciliation job
 * exists to catch. Every list read is recorded in the admin access log.
 */

const TABS = [
  { key: "members", label: "Members" },
  { key: "ledger", label: "Billing ledger" },
  { key: "inbox", label: "Webhook failures" },
  { key: "stale", label: "Stale verification" },
  { key: "redemptions", label: "Waiver redemptions" },
] as const;

type TabKey = (typeof TABS)[number]["key"];

const tabClass = (selected: boolean) =>
  `text-head-sm inline-flex items-center -mb-px border-b-2 px-4 py-2.5 font-medium transition-colors ${ADMIN_SUBNAV_TAB_CLASS} ${
    selected
      ? "border-brand-500 text-brand-500 dark:border-brand-400 dark:text-brand-400"
      : "border-transparent text-gray-600 hover:border-gray-300 hover:text-gray-800 dark:text-gray-400 dark:hover:border-gray-600 dark:hover:text-gray-300"
  }`;

function SummaryTiles() {
  const summaryQ = useQuery({
    queryKey: ["admin", "gogopass", "summary"],
    queryFn: getGoGoPassSummary,
  });
  const s = summaryQ.data;
  const value = (n: number | undefined) =>
    summaryQ.isError ? "—" : n === undefined ? "…" : n.toLocaleString();
  const failures = s
    ? s.inboxFailures.failed + s.inboxFailures.unmatched + s.inboxFailures.stuck
    : undefined;
  const tiles = [
    {
      label: "Active members",
      value: value(s?.members.active),
      foot: "Includes trials and grace periods",
    },
    {
      label: "Stale verification",
      value: value(s?.staleVerification),
      foot: "Active, not verified in 24 hours",
    },
    {
      label: "Webhook failures",
      value: value(failures),
      foot: s
        ? `${s.inboxFailures.failed} failed, ${s.inboxFailures.unmatched} unmatched, ${s.inboxFailures.stuck} stuck`
        : "Failed, unmatched or stuck",
    },
    {
      label: "Cancelled or expired",
      value: value(s ? s.members.cancelled + s.members.expired : undefined),
      foot: "Recorded memberships that ended",
    },
  ];
  return (
    <section
      aria-label="GoGoPass at a glance"
      className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
    >
      {tiles.map((tile) => (
        <div key={tile.label} className={GGP_TILE}>
          <p className={GGP_TILE_LABEL}>{tile.label}</p>
          <p className={GGP_TILE_VALUE}>{tile.value}</p>
          <p className={GGP_TILE_FOOT}>{tile.foot}</p>
        </div>
      ))}
      {summaryQ.isError && (
        <p className="text-head-sm-desc text-red-600 sm:col-span-2 lg:col-span-4 dark:text-red-500">
          Couldn&apos;t load the counts. The lists below still work; refresh the
          page to try again.
        </p>
      )}
      {s?.generatedAt && (
        <p className="text-head-sm-desc text-gray-600 sm:col-span-2 lg:col-span-4 dark:text-gray-400">
          Counts as of {formatDateTime(s.generatedAt, { seconds: false })}
        </p>
      )}
    </section>
  );
}

export default function GoGoPassConsole() {
  const [tab, setTab] = useState<TabKey>("members");
  return (
    <div className="space-y-6">
      <div className={GGP_SECTION}>
        <h1 className={GGP_HEADING}>GoGoPass billing console</h1>
        <p className={GGP_DESCRIPTION}>
          Read-only. Paid state comes from the App Store, Google Play and web
          billing through RevenueCat, so nothing here changes a member or a
          charge. Every list you open is recorded in the admin access log.
        </p>
      </div>

      <SummaryTiles />

      <section className={GGP_SECTION}>
        <div
          className={ADMIN_SUBNAV_SCROLL_CLASS}
          role="tablist"
          aria-label="GoGoPass console sections"
        >
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              id={`gogopass-tab-${t.key}`}
              aria-selected={tab === t.key}
              aria-controls={`gogopass-panel-${t.key}`}
              className={tabClass(tab === t.key)}
              onClick={() => setTab(t.key)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div
          role="tabpanel"
          id={`gogopass-panel-${tab}`}
          aria-labelledby={`gogopass-tab-${tab}`}
        >
          {tab === "members" && <MembersPanel />}
          {tab === "ledger" && <LedgerPanel />}
          {tab === "inbox" && <InboxFailuresPanel />}
          {tab === "stale" && <StaleVerificationPanel />}
          {tab === "redemptions" && <RedemptionsPanel />}
        </div>
      </section>
    </div>
  );
}
