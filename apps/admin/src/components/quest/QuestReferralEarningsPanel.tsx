"use client";

import { useQuery } from "@tanstack/react-query";

import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  fetchQuestReferralEarnings,
  questReferralEarningsQueryKey,
} from "@/lib/query/questQueries";
import type {
  QuestReferralEarningsResponse,
  QuestReferralHalfState,
} from "@/types/quest";

/**
 * #2586 — the referral rules a quest runs, and who earned what under them.
 *
 * Shown only while the API reports REFERRAL_V2_ENABLED on
 * (`rules.referral_v2_enabled`), the same switch that changes the rules. With
 * it off this renders nothing and the quest screen is exactly as before.
 * Read only: nothing here writes.
 */

const HALF_LABEL: Record<QuestReferralHalfState, string> = {
  paid: "Paid",
  reversed: "Reversed",
  refused_cap: "Over cap",
  refused_no_cap: "No cap set",
  pending: "Waiting",
  none: "—",
};

const HALF_TONE: Record<QuestReferralHalfState, string> = {
  paid: "text-green-700 dark:text-success-600",
  reversed: "text-amber-700 dark:text-amber-600",
  refused_cap: "text-gray-600 dark:text-gray-400",
  refused_no_cap: "text-red-700 dark:text-red-300",
  pending: "text-gray-600 dark:text-gray-400",
  none: "text-gray-400 dark:text-gray-600",
};

function formatStartLine(iso: string | null): string {
  if (!iso) return "not drawn yet";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "not drawn yet";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Bangkok",
    dateStyle: "medium",
    timeStyle: "short",
    hourCycle: "h23",
  }).format(date);
}

function HalfCell({
  state,
  points,
}: {
  state: QuestReferralHalfState;
  points: number;
}) {
  return (
    <span className={HALF_TONE[state]}>
      {HALF_LABEL[state]}
      {state === "paid" ? (
        <span className="ml-1 tabular-nums">({points.toLocaleString()})</span>
      ) : null}
    </span>
  );
}

export type QuestReferralEarningsViewProps = {
  data: QuestReferralEarningsResponse | undefined;
  loading: boolean;
  error: unknown;
};

