import NoData from "@/components/common/NoData";
import QuestWinnerPayoutCell from "@/components/quest/QuestWinnerPayoutCell";
import CopyButton from "@/components/ui/CopyButton";
import { ControlButton } from "@/components/ui/control/Control";
import {
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import { formatDate } from "@/lib/dateFormat";
import { QuestConfigWarningNotice } from "./QuestTableUi";
import { formatReward, rewardForRank } from "./questTableDrafts";
import type { QuestTableModel } from "./useQuestTable";

/** The winner list for the selected round, with the winner gate applied. */
export function QuestLeaderboardPanel({ model }: { model: QuestTableModel }) {
  const {
    activeDetailTab,
    isLatestAvailableLeaderboard,
    leaderboardQuery,
    leaderboardRewards,
    leaderboardRows,
    questConfigWarnings,
    role,
    selectedQuest,
    winnerGate,
  } = model;
  return (
    <>
      {activeDetailTab === "leaderboard" && (
        <section
          id="quest-detail-panel-leaderboard"
          role="tabpanel"
          aria-labelledby="quest-detail-tab-leaderboard"
        >
          <QuestConfigWarningNotice
            warnings={questConfigWarnings}
            code="QUEST_LIVE_WITHOUT_PROVISIONAL_SCORING"
          />
          <div className="mb-3 flex flex-col gap-2 xl:flex-row xl:items-center xl:justify-between">
            {/*
              No heading here. The entry block directly above already names
              this section and carries the gate; repeating "Winners" a third
              time between them read as three separate things.
            */}
            <p className="text-sm text-gray-500 dark:text-gray-400">
              {winnerGate.open
                ? "Review campaign ranking, point totals, bonuses, and matched rewards."
                : "Ranking so far. Contact details stay hidden until this round has finished settling."}
            </p>
            <ControlButton
              role="secondary"
              disabled={!selectedQuest || leaderboardQuery.isFetching}
              onClick={() => leaderboardQuery.refetch()}
            >
              Refresh
            </ControlButton>
          </div>

          {isLatestAvailableLeaderboard && (
            <div className="mb-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
              No points were found for{" "}
              {formatDate(leaderboardQuery.data?.empty_range_start_date)} -{" "}
              {formatDate(leaderboardQuery.data?.empty_range_end_date)}. Showing
              latest available leaderboard from{" "}
              {formatDate(leaderboardQuery.data?.source_start_date)} -{" "}
              {formatDate(leaderboardQuery.data?.source_end_date)} for local QA.
            </div>
          )}

          <div
            className={`${ADMIN_TABLE_SCROLL_CLASS} rounded-xl border border-gray-100 dark:border-gray-800`}
          >
            {leaderboardQuery.isLoading ? (
              <div className="p-6 text-sm text-gray-500">
                Loading winners...
              </div>
            ) : leaderboardRows.length === 0 ? (
              <NoData>No points for this round yet.</NoData>
            ) : (
              <Table className="min-w-[820px]">
                <TableHeader>
                  <TableRow>
                    <TableCell isHeader className="px-4 py-3 text-center">
                      Rank
                    </TableCell>
                    <TableCell isHeader className="px-4 py-3">
                      User
                    </TableCell>
                    <TableCell isHeader className="px-4 py-3 text-right">
                      Points
                    </TableCell>
                    <TableCell isHeader className="px-4 py-3 text-right">
                      Reward
                    </TableCell>
                    <TableCell isHeader className="px-4 py-3 text-right">
                      Payout
                    </TableCell>
                    <TableCell isHeader className="px-4 py-3 text-right">
                      Bonuses
                    </TableCell>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {leaderboardRows.map((row) => {
                    const configuredReward = rewardForRank(
                      leaderboardRewards,
                      row.rank,
                    );
                    return (
                      <TableRow key={`${row.rank}-${row.user_id}`}>
                        <TableCell className="px-4 py-3 text-center text-sm font-semibold text-gray-800 dark:text-white/90">
                          {row.rank}
                        </TableCell>
                        <TableCell className="px-4 py-3">
                          {/*
                            Copy sits beside the value rather than in a
                            column of its own. These three are what gets
                            retyped into the announcement, and a Thai
                            display name retyped by hand is where the
                            wrong-winner typo comes from.
                          */}
                          <div className="flex items-center">
                            <span className="max-w-[280px] truncate text-sm font-medium text-gray-900 dark:text-white">
                              {row.username || "Unknown user"}
                            </span>
                            <CopyButton
                              value={row.username}
                              title="Copy username"
                            />
                          </div>
                          {/*
                            The gate withholds the contact detail, not the
                            row. A settling round still shows who is ahead;
                            it just refuses to hand over the means to write
                            to them, because the order can still change.
                          */}
                          <div className="flex items-center">
                            <span className="max-w-[280px] truncate text-xs text-gray-500 dark:text-gray-400">
                              {winnerGate.open
                                ? row.email || row.user_id
                                : "Email locked until final"}
                            </span>
                            {winnerGate.open ? (
                              <CopyButton
                                value={row.email || row.user_id}
                                title="Copy email"
                              />
                            ) : null}
                          </div>
                        </TableCell>
                        <TableCell className="px-4 py-3 text-right text-sm text-gray-700 dark:text-gray-300">
                          <span className="inline-flex items-center justify-end">
                            {Number(row.point || 0).toLocaleString()}
                            <CopyButton
                              value={String(row.point ?? 0)}
                              title="Copy points"
                            />
                          </span>
                        </TableCell>
                        <TableCell className="px-4 py-3 text-right text-sm font-semibold text-gray-900 dark:text-white">
                          {formatReward(
                            row.reward ?? configuredReward.reward,
                            row.currency ?? configuredReward.currency,
                          )}
                        </TableCell>
                        <TableCell className="px-4 py-3 text-right">
                          <QuestWinnerPayoutCell
                            questId={selectedQuest?._id ?? ""}
                            row={{
                              ...row,
                              reward: row.reward ?? configuredReward.reward,
                              currency:
                                row.currency ?? configuredReward.currency,
                            }}
                            canPay={
                              winnerGate.open &&
                              role === "super_admin" &&
                              !isLatestAvailableLeaderboard
                            }
                            onPaid={() => {
                              void leaderboardQuery.refetch();
                            }}
                          />
                        </TableCell>
                        <TableCell className="px-4 py-3 text-right text-xs text-gray-500 dark:text-gray-400">
                          <div>
                            Quest:{" "}
                            {Number(
                              row.extra_point_received || 0,
                            ).toLocaleString()}
                          </div>
                          <div>
                            Referral:{" "}
                            {Number(
                              row.extra_point_referral || 0,
                            ).toLocaleString()}
                          </div>
                          <div>
                            Social:{" "}
                            {Number(
                              row.point_social_reward || 0,
                            ).toLocaleString()}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </div>
        </section>
      )}
    </>
  );
}
