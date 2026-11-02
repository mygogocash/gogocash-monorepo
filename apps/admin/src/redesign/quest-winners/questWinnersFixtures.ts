import type {
  QuestLeaderboardResponse,
  QuestLeaderboardRow,
  ResponseQuestDate,
} from "@/types/quest";

/** 1 Nov 2026, 12:00 Bangkok. */
export const FIXTURE_NOW_MS = Date.parse("2026-11-01T12:00:00+07:00");

/** September's round: ended 30 Sep, settled 09:00 Bangkok on 7 Oct (7-day delay). */
export const FIXTURE_FINAL_QUEST: ResponseQuestDate = {
  _id: "q_sep_2026",
  name: "GGQ September 2026",
  quest_type: "ggq",
  status: "close",
  reward_status: false,
  reward_distribution_mode: "after_days",
  reward_distribution_delay_days: 7,
  reward_distribution_scheduled_at: null,
  start_date: "2026-09-01T00:00:00+07:00",
  end_date: "2026-09-30T23:59:00+07:00",
  facebook_page: "",
  facebook_post: "",
  line: "",
  banner_en: "",
  banner_th: "",
  sub_banner_en: "",
  sub_banner_th: "",
  reward_model: "task_v2",
  config_revision: 1,
  audience: { kind: "all" },
  reward_caps: { max_awards_per_user: null, max_referrals_per_user: null },
  tasks: [],
  rewards: [
    { rank: 1, reward: 1200, currency: "THB" },
    { rank: 2, reward: 800, currency: "THB" },
    { rank: 3, reward: 500, currency: "THB" },
    { rank: 4, reward: 300, currency: "THB" },
    { rank: 5, reward: 200, currency: "THB" },
  ],
  createdAt: "2026-08-20T00:00:00.000Z",
  updatedAt: "2026-08-20T00:00:00.000Z",
  __v: 0,
};

/** The order of September's round was fixed here: 09:00 Bangkok, 7 Oct. */
export const FIXTURE_FINAL_FIXED_AT = new Date("2026-10-07T09:00:00+07:00");

/** October's round: ended 31 Oct, still settling until 09:00 Bangkok on 7 Nov. */
export const FIXTURE_SETTLING_QUEST: ResponseQuestDate = {
  ...FIXTURE_FINAL_QUEST,
  _id: "q_oct_2026",
  name: "GGQ October 2026",
  status: "close",
  start_date: "2026-10-01T00:00:00+07:00",
  end_date: "2026-10-31T23:59:00+07:00",
};

export const FIXTURE_SETTLING_LOCKS_AT = new Date("2026-11-07T09:00:00+07:00");

/**
 * The server's own pay date for October's round, as production stores it:
 * midnight Bangkok on 8 Nov, 15 hours after the 7-day arithmetic's 09:00 on
 * 7 Nov. The stored date wins, so the emails wait for it.
 */
export const FIXTURE_SCHEDULED_AT = new Date("2026-11-08T00:00:00+07:00");

export const FIXTURE_SCHEDULED_QUEST: ResponseQuestDate = {
  ...FIXTURE_SETTLING_QUEST,
  _id: "q_oct_2026_scheduled",
  name: "GGQ October 2026 (scheduled)",
  reward_distribution_scheduled_at: FIXTURE_SCHEDULED_AT.toISOString(),
};

/** October's round saved with a 3-day delay: it settles 09:00 Bangkok on 3 Nov. */
export const FIXTURE_DELAY3_QUEST: ResponseQuestDate = {
  ...FIXTURE_SETTLING_QUEST,
  _id: "q_oct_2026_delay3",
  name: "GGQ October 2026 (3 days)",
  reward_distribution_delay_days: 3,
};

export const FIXTURE_DELAY3_LOCKS_AT = new Date("2026-11-03T09:00:00+07:00");

/** November's round: still running. */
export const FIXTURE_RUNNING_QUEST: ResponseQuestDate = {
  ...FIXTURE_FINAL_QUEST,
  _id: "q_nov_2026",
  name: "GGQ November 2026",
  status: "open",
  start_date: "2026-11-01T00:00:00+07:00",
  end_date: "2026-11-30T23:59:00+07:00",
};

function row(
  rank: number,
  username: string,
  overrides: Partial<QuestLeaderboardRow> = {},
): QuestLeaderboardRow {
  const prize = (FIXTURE_FINAL_QUEST.rewards ?? []).find(
    (item) => item.rank === rank,
  );
  return {
    rank,
    user_id: `65a0000000000000000000${String(rank).padStart(2, "0")}`,
    username,
    email: `${username.toLowerCase()}@example.com`,
    point: 2400 - rank * 200,
    extra_point_received: 150,
    extra_point_referral: rank === 1 ? 50 : 0,
    point_social_reward: rank <= 2 ? 25 : 0,
    bonus_over_300_received: 0,
    reward: prize?.reward ?? 0,
    currency: prize?.currency ?? "THB",
    payout_status: prize ? "unpaid" : "not_funded",
    payout_conversion_id: null,
    payout_conversion_number: null,
    ...overrides,
  };
}

/** Board 1A: 1,200 / 800 / 500 / 300 / 200 THB; ranks 1 and 5 already paid. */
export const FIXTURE_ROWS: QuestLeaderboardRow[] = [
  row(1, "Ploy", {
    payout_status: "paid",
    payout_conversion_id: "c1",
    payout_conversion_number: 9001,
  }),
  row(2, "Krit"),
  row(3, "Nok"),
  row(4, "Arm"),
  row(5, "Mew", {
    payout_status: "paid",
    payout_conversion_id: "c5",
    payout_conversion_number: 9005,
  }),
  row(6, "Bee"),
];

export function leaderboardFor(
  quest: ResponseQuestDate,
  rows: QuestLeaderboardRow[] = FIXTURE_ROWS,
): QuestLeaderboardResponse {
  return {
    data_source: "quest_range",
    quest: {
      _id: quest._id,
      start_date: quest.start_date,
      end_date: quest.end_date,
      status: quest.status,
      reward_status: quest.reward_status,
      reward_distribution_mode: quest.reward_distribution_mode,
      reward_distribution_delay_days: quest.reward_distribution_delay_days,
      reward_distribution_scheduled_at: quest.reward_distribution_scheduled_at,
    },
    rewards: quest.rewards ?? [],
    data: rows,
  };
}