export function QuestReferralEarningsView({
  data,
  loading,
  error,
}: QuestReferralEarningsViewProps) {
  if (error) {
    return (
      <p
        className="text-head-sm text-red-600 dark:text-red-300"
        data-testid="quest-referral-earnings-error"
      >
        Referral earnings unavailable: {getApiErrorMessage(error)}
      </p>
    );
  }
  if (loading || !data) return null;
  if (!data.rules.referral_v2_enabled || !data.has_referral_task) return null;

  const { rules, totals } = data;
  const split = rules.completion_rule === "first_earning_conversion";

  return (
    <section
      className="rounded-lg border border-gray-200 p-4 dark:border-gray-800"
      data-testid="quest-referral-earnings"
      aria-labelledby="quest-referral-earnings-title"
    >
      <h3
        id="quest-referral-earnings-title"
        className="text-head-sm mb-2 font-semibold text-gray-800 dark:text-white/90"
      >
        Friend referral earnings
      </h3>
      <ul
        className="text-head-sm mb-3 list-disc space-y-1 pl-5 text-gray-600 dark:text-gray-400"
        data-testid="quest-referral-rules"
      >
        <li>
          The inviter earns quest points once per friend. The friend earns
          nothing new.
        </li>
        <li>
          {split
            ? `${rules.joined_points} points when the friend joins and verifies their phone, ${rules.purchased_points} more at their first approved cashback.`
            : `${rules.joined_points} points when the friend joins and verifies their phone.`}
        </li>
        <li>
          The friend must join inside this quest&apos;s dates
          {split ? ", and buy inside their own purchase window" : ""}.
        </li>
        <li>
          {rules.max_referrals_per_user === null
            ? "No cap is set, so this quest pays no referral points."
            : `Up to ${rules.max_referrals_per_user} friends per inviter. A reversed purchase takes that half back; the friend keeps their slot.`}
        </li>
        <li>
          Friends who joined before{" "}
          {formatStartLine(rules.referral_v2_started_at)} (Bangkok) stay on the
          previous rules.
        </li>
      </ul>

      <dl className="text-head-sm mb-3 flex flex-wrap gap-x-6 gap-y-1 text-gray-600 dark:text-gray-400">
        <div>
          <dt className="inline">Inviters </dt>
          <dd className="inline font-semibold text-gray-800 tabular-nums dark:text-white/90">
            {totals.inviters.toLocaleString()}
          </dd>
        </div>
        <div>
          <dt className="inline">Friends counted </dt>
          <dd className="inline font-semibold text-gray-800 tabular-nums dark:text-white/90">
            {totals.friends_counted.toLocaleString()}
          </dd>
        </div>
        <div>
          <dt className="inline">Points held </dt>
          <dd className="inline font-semibold text-gray-800 tabular-nums dark:text-white/90">
            {totals.points_active.toLocaleString()}
          </dd>
        </div>
        {totals.friends_awaiting_phone !== null ? (
          <div>
            <dt className="inline">Waiting on a verified phone </dt>
            <dd className="inline font-semibold text-gray-800 tabular-nums dark:text-white/90">
              {totals.friends_awaiting_phone.toLocaleString()}
            </dd>
          </div>
        ) : null}
      </dl>

      {data.inviters.length === 0 ? (
        <p className="text-head-sm text-gray-600 dark:text-gray-400">
          No friend has earned referral points in this quest yet.
        </p>
      ) : (
        <div className="max-h-96 overflow-auto">
          <table className="text-head-sm w-full text-left">
            <thead className="text-head-sm-desc text-gray-600 uppercase dark:text-gray-400">
              <tr>
                <th scope="col" className="py-2 pr-4">
                  Inviter
                </th>
                <th scope="col" className="py-2 pr-4">
                  Friend
                </th>
                <th scope="col" className="py-2 pr-4">
                  Join half
                </th>
                {split ? (
                  <th scope="col" className="py-2 pr-4">
                    Purchase half
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
              {data.inviters.flatMap((inviter) =>
                inviter.friends.map((friend, index) => (
                  <tr key={`${inviter.inviter_id}:${friend.friend_id}`}>
                    <td className="py-2 pr-4 align-top text-gray-800 dark:text-white/90">
                      {index === 0 ? (
                        <>
                          {inviter.inviter_name ?? inviter.inviter_id}
                          <span className="text-head-sm-desc block text-gray-600 tabular-nums dark:text-gray-400">
                            {inviter.friends_counted} counted ·{" "}
                            {inviter.points_active.toLocaleString()} pts
                          </span>
                        </>
                      ) : null}
                    </td>
                    <td className="py-2 pr-4 text-gray-800 dark:text-gray-300">
                      {friend.friend_name ?? friend.friend_id}
                    </td>
                    <td className="py-2 pr-4">
                      <HalfCell {...friend.joined} />
                    </td>
                    {split ? (
                      <td className="py-2 pr-4">
                        <HalfCell {...friend.purchased} />
                      </td>
                    ) : null}
                  </tr>
                )),
              )}
            </tbody>
          </table>
        </div>
      )}
      {data.truncated ? (
        <p className="text-head-sm-desc mt-2 text-amber-700 dark:text-amber-600">
          Showing the first 5,000 rows only.
        </p>
      ) : null}
    </section>
  );
}

export function QuestReferralEarningsPanel({ questId }: { questId: string }) {
  const query = useQuery({
    queryKey: questReferralEarningsQueryKey(questId),
    queryFn: () => fetchQuestReferralEarnings(questId),
    enabled: Boolean(questId),
  });
  return (
    <QuestReferralEarningsView
      data={query.data}
      loading={query.isLoading}
      error={query.error}
    />
  );
}
