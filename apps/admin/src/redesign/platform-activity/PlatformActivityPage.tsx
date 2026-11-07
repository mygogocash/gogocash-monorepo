"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useSession } from "next-auth/react";
import { useEffect, useMemo, useState } from "react";
import type {
  AdminV2ActivityEvent,
  AdminV2ActivityListResponse,
  AdminV2ActivityQuery,
} from "@gogocash/contracts";

import { usePermissions } from "@/hooks/usePermissions";
import { getPlatformActivity } from "@/lib/api/adminV2SharedApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import DetailPanelDock from "../ui/DetailPanelDock";
import FilterBar from "../ui/FilterBar";
import FormField from "../ui/FormField";
import StateBlock from "../ui/StateBlock";
import ActivityPanel from "./ActivityPanel";
import {
  ACTIVITY_ACTION_FILTERS,
  actionArea,
  actionLabel,
  actorKindLabel,
  eventSentence,
  eventTimeLabel,
  groupByDay,
  isReadEvent,
  viaLabel,
  type ActivityTab,
} from "./activityModel";
import {
  downloadPlatformActivityCsv,
  exportPlatformActivityCsv,
} from "./exportActivity";

/**
 * Platform activity redesign (tab 11, #3959). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=platform-activity.
 *
 * Builds against the contract mock (`changes[]`). Parts that still need the
 * remaining #3960 list enrichment grey with "Waiting on the server".
 */

const PAGE_SIZE = 25;

/** Confirmed gate for Views of personal data: `users:view` in permissions.ts
 *  (no dedicated personal-data permission exists; those events are member
 *  personal-data reads). */
export const PERSONAL_DATA_TAB_PERMISSION = "users:view" as const;

function actionFilterOptions() {
  const grouped = new Map<string, { value: string; label: string }[]>();
  for (const row of ACTIVITY_ACTION_FILTERS) {
    const list = grouped.get(row.area) ?? [];
    list.push({ value: row.action, label: row.label });
    grouped.set(row.area, list);
  }
  const options: { value: string; label: string }[] = [
    { value: "", label: "All actions" },
  ];
  for (const [area, rows] of grouped) {
    for (const row of rows) {
      options.push({ value: row.value, label: `${area}: ${row.label}` });
    }
  }
  return options;
}

const ACTION_OPTIONS = actionFilterOptions();

