"use client";

import type { AdminV2CustomerInboxCounts } from "@gogocash/contracts";

import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { canFetchForCountrySet } from "@/lib/rbac";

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
 * The counts and the time they were counted, from the read the inbox's menu
 * makes. The time shows only once this visit's read answers, like the tiles
 * (review C1-M1).
 */
function InboxNumbers() {
  const query = useInboxSummary("all");
  // The classic inbox reads no `view`, so only the redesigned inbox opens on
  // the tile's view (review C1-M2).
  const linked = isAdminDesignMixOn("customer-inbox");

  return (
    <>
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
                  href={linked ? viewHref(tile.view) : undefined}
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
      {query.isSuccess && query.isFetchedAfterMount ? (
        <p className="text-ggc-caption text-ggc-ink-faint m-0">
          {`Counted at ${formatDateTimeLine(query.data.summary.asOf)}`}
        </p>
      ) : null}
    </>
  );
}

/**
 * Inbox overview (the founder, 10 Dec 2026: each big section opens on its own
 * dashboard, for a quick management review): the Customer inbox's counts,
 * each tile opening that view of the inbox. An admin with no country assigned
 * reads nothing, as on the Money overview (review C1-L1): the server would
 * answer zeros, which reads as no work waiting.
 */
export default function InboxOverviewPage() {
  const { countrySet } = usePermissions();

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Inbox overview"
        icon="chart"
        subtitle="Where the customer inbox stands now. A tile with an arrow opens that view of the inbox."
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
        timeZoneNote="viewer"
      />
      {canFetchForCountrySet(countrySet) ? (
        <InboxNumbers />
      ) : (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          You have no countries assigned, so there are no numbers to show.
        </p>
      )}
    </PageContainer>
  );
}
