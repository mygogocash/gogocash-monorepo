"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { questWinnerGate } from "@/components/quest/questWinnerGate";
import { getQuestLiveScoring } from "@/lib/api/adminV2SharedApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { usePermissions } from "@/hooks/usePermissions";
import {
  fetchAdminQuests,
  fetchQuestLeaderboard,
  questLeaderboardQueryKey,
  questListQueryKey,
} from "@/lib/query/questQueries";

import { formatDateTimeLine, formatMoney } from "../format";
import PageHeader from "../PageHeader";
import { ButtonLink } from "../ui/Button";
import IdCopy from "../ui/IdCopy";
import MemberCell from "../ui/MemberCell";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import SummaryFrames from "../ui/SummaryFrames";
import {
  brandsEarningPoints,
  daysLeftLabel,
  isLiveScoringOn,
  leaderboardHomeStats,
  nextMonthName,
  otherQuestsRunningOrNext,
  pickCurrentQuest,
  pickNextMonthQuest,
  prizePoolCurrency,
  prizePoolTotal,
  questDisplayName,
  questHomeStatusWord,
  shouldWarnNextMonthMissing,
} from "./questHomeModel";
import PageContainer from "../ui/PageContainer";

/**
 * Page 57, Quest home (#4247): this month's quest at a glance. Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=quest-home.
 *
 * Boards: 1A home; 1B next month missing from the 25th; 1C live scoring off;
 * 1D no quest this month; 1E could not load.
 */