export default function PlatformActivityPage() {
  const { data: session } = useSession();
  const { can, apiRole } = usePermissions();
  const role = apiRole ?? session?.user?.role;

  const canExport = meetsApiRoleFloor(role, "support");
  const canViewSlip = can("withdraw:view");
  const canSeePersonalTab = can(PERSONAL_DATA_TAB_PERMISSION);

  const [tab, setTab] = useState<ActivityTab>("changes");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [action, setAction] = useState("");
  const [actorId, setActorId] = useState("");
  const [entityId, setEntityId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [moreOpen, setMoreOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  // Fall back when permissions drop; don't sync with an effect.
  const activeTab: ActivityTab =
    tab === "personal" && !canSeePersonalTab ? "changes" : tab;

  const queryParams: AdminV2ActivityQuery = useMemo(
    () => ({
      page,
      limit: PAGE_SIZE,
      search: debouncedSearch || undefined,
      action: action || undefined,
      actor_id: actorId.trim() || undefined,
      entity_id: entityId.trim() || undefined,
      from: from || undefined,
      to: to || undefined,
      include_reads: activeTab === "personal" ? true : undefined,
    }),
    [page, debouncedSearch, action, actorId, entityId, from, to, activeTab],
  );

  const listQ = useQuery<AdminV2ActivityListResponse>({
    queryKey: ["admin", "platform-activity", queryParams],
    queryFn: () => getPlatformActivity(queryParams),
    placeholderData: keepPreviousData,
    retry: false,
  });

  const listData = listQ.data;
  const events = useMemo(() => {
    const rows = listData?.data ?? [];
    if (activeTab === "personal") return rows.filter(isReadEvent);
    return rows.filter((row: AdminV2ActivityEvent) => !isReadEvent(row));
  }, [listData, activeTab]);

  const groups = useMemo(() => groupByDay(events), [events]);
  const selected =
    events.find((row) => row._id === selectedId) ??
    listData?.data.find((row) => row._id === selectedId) ??
    null;

  const clearFilters = () => {
    setSearch("");
    setDebouncedSearch("");
    setAction("");
    setActorId("");
    setEntityId("");
    setFrom("");
    setTo("");
    setPage(1);
  };

  const onExport = async () => {
    setExportError(null);
    setExporting(true);
    try {
      const csv = await exportPlatformActivityCsv(queryParams);
      downloadPlatformActivityCsv(csv);
    } catch (error) {
      setExportError(
        getApiErrorMessage(error, "Could not export Platform activity"),
      );
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5">
      <PageHeader
        timeZoneNote="bangkok"
        title="Platform activity"
        icon="pulse"
        tile="accent"
        subtitle="Who changed what across money, members, brands and admin access. Day by day."
        sample
        actions={
          canExport ? (
            <Button
              variant="secondary"
              size="header"
              disabled={exporting}
              onClick={() => void onExport()}
            >
              {exporting ? "Exporting…" : "Export"}
            </Button>
          ) : null
        }
      />

      <nav
        aria-label="Platform activity views"
        className="border-ggc-line -mt-2 flex flex-wrap gap-6 border-b"
      >
        <button
          type="button"
          className={`font-ggc text-ggc-body -mb-px pb-2.5 ${
            activeTab === "changes"
              ? "border-ggc-ink text-ggc-ink border-b-2 font-bold"
              : "text-ggc-ink-muted hover:text-ggc-ink"
          }`}
          aria-current={activeTab === "changes" ? "page" : undefined}
          onClick={() => {
            setTab("changes");
            setSelectedId(null);
            setPage(1);
          }}
        >
          Changes
        </button>
        {canSeePersonalTab ? (
          <button
            type="button"
            className={`font-ggc text-ggc-body -mb-px pb-2.5 ${
              activeTab === "personal"
                ? "border-ggc-ink text-ggc-ink border-b-2 font-bold"
                : "text-ggc-ink-muted hover:text-ggc-ink"
            }`}
            aria-current={activeTab === "personal" ? "page" : undefined}
            onClick={() => {
              setTab("personal");
              setSelectedId(null);
              setPage(1);
            }}
          >
            Views of personal data
          </button>
        ) : null}
      </nav>

      {exportError ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {exportError}
        </p>
      ) : null}

      <FilterBar
        searchLabel="Search activity"
        searchPlaceholder="Summary, actor or action"
        searchValue={search}
        onSearchChange={setSearch}
        height={36}
        filters={[
          {
            label: "Action",
            value: action,
            options: ACTION_OPTIONS,
            onChange: (value) => {
              setAction(value);
              setPage(1);
            },
          },
        ]}
        onMoreFilters={() => setMoreOpen((open) => !open)}
      />

      {moreOpen ? (
        <div
          className="border-ggc-line bg-ggc-subtle rounded-ggc-md grid gap-3 border p-3 sm:grid-cols-2 lg:grid-cols-4"
          role="group"
          aria-label="More filters"
        >
          <FormField
            label="From"
            id="activity-from"
            type="date"
            aria-label="From date"
            value={from}
            onChange={(e) => {
              setFrom(e.target.value);
              setPage(1);
            }}
          />
          <FormField
            label="To"
            id="activity-to"
            type="date"
            aria-label="To date"
            value={to}
            onChange={(e) => {
              setTo(e.target.value);
              setPage(1);
            }}
          />
          <FormField
            label="Person"
            id="activity-actor"
            aria-label="Person who did it"
            value={actorId}
            onChange={(e) => {
              setActorId(e.target.value);
              setPage(1);
            }}
            placeholder="Actor id"
          />
          <FormField
            label="Record ID"
            id="activity-entity"
            aria-label="Record ID"
            value={entityId}
            onChange={(e) => {
              setEntityId(e.target.value);
              setPage(1);
            }}
            placeholder="Entity id"
          />
        </div>
      ) : null}

      {/* Remaining #3960 slices (banners, quests, …) still enrich the feed. */}
      <StateBlock variant="waiting">
        <p className="text-ggc-caption text-ggc-ink-muted m-0">
          Extra change types from banners, quests, tiers and plans
        </p>
      </StateBlock>

      <section
        aria-labelledby="activity-list-heading"
        aria-busy={listQ.isLoading}
      >
        <h2 id="activity-list-heading" className="sr-only">
          {activeTab === "personal" ? "Views of personal data" : "Changes"}
        </h2>

        {listQ.isLoading && !listQ.data ? (
          <StateBlock
            variant="loading"
            shape="rows"
            label="Loading platform activity"
          />
        ) : null}

        {listQ.isError ? (
          <StateBlock
            variant="error"
            what="platform activity"
            reason={getApiErrorMessage(
              listQ.error,
              "Could not load platform activity",
            )}
            onRetry={() => void listQ.refetch()}
          />
        ) : null}

        {!listQ.isLoading && !listQ.isError && events.length === 0 ? (
          <StateBlock
            variant="empty"
            title="No changes for these filters"
            text="Try another date, person or action, or clear the filters."
            onClearFilters={clearFilters}
          />
        ) : null}

        {groups.map((group) => (
          <div key={group.dayKey} className="mt-4 flex flex-col gap-2">
            <h3 className="text-ggc-card-title text-ggc-ink m-0 font-bold">
              {group.heading}
            </h3>
            <ul className="border-ggc-line rounded-ggc-xl m-0 flex list-none flex-col overflow-hidden border p-0">
              {group.events.map((event) => (
                <li
                  key={event._id}
                  className="border-ggc-line border-t first:border-t-0"
                >
                  <ActivityRow
                    event={event}
                    selected={event._id === selectedId}
                    onOpen={() => setSelectedId(event._id)}
                  />
                </li>
              ))}
            </ul>
          </div>
        ))}

        {listData && listData.total > PAGE_SIZE ? (
          <div className="mt-4 flex items-center justify-between gap-3">
            <Button
              variant="secondary"
              size="sm"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              Previous
            </Button>
            <span className="text-ggc-caption text-ggc-ink-muted tabular-nums">
              {`Page ${listData.page} · ${listData.total} total`}
            </span>
            <Button
              variant="secondary"
              size="sm"
              disabled={page * PAGE_SIZE >= listData.total}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </Button>
          </div>
        ) : null}
      </section>

      <DetailPanelDock>
        <ActivityPanel
          event={selected}
          onClose={() => setSelectedId(null)}
          canViewSlip={canViewSlip}
        />
      </DetailPanelDock>
    </div>
  );
}

function ActivityRow({
  event,
  selected,
  onOpen,
}: {
  event: AdminV2ActivityEvent;
  selected: boolean;
  onOpen: () => void;
}) {
  const area = actionArea(event.action);
  const via = viaLabel(event);
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-pressed={selected}
      aria-label={`Open ${actionLabel(event.action, event.summary)}${
        via ? `, ${via}` : ""
      }`}
      className={`font-ggc flex w-full items-start gap-3 px-4 py-3.5 text-left transition-colors ${
        selected ? "bg-ggc-accent-soft" : "hover:bg-ggc-subtle bg-ggc-surface"
      } focus-visible:outline-ggc-focus focus-visible:outline-2 focus-visible:outline-offset-[-2px]`}
    >
      <span
        aria-hidden
        className="bg-ggc-subtle text-ggc-ink-muted rounded-ggc-md text-ggc-caption mt-0.5 flex size-9 shrink-0 items-center justify-center font-bold"
        title={area}
      >
        {area.slice(0, 1)}
      </span>
      <span className="flex min-w-0 flex-auto flex-col gap-1">
        <span className="text-ggc-body text-ggc-ink font-medium">
          {eventSentence(event)}
        </span>
        <span className="text-ggc-caption text-ggc-ink-muted flex flex-wrap gap-x-2 gap-y-0.5">
          <span>{eventTimeLabel(event)}</span>
          <span aria-hidden>·</span>
          <span>{actorKindLabel(event.actor_type)}</span>
          {event.actor_label ? (
            <>
              <span aria-hidden>·</span>
              <span>{event.actor_label}</span>
            </>
          ) : null}
          {via ? (
            <>
              <span aria-hidden>·</span>
              <span>{via}</span>
            </>
          ) : null}
        </span>
      </span>
    </button>
  );
}
