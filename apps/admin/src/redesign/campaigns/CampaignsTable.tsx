"use client";

import type { NotificationCampaign } from "@gogocash/contracts";
import { useMemo, useState } from "react";

import { marketDisplayName } from "@/lib/marketFilter";

import Button from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import FilterBar from "../ui/FilterBar";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import SummaryFrames from "../ui/SummaryFrames";
import {
  CAMPAIGN_LIST_CAP,
  STATUS_FILTER_OPTIONS,
  audienceWords,
  bangkokParts,
  campaignCardTitle,
  campaignFrames,
  campaignPill,
  channelWords,
  filterCampaigns,
  isCampaignFrameKey,
  isStatusFilter,
  membersLine,
  serverWords,
  whenIso,
  whenWords,
  type CampaignFrameKey,
  type StatusFilter,
} from "./campaignsModel";

type Props = {
  market: string;
  campaigns: readonly NotificationCampaign[];
  pending: boolean;
  error: unknown;
  selectedId: string | null;
  onOpen: (id: string) => void;
  onRetry: () => void;
};

/**
 * Board 1A's frames and list, with 1F (loading) and 1G (could not load). The
 * four frames filter the list; Status and search narrow it too. Every count
 * comes from the campaigns the API sent (the newest 200 in the market).
 */
export default function CampaignsTable({
  market,
  campaigns,
  pending,
  error,
  selectedId,
  onOpen,
  onRetry,
}: Props) {
  const [nowMs] = useState(() => Date.now());
  const [frame, setFrame] = useState<CampaignFrameKey | null>(null);
  const [status, setStatus] = useState<StatusFilter>("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const visible = useMemo(
    () => filterCampaigns(campaigns, { frame, status, search, nowMs }),
    [campaigns, frame, status, search, nowMs],
  );
  const where = marketDisplayName(market);

  if (error) {
    return (
      <StateBlock
        variant="error"
        what="campaigns"
        reason={serverWords(error)}
        onRetry={onRetry}
      />
    );
  }
  if (pending) {
    return (
      <div aria-busy="true" className="flex flex-col gap-4">
        <StateBlock
          variant="loading"
          shape="frames"
          count={4}
          label="Loading campaign counts"
        />
        <StateBlock
          variant="loading"
          shape="rows"
          count={5}
          label="Loading campaigns"
        />
      </div>
    );
  }
  if (campaigns.length === 0) {
    return (
      <StateBlock
        variant="empty"
        title={`No campaigns in ${where} yet`}
        text="Campaigns show here once an admin writes one."
      />
    );
  }

  const pages = Math.max(1, Math.ceil(visible.length / pageSize));
  const current = Math.min(page, pages);
  const rows = visible.slice((current - 1) * pageSize, current * pageSize);

  function clearFilters() {
    setFrame(null);
    setStatus("all");
    setSearch("");
    setPage(1);
  }

  return (
    <>
      <SummaryFrames
        totals={[]}
        types={campaignFrames(campaigns, nowMs)}
        pressedKey={frame}
        onToggle={(key) => {
          if (!isCampaignFrameKey(key)) return;
          setFrame((now) => (now === key ? null : key));
          setPage(1);
        }}
      />
      <section
        aria-labelledby="campaigns-heading"
        className="flex min-w-0 flex-col gap-3"
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h2
            id="campaigns-heading"
            className="text-ggc-card-title text-ggc-ink m-0 font-bold"
          >
            Campaigns
          </h2>
          <span className="rounded-ggc-pill border-ggc-line bg-ggc-subtle text-ggc-caption text-ggc-ink-muted border px-2 py-0.5 tabular-nums">
            {`${visible.length} of ${campaigns.length}`}
          </span>
        </div>
        {campaigns.length >= CAMPAIGN_LIST_CAP ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            {`Showing the ${CAMPAIGN_LIST_CAP} newest campaigns in ${where}.`}
          </p>
        ) : null}
        <FilterBar
          searchLabel="Search campaigns"
          searchPlaceholder="Campaign name, title or ID"
          searchValue={search}
          onSearchChange={(value) => {
            setSearch(value);
            setPage(1);
          }}
          filters={[
            {
              label: "Status",
              value: status,
              options: STATUS_FILTER_OPTIONS,
              onChange: (value) => {
                if (!isStatusFilter(value)) return;
                setStatus(value);
                setPage(1);
              },
            },
          ]}
        />
        {visible.length === 0 ? (
          <StateBlock
            variant="empty"
            title="No campaigns match these filters"
            text="Clear the search, the status or the frame to see every campaign."
            onClearFilters={clearFilters}
          />
        ) : (
          <DataTable
            title="Campaigns"
            columns={campaignColumns(market, onOpen)}
            rows={rows}
            rowKey={(row) => row.id}
            selectedKey={selectedId}
            minWidth={960}
            stacked={{
              title: campaignCardTitle,
              status: "status",
              facts: ["channels", "audience", "when"],
              action: "open",
            }}
            pager={{
              page: current,
              pageSize,
              total: visible.length,
              onPageChange: setPage,
              onPageSizeChange: (size) => {
                setPageSize(size);
                setPage(1);
              },
            }}
          />
        )}
      </section>
    </>
  );
}

function campaignColumns(
  market: string,
  onOpen: (id: string) => void,
): DataTableColumn<NotificationCampaign>[] {
  return [
    {
      key: "campaign",
      header: "Campaign",
      width: "minmax(0, 1.6fr)",
      cell: (row) => (
        <TextCell
          strong
          sub={row.copy?.en?.title}
          id={{ value: row.id, copyLabel: `Copy campaign ID ${row.id}` }}
        >
          {row.name}
        </TextCell>
      ),
    },
    {
      key: "channels",
      header: "Sent by",
      width: "130px",
      cell: (row) => <TextCell>{channelWords(row.channels)}</TextCell>,
    },
    {
      key: "audience",
      header: "Who gets it",
      width: "minmax(0, 1.2fr)",
      cell: (row) => (
        <TextCell
          sub={
            row.status === "sent" || row.status === "sending"
              ? `Sent to ${membersLine(row.recipient_count ?? 0)}`
              : undefined
          }
        >
          {audienceWords(row.audience, market)}
        </TextCell>
      ),
    },
    {
      key: "when",
      header: "When",
      width: "120px",
      cell: (row) => {
        const parts = bangkokParts(whenIso(row));
        return parts ? (
          <TextCell sub={parts.time}>{parts.date}</TextCell>
        ) : (
          <TextCell>{whenWords(row)}</TextCell>
        );
      },
    },
    {
      key: "status",
      header: "Status",
      width: "200px",
      cell: (row) => <StatusPill {...campaignPill(row)} />,
    },
    {
      key: "open",
      header: "Open",
      hideHeader: true,
      width: "88px",
      align: "end",
      cell: (row) => (
        <Button
          size="sm"
          variant="secondary"
          aria-label={`Open ${row.name}`}
          onClick={() => onOpen(row.id)}
        >
          Open
        </Button>
      ),
    },
  ];
}