export default function QuestHomePage() {
  const [nowMs] = useState(() => Date.now());
  const { can } = usePermissions();
  const mayEdit = can("quest:manage");

  const listQ = useQuery({
    queryKey: questListQueryKey,
    queryFn: fetchAdminQuests,
  });

  const current = listQ.data ? pickCurrentQuest(listQ.data, nowMs) : null;
  const nextMonth = listQ.data ? pickNextMonthQuest(listQ.data, nowMs) : null;

  const boardQ = useQuery({
    queryKey: questLeaderboardQueryKey(current?._id ?? ""),
    queryFn: () => fetchQuestLeaderboard(current!._id),
    enabled: Boolean(current?._id),
  });

  const liveQ = useQuery({
    queryKey: ["quest", current?._id, "live-scoring"],
    queryFn: () => getQuestLiveScoring(current!._id),
    enabled: Boolean(current?._id),
    retry: false,
  });

  const warnNext = shouldWarnNextMonthMissing(nowMs, Boolean(nextMonth));
  const nextLabel = nextMonthName(nowMs);

  let body;
  if (listQ.isPending) {
    body = (
      <StateBlock
        variant="loading"
        shape="frames"
        count={4}
        label="Loading quest home"
      />
    );
  } else if (listQ.isError) {
    body = (
      <StateBlock
        variant="error"
        what="quest home"
        reason={getApiErrorMessage(listQ.error, "the server did not answer.")}
        onRetry={() => void listQ.refetch()}
      />
    );
  } else if (!current) {
    body = (
      <div className="flex flex-col gap-4">
        {warnNext ? <NextMonthNotice monthName={nextLabel} /> : null}
        <StateBlock
          variant="empty"
          title="No quest this month"
          text="Nothing runs in this month's window. Open the quest list to schedule one, or create next month's quest."
          action={
            <div className="flex flex-wrap gap-2">
              <ButtonLink href="/quest" variant="secondary" size="header">
                Open quest list
              </ButtonLink>
              {mayEdit ? (
                <ButtonLink
                  href="/quest/create"
                  variant="primary"
                  size="header"
                >
                  {`Create ${nextLabel} quest`}
                </ButtonLink>
              ) : null}
            </div>
          }
        />
      </div>
    );
  } else {
    const liveKnown = liveQ.isSuccess;
    const liveWaiting = liveQ.isError;
    const liveOn = isLiveScoringOn(liveQ.data);
    const boardEmpty = liveKnown && !liveOn;
    const stats = boardEmpty
      ? { membersWithPoints: 0, pointsOnBoard: 0, top5: [] }
      : leaderboardHomeStats(boardQ.data);
    const pool = boardEmpty
      ? 0
      : prizePoolTotal(current.rewards ?? boardQ.data?.rewards);
    const currency = prizePoolCurrency(current.rewards ?? boardQ.data?.rewards);
    const brands = boardEmpty ? 0 : brandsEarningPoints(current.tasks);
    const status = questHomeStatusWord(current, nowMs);
    const others = otherQuestsRunningOrNext(
      listQ.data ?? [],
      current._id,
      nowMs,
    );
    const gate = questWinnerGate({
      startDate: current.start_date,
      endDate: current.end_date,
      rewardDistributionDelayDays: current.reward_distribution_delay_days,
      rewardDistributionScheduledAt: current.reward_distribution_scheduled_at,
      rewardStatus: current.reward_status,
      now: new Date(nowMs),
    });

    body = (
      <div className="flex flex-col gap-6">
        {warnNext ? <NextMonthNotice monthName={nextLabel} /> : null}

        {liveWaiting ? (
          <StateBlock variant="waiting">
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              Live scoring status · Waiting on the server
            </p>
          </StateBlock>
        ) : null}

        {boardEmpty ? (
          <p
            role="alert"
            className="text-ggc-body text-ggc-danger border-ggc-danger bg-ggc-danger-soft rounded-ggc-lg m-0 border px-3.5 py-2.5"
          >
            The board is empty because this month was never switched on for live
            scoring. All tiles stay at 0 until engineering turns it on.
          </p>
        ) : null}

        <article className="border-ggc-line rounded-ggc-xl flex flex-col gap-3 border p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-ggc-card-title text-ggc-ink m-0 font-bold">
                  {questDisplayName(current)}
                </h2>
                <StatusPill status={status} />
              </div>
              <p className="text-ggc-body text-ggc-ink-muted m-0 mt-1">
                {formatDateTimeLine(current.start_date)}
                {" – "}
                {formatDateTimeLine(current.end_date)}
                {" · "}
                {daysLeftLabel(current.end_date, nowMs)}
              </p>
              <div className="mt-2">
                <IdCopy
                  id={current._id}
                  copyLabel={`Copy quest ID ${current._id}`}
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {mayEdit ? (
                <ButtonLink
                  href={`/quest/${encodeURIComponent(current._id)}/edit`}
                  variant="secondary"
                  size="header"
                >
                  Edit quest
                </ButtonLink>
              ) : null}
              <ButtonLink
                href={`/quest/${encodeURIComponent(current._id)}/edit?panel=winners`}
                variant="secondary"
                size="header"
              >
                Open winners
              </ButtonLink>
              <ButtonLink href="/quest" variant="text" size="header">
                Quest list
              </ButtonLink>
            </div>
          </div>
        </article>

        {boardQ.isPending ? (
          <StateBlock
            variant="loading"
            shape="frames"
            count={4}
            label="Loading quest board"
          />
        ) : boardQ.isError ? (
          <StateBlock
            variant="error"
            what="quest board"
            reason={getApiErrorMessage(
              boardQ.error,
              "the server did not answer.",
            )}
            onRetry={() => void boardQ.refetch()}
          />
        ) : (
          <SummaryFrames
            totals={[
              {
                label: "Members with points",
                value: stats.membersWithPoints.toLocaleString("en-US"),
                unit: "people",
              },
              {
                label: "Points on the board",
                value: stats.pointsOnBoard.toLocaleString("en-US"),
                unit: "points",
              },
              {
                label: "Prize pool",
                value: formatMoney(pool, currency).replace(` ${currency}`, ""),
                unit: currency,
              },
              {
                label: "Brands earning points",
                value: brands.toLocaleString("en-US"),
                unit: brands === 1 ? "brand" : "brands",
                foot:
                  brands > 0 && brands < 5
                    ? "Under the usual minimum of 5"
                    : undefined,
              },
            ]}
          />
        )}

        <section className="flex flex-col gap-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-ggc-section-title text-ggc-ink m-0 font-bold">
              Top 5 now
            </h3>
            {gate.opensAt ? (
              <p className="text-ggc-caption text-ggc-ink-muted m-0">
                Winners lock {formatDateTimeLine(gate.opensAt)}
              </p>
            ) : null}
          </div>
          {stats.top5.length === 0 ? (
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              {boardEmpty
                ? "No standings while live scoring is off."
                : "No one on the board yet."}
            </p>
          ) : (
            <ol className="border-ggc-line rounded-ggc-xl m-0 list-none border p-0">
              {stats.top5.map((row, index) => {
                // D3 (#3667): the username, trimmed. With none, the kit's
                // user ID alone with "Copy user ID"; never the email the
                // leaderboard also sends.
                const name =
                  typeof row.username === "string" ? row.username.trim() : "";
                return (
                  <li
                    key={row.user_id}
                    className={`flex flex-wrap items-center justify-between gap-2 px-4 py-3 ${
                      index > 0 ? "border-ggc-line border-t" : ""
                    }`}
                  >
                    {name ? (
                      <span className="text-ggc-body text-ggc-ink font-medium">
                        {`${row.rank}. ${name}`}
                      </span>
                    ) : (
                      <span className="text-ggc-body text-ggc-ink flex items-center gap-1 font-medium">
                        {`${row.rank}.`}
                        <MemberCell name={null} id={row.user_id} />
                      </span>
                    )}
                    <span className="text-ggc-body text-ggc-ink-muted tabular-nums">
                      {row.point.toLocaleString("en-US")} points
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
        </section>

        {others.length > 0 ? (
          <section className="flex flex-col gap-3">
            <h3 className="text-ggc-section-title text-ggc-ink m-0 font-bold">
              Other quests running now and next
            </h3>
            <ul className="border-ggc-line rounded-ggc-xl m-0 list-none border p-0">
              {others.map((quest, index) => (
                <li
                  key={quest._id}
                  className={`flex flex-wrap items-center justify-between gap-2 px-4 py-3 ${
                    index > 0 ? "border-ggc-line border-t" : ""
                  }`}
                >
                  <div className="min-w-0">
                    <p className="text-ggc-body text-ggc-ink m-0 font-medium">
                      {questDisplayName(quest)}
                    </p>
                    <p className="text-ggc-caption text-ggc-ink-muted m-0">
                      {formatDateTimeLine(quest.start_date)}
                      {" – "}
                      {formatDateTimeLine(quest.end_date)}
                    </p>
                  </div>
                  <StatusPill status={questHomeStatusWord(quest, nowMs)} />
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    );
  }

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Quest home"
        icon="trophy"
        tile="gold"
        subtitle="See this month's quest at a glance: is it running, who is in front, how big the prize pool is, and is next month's quest ready."
        sample
      />
      {body}
    </PageContainer>
  );
}

function NextMonthNotice({ monthName }: { monthName: string }) {
  return (
    <Notice tone="rule">
      Next month&apos;s quest is missing. Create the {monthName} quest before
      the month starts.{" "}
      <ButtonLink
        href="/quest/create"
        variant="textStrong"
        className="inline align-baseline"
      >
        {`Create ${monthName} quest`}
      </ButtonLink>
    </Notice>
  );
}
