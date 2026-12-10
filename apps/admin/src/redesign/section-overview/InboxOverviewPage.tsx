"use client";

import type { AdminV2CustomerInboxCounts } from "@gogocash/contracts";

import { isAdminApiConfigured } from "@/lib/adminApiMode";

import PageHeader from "../PageHeader";
import { viewHref, type InboxView } from "../customer-inbox/inboxModel";
import { useInboxSummary } from "../customer-inbox/useInboxData";
import { formatDateTimeLine } from "../format";
import PageContainer from "../ui/PageContainer";
import { OverviewGrid, OverviewRead, OverviewTile } from "./OverviewTiles";

/** The Customer inbox's own views, each with the count its menu shows. */
const TILES: readonly {
  label: string;
  view: InboxView;
  count: keyof AdminV2CustomerInboxCounts;
}[] = [
  { label: "Waiting for a reply", view: "waiting", count: "waiting" },
  { label: "All chats", view: "all", count: "all" },
  { label: "In-app chats", view: "in_app", count: "in_app" },
  { label: "LINE chats", view: "line", count: "line_oa" },
  { label: "Messenger chats", view: "messenger", count: "messenger" },
];

/**
 * Inbox overview (the founder, 10 Dec 2026: each big section opens on its own
 * dashboard, for a quick management review): the Customer inbox's counts, from
 * the read its menu makes, each tile opening that view of the inbox.
 */
export default function InboxOverviewPage() {
  const query = useInboxSummary("all");

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Inbox overview"
        icon="chart"
        subtitle="Where the customer inbox stands now. Each tile opens that view of the inbox."
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
        timeZoneNote="viewer"
      />
      <OverviewGrid label="Inbox numbers">
        <OverviewRead
          name="Customer inbox"
          about="the inbox counts"
          labels={TILES.map((tile) => tile.label)}
          query={query}
        >
          {({ summary, in_app_enabled }) =>
            TILES.map((tile) => {
              const value = summary.counts[tile.count];
              return (
                <OverviewTile
                  key={tile.view}
                  label={tile.label}
                  href={viewHref(tile.view)}
                  value={value}
                  unit={value === 1 ? "chat" : "chats"}
                  lines={
                    tile.view === "in_app" && !in_app_enabled
                      ? ["In-app chat is switched off"]
                      : []
                  }
                />
              );
            })
          }
        </OverviewRead>
      </OverviewGrid>
      {query.isSuccess ? (
        <p className="text-ggc-caption text-ggc-ink-faint m-0">
          {`Counted at ${formatDateTimeLine(query.data.summary.asOf)}`}
        </p>
      ) : null}
    </PageContainer>
  );
}
