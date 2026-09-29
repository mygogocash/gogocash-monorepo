import Link from "next/link";
import { AdminListCard } from "@/components/common/AdminListCard";
import NoData from "@/components/common/NoData";
import { TablePagination } from "@/components/common/TablePagination";
import Badge from "@/components/ui/badge/Badge";
import SearchBar from "@/components/ui/button/SearchBar";
import SortByDropdown from "@/components/ui/button/SortByDropdown";
import {
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import RowActionsMenu from "@/components/ui/table/RowActionsMenu";
import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import { formatDate } from "@/lib/dateFormat";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  deriveQuestStatus,
  questStatusBadgeColor,
  questStatusLabel,
} from "@/lib/questStatus";
import {
  type QuestListStatusFilter,
  filterQuestList,
  paginateQuestList,
  questListName,
} from "../questListFilter";
import {
  questHasReferralPurchaseTask,
  questWinnerGate,
} from "../questWinnerGate";
import { QUEST_LIST_HEADER_CLASS } from "./questTableDrafts";
import type { QuestTableModel } from "./useQuestTable";

/** The quest list: toolbar, table (or cards on a narrow screen), and paging. */
export function QuestListView({ model }: { model: QuestTableModel }) {
  const {
    canEditCampaign,
    cardList,
    directCreateEnabled,
    listPage,
    listSearch,
    listStatus,
    quests,
    questsQuery,
    setListPage,
    setListSearch,
    setListStatus,
  } = model;
  /*
    Laid out like the Brands table so the two lists in this admin read the
    same way: totals and page position in the header, a filter toolbar, a
    grey column header, and paging underneath.
  */
  const filteredQuests = filterQuestList(quests, listSearch, listStatus);
  const questPage = paginateQuestList(filteredQuests, listPage);

  return (
    <div className="min-w-0 overflow-hidden rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]">
      <div className="border-b border-gray-100 px-4 py-5 sm:px-6 dark:border-gray-800">
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-6 lg:flex-row lg:items-start lg:justify-between lg:gap-10">
            <div className="min-w-0 shrink-0 lg:max-w-md">
              <h3 className="text-base font-medium text-gray-800 dark:text-white/90">
                Quest Management
              </h3>
              <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                Total: {questPage.total.toLocaleString()} quest
                {questPage.total === 1 ? "" : "s"}
                {questPage.totalPages > 1
                  ? ` · Page ${questPage.page} of ${questPage.totalPages}`
                  : ""}
              </p>
              <p className="text-theme-xs mt-1 text-gray-500 dark:text-gray-400">
                One quest runs per month. Open a row to edit its schedule, prize
                table, and brand tasks.
              </p>
            </div>
            <Link
              href="/quest/create"
              aria-disabled={!canEditCampaign || !directCreateEnabled}
              title={
                !directCreateEnabled
                  ? "Direct creation is unavailable. Open a Quest and create a future revision."
                  : undefined
              }
              className={`bg-brand-500 shadow-theme-xs hover:bg-brand-600 inline-flex h-9 shrink-0 items-center justify-center rounded-lg px-4 text-sm font-medium text-white transition ${
                canEditCampaign && directCreateEnabled
                  ? ""
                  : "pointer-events-none opacity-50"
              }`}
            >
              Create quest
            </Link>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <SearchBar
              id="quest-toolbar-search"
              type="search"
              autoComplete="off"
              placeholder="Search quest name or ID…"
              value={listSearch}
              onChange={(event) => {
                // Back to page 1: a narrowed search otherwise leaves an
                // operator on a page that no longer has anything on it.
                setListSearch(event.target.value);
                setListPage(1);
              }}
              className="w-[300px] max-w-full"
            />
            <SortByDropdown
              id="quest-toolbar-status"
              aria-label="Filter by status"
              value={listStatus}
              onChange={(event) => {
                setListStatus(event.target.value as QuestListStatusFilter);
                setListPage(1);
              }}
            >
              <option value="">All statuses</option>
              <option value="open">Active</option>
              <option value="scheduled">Scheduled</option>
              <option value="close">Closed</option>
            </SortByDropdown>
          </div>
        </div>
      </div>

      <div className={ADMIN_TABLE_SCROLL_CLASS}>
        {questsQuery.isLoading ? (
          <div className="p-6 text-sm text-gray-500">Loading quests...</div>
        ) : questsQuery.isError ? (
          <div role="alert" className="p-6 text-sm text-red-600">
            {getApiErrorMessage(
              questsQuery.error,
              "Couldn't load quests. Please retry or contact an administrator.",
            )}
          </div>
        ) : questPage.total === 0 ? (
          <NoData>
            {quests.length === 0
              ? "No quests found."
              : "No quests match this search."}
          </NoData>
        ) : cardList ? (
          <div className="flex flex-col gap-3 p-4">
            {questPage.rows.map((quest) => {
              const status = deriveQuestStatus(
                quest.start_date,
                quest.end_date,
              );
              const name = questListName(quest);
              return (
                <AdminListCard
                  key={quest._id}
                  title={name}
                  status={
                    <span className="text-sm text-gray-800 dark:text-gray-200">
                      {questStatusLabel(status)}
                    </span>
                  }
                  facts={[
                    {
                      label: "Schedule",
                      value: `${formatDate(quest.start_date)} - ${formatDate(quest.end_date)}`,
                    },
                    {
                      label: "Tasks",
                      value: String(quest.tasks?.length ?? 0),
                    },
                  ]}
                  actions={
                    <Link
                      href={`/quest/${quest._id}/edit`}
                      className="text-brand-600 hover:text-brand-700 dark:text-brand-400 text-sm font-medium hover:underline"
                    >
                      Edit
                    </Link>
                  }
                />
              );
            })}
            <div className="px-4 pb-5 sm:px-6">
              <TablePagination
                page={questPage.page}
                totalPages={questPage.totalPages}
                firstShown={questPage.firstShown}
                lastShown={questPage.lastShown}
                total={questPage.total}
                noun="quests"
                onPageChange={setListPage}
              />
            </div>
          </div>
        ) : (
          <>
            <Table className="min-w-[760px]">
              <TableHeader className="bg-gray-50 dark:bg-white/[0.02]">
                <TableRow>
                  <TableCell isHeader className={QUEST_LIST_HEADER_CLASS}>
                    #
                  </TableCell>
                  <TableCell isHeader className={QUEST_LIST_HEADER_CLASS}>
                    Campaign
                  </TableCell>
                  <TableCell isHeader className={QUEST_LIST_HEADER_CLASS}>
                    Schedule
                  </TableCell>
                  <TableCell isHeader className={QUEST_LIST_HEADER_CLASS}>
                    Status
                  </TableCell>
                  <TableCell
                    isHeader
                    className={`${QUEST_LIST_HEADER_CLASS} text-right`}
                  >
                    Tasks
                  </TableCell>
                  <TableCell
                    isHeader
                    className={`${QUEST_LIST_HEADER_CLASS} text-right`}
                  >
                    Actions
                  </TableCell>
                </TableRow>
              </TableHeader>
              <TableBody>
                {questPage.rows.map((quest, index) => {
                  const status = deriveQuestStatus(
                    quest.start_date,
                    quest.end_date,
                  );
                  const name = questListName(quest);
                  const rowWinnerGate = questWinnerGate({
                    startDate: quest.start_date,
                    endDate: quest.end_date,
                    rewardDistributionDelayDays:
                      quest.reward_distribution_delay_days,
                    rewardDistributionScheduledAt:
                      quest.reward_distribution_scheduled_at,
                    rewardStatus: quest.reward_status,
                    hasReferralPurchaseTask:
                      questHasReferralPurchaseTask(quest),
                  });
                  return (
                    <TableRow key={quest._id}>
                      <TableCell className="px-4 py-4 text-sm text-gray-500 tabular-nums sm:px-6 dark:text-gray-400">
                        {questPage.firstShown + index}
                      </TableCell>
                      <TableCell className="px-4 py-4 sm:px-6">
                        {/*
                          The name an operator gave the quest. This column
                          used to print the tail of the Mongo id, which told
                          nobody which campaign they were looking at.
                        */}
                        <span
                          className={`block text-sm font-medium ${
                            quest.name?.trim()
                              ? "text-gray-800 dark:text-white/90"
                              : "text-gray-400 italic dark:text-gray-500"
                          }`}
                        >
                          {name}
                        </span>
                        {quest.revision_number ? (
                          <span className="mt-0.5 block text-[11px] font-medium text-gray-500 dark:text-gray-400">
                            Revision {quest.revision_number} ·{" "}
                            {quest.publication_status ?? "legacy"}
                          </span>
                        ) : null}
                      </TableCell>
                      <TableCell className="px-4 py-4 text-sm text-gray-700 sm:px-6 dark:text-gray-300">
                        {formatDate(quest.start_date)} -{" "}
                        {formatDate(quest.end_date)}
                      </TableCell>
                      <TableCell className="px-4 py-4 sm:px-6">
                        <Badge size="sm" color={questStatusBadgeColor(status)}>
                          {questStatusLabel(status)}
                        </Badge>
                      </TableCell>
                      <TableCell className="px-4 py-4 text-right text-sm text-gray-700 tabular-nums sm:px-6 dark:text-gray-300">
                        {quest.tasks?.length ?? 0}
                      </TableCell>
                      {/*
                        One Actions button per row, matching every other
                        admin table. A line of inline links grows wider each
                        time a destination is added; a menu does not, and the
                        gate wording has room to sit on the item itself.
                      */}
                      <TableCell className="relative px-4 py-4 text-right sm:px-6">
                        <RowActionsMenu
                          actions={[
                            {
                              key: "edit",
                              label: "Edit",
                              href: `/quest/${quest._id}/edit`,
                            },
                            {
                              /*
                                The same gate the editor shows, one row per
                                round, and stated on the item rather than in
                                a tooltip — a hover-only answer is no answer
                                on a touch screen.
                              */
                              key: "winners",
                              label: `${rowWinnerGate.open ? "🏆" : "⏳"} ${rowWinnerGate.title}`,
                              href: `/quest/${quest._id}/edit?panel=winners`,
                            },
                          ]}
                        />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>

            <div className="px-4 pb-5 sm:px-6">
              <TablePagination
                page={questPage.page}
                totalPages={questPage.totalPages}
                firstShown={questPage.firstShown}
                lastShown={questPage.lastShown}
                total={questPage.total}
                noun="quests"
                onPageChange={setListPage}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
