"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  fetchAdminQuests,
  fetchQuestManagementCapabilities,
  questListQueryKey,
  questManagementCapabilitiesQueryKey,
} from "@/lib/query/questQueries";
import type { ResponseQuestDate } from "@/types/quest";

import { formatDateTimeLine } from "../format";
import PageHeader from "../PageHeader";
import Button, { ButtonLink } from "../ui/Button";
import DataTable, { type DataTableColumn } from "../ui/DataTable";
import FilterBar from "../ui/FilterBar";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import {
  QUEST_LIST_KIND_OPTIONS,
  QUEST_LIST_STATUS_OPTIONS,
  enabledTaskCount,
  filterQuestListRows,
  paginateQuestList,
  questCardTitle,
  questKindLabel,
  questListName,
  questListStatusWord,
  winnersWords,
  type QuestListKindUi,
  type QuestListStatusUi,
} from "./questListModel";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";
import PageContainer from "../ui/PageContainer";

/**
 * Page 58, Quest list (#4248): find any quest, see if it is running, and open
 * it. Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=quest-list.
 *
 * Boards: 1A list; 1B no quest matches; 1C could not load.
 */
export default function QuestListPage() {
  const [nowMs] = useState(() => Date.now());
  const { can } = usePermissions();
  const mayManage = can("quest:manage");

  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<QuestListStatusUi>("");
  const [kind, setKind] = useState<QuestListKindUi>("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);

  const listQ = useQuery({
    queryKey: questListQueryKey,
    queryFn: fetchAdminQuests,
  });

  const capsQ = useQuery({
    queryKey: questManagementCapabilitiesQueryKey,
    queryFn: fetchQuestManagementCapabilities,
    enabled: mayManage,
  });

  const directCreate = mayManage && capsQ.data?.direct_create_enabled === true;

  const filtered = useMemo(
    () =>
      filterQuestListRows(listQ.data ?? [], {
        search,
        status,
        kind,
        nowMs,
      }),
    [kind, listQ.data, nowMs, search, status],
  );

  const paged = useMemo(
    () => paginateQuestList(filtered, page, pageSize),
    [filtered, page, pageSize],
  );

  const filtersActive = Boolean(search.trim() || status || kind);

  const columns: readonly DataTableColumn<ResponseQuestDate>[] = useMemo(
    () => [
      {
        key: "quest",
        header: "Quest",
        width: "minmax(160px, 1.6fr)",
        pin: "start",
        cell: (quest) => (
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-ggc-ink font-medium">
              {questListName(quest)}
            </span>
            <span className="text-ggc-caption text-ggc-ink-muted">
              {questKindLabel(quest)}
            </span>
          </span>
        ),
      },
      {
        key: "runs",
        header: "Runs",
        width: "minmax(150px, 1.2fr)",
        cell: (quest) => (
          <span className="text-ggc-caption text-ggc-ink-muted tabular-nums">
            {formatDateTimeLine(quest.start_date)}
            {" – "}
            {formatDateTimeLine(quest.end_date)}
          </span>
        ),
      },
      {
        key: "status",
        header: "Status",
        width: "120px",
        cell: (quest) => (
          <StatusPill status={questListStatusWord(quest, nowMs)} />
        ),
      },
      {
        key: "tasks",
        header: "Tasks",
        width: "88px",
        cell: (quest) => {
          const count = enabledTaskCount(quest);
          return (
            <span className="tabular-nums">
              {count === 1 ? "1 task" : `${count} tasks`}
            </span>
          );
        },
      },
      {
        key: "winners",
        header: "Winners",
        width: "minmax(140px, 1fr)",
        cell: (quest) => {
          const words = winnersWords(quest, nowMs);
          if (words.kind === "status") {
            return <StatusPill status={words.status} sub={words.sub} />;
          }
          return (
            <StatusPill label={words.label} tone={words.tone} sub={words.sub} />
          );
        },
      },
      {
        key: "actions",
        header: "Actions",
        hideHeader: true,
        width: "140px",
        align: "end",
        pin: "end",
        cell: (quest) => (
          <span className="inline-flex gap-1">
            <ButtonLink
              href={`/quest/${encodeURIComponent(quest._id)}/edit?panel=winners`}
              variant="text"
              size="sm"
              aria-label={`Winners of ${questListName(quest)}`}
            >
              Winners
            </ButtonLink>
            <ButtonLink
              href={`/quest/${encodeURIComponent(quest._id)}/edit`}
              variant="text"
              size="sm"
              aria-label={`Edit ${questListName(quest)}`}
            >
              Edit
            </ButtonLink>
          </span>
        ),
      },
    ],
    [nowMs],
  );

  let body;
  if (listQ.isPending) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={5}
        label="Loading quest list"
      />
    );
  } else if (listQ.isError) {
    body = (
      <StateBlock
        variant="error"
        what="quest list"
        reason={getApiErrorMessage(listQ.error, "the server did not answer.")}
        onRetry={() => void listQ.refetch()}
      />
    );
  } else {
    body = (
      <div className="flex flex-col gap-4">
        <FilterBar
          searchLabel="Search quests"
          searchPlaceholder="Search by name or ID"
          searchValue={search}
          onSearchChange={(value) => {
            setSearch(value);
            setPage(1);
          }}
          filters={[
            {
              label: "Status",
              value: status,
              options: QUEST_LIST_STATUS_OPTIONS.map((option) => ({
                value: option.value,
                label: option.label,
              })),
              onChange: (value) => {
                setStatus(value as QuestListStatusUi);
                setPage(1);
              },
            },
            {
              label: "Kind",
              value: kind,
              options: QUEST_LIST_KIND_OPTIONS.map((option) => ({
                value: option.value,
                label: option.label,
              })),
              onChange: (value) => {
                setKind(value as QuestListKindUi);
                setPage(1);
              },
            },
          ]}
        />

        {paged.total === 0 ? (
          <StateBlock
            variant="empty"
            title="No quest matches"
            text="Nothing matches these filters. Clear them to see every quest."
            onClearFilters={
              filtersActive
                ? () => {
                    setSearch("");
                    setStatus("");
                    setKind("");
                    setPage(1);
                  }
                : undefined
            }
            action={
              !filtersActive && directCreate ? (
                <ButtonLink href="/quest/create" variant="primary" size="md">
                  Create quest
                </ButtonLink>
              ) : undefined
            }
          />
        ) : (
          <DataTable
            title="Quests"
            columns={columns}
            rows={paged.rows}
            rowKey={(row) => row._id}
            stacked={{
              title: questCardTitle,
              // Only the page's h1 is above this list.
              headingLevel: 2,
              status: "status",
              facts: ["runs", "tasks", "winners"],
              action: "actions",
            }}
            pager={{
              page: paged.page,
              pageSize: pageSize,
              total: paged.total,
              onPageChange: setPage,
              onPageSizeChange: (size: number) => {
                setPageSize(size);
                setPage(1);
              },
            }}
          />
        )}
      </div>
    );
  }

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Quest list"
        icon="grid"
        tile="gold"
        subtitle="Find any quest, see if it is running, and open it."
        sample
        actions={
          mayManage ? (
            directCreate ? (
              <ButtonLink href="/quest/create" variant="primary" size="header">
                Create quest
              </ButtonLink>
            ) : (
              <Button
                variant="primary"
                size="header"
                disabled
                title="Direct creation is unavailable. Open a quest and create a future revision."
              >
                Create quest
              </Button>
            )
          ) : null
        }
      />
      {body}
    </PageContainer>
  );
}
