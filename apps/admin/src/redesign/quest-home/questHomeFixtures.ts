import type {
  QuestLeaderboardResponse,
  ResponseQuestDate,
} from "@/types/quest";
import type { AdminV2QuestLiveScoring } from "@gogocash/contracts";

/** Fixed clock for board tests: mid-October 2026 Bangkok. */
export const FIXTURE_NOW_MS = Date.parse("2026-10-15T05:00:00+07:00");

/** Late enough in the month to trigger the next-month missing amber line. */
export const FIXTURE_NOW_FROM_25TH_MS = Date.parse("2026-10-26T05:00:00+07:00");

export const FIXTURE_OCTOBER: ResponseQuestDate = {
  _id: "q_oct_2026",
  name: "GGC October 2026",
  status: "open",
  reward_status: false,
  reward_distribution_mode: "after_days",
  reward_distribution_delay_days: 7,
  start_date: "2026-10-01T00:00:00+07:00",
  end_date: "2026-10-31T23:59:00+07:00",
  facebook_page: "",
  facebook_post: "",
  line: "",
  banner_en: "",
  banner_th: "",
  sub_banner_en: "",
  sub_banner_th: "",
  tasks: [
    {
      task_key: "t1",
      task_type: "brand_purchase",
      points: 50,
      sort_order: 0,
      enabled: true,
      offer_id: 1,
    },
    {
      task_key: "t2",
      task_type: "brand_purchase",
      points: 40,
      sort_order: 1,
      enabled: true,
      offer_id: 2,
    },
    {
      task_key: "t3",
      task_type: "friend_referral",
      points: 20,
      sort_order: 2,
      enabled: true,
      completion_rule: "account_created",
    },
  ],
  rewards: [
    { rank: 1, reward: 1200, currency: "THB" },
    { rank: 2, reward: 800, currency: "THB" },
    { rank: 3, reward: 500, currency: "THB" },
    { rank: 4, reward: 300, currency: "THB" },
    { rank: 5, reward: 200, currency: "THB" },
  ],
  createdAt: "2026-09-01T00:00:00.000Z",
  updatedAt: "2026-09-01T00:00:00.000Z",
  __v: 0,
};

export const FIXTURE_NOVEMBER: ResponseQuestDate = {
  ...FIXTURE_OCTOBER,
  _id: "q_nov_2026",
  name: "GGC November 2026",
  status: "scheduled",
  start_date: "2026-11-01T00:00:00+07:00",
  end_date: "2026-11-30T23:59:00+07:00",
  reward_distribution_scheduled_at: "2026-12-07T02:00:00.000Z",
};

export const FIXTURE_LEADERBOARD: QuestLeaderboardResponse = {
  quest: {
    _id: FIXTURE_OCTOBER._id,
    start_date: FIXTURE_OCTOBER.start_date,
    end_date: FIXTURE_OCTOBER.end_date,
    status: "open",
    reward_status: false,
    reward_distribution_delay_days: 7,
  },
  rewards: FIXTURE_OCTOBER.rewards!,
  data: [
    {
      rank: 1,
      user_id: "u1",
      username: "alice",
      email: "alice@example.com",
      point: 900,
      extra_point_received: 0,
      extra_point_referral: 0,
      point_social_reward: 0,
      bonus_over_300_received: 0,
      reward: 1200,
      currency: "THB",
    },
    {
      rank: 2,
      user_id: "u2",
      username: "bob",
      email: "bob@example.com",
      point: 700,
      extra_point_received: 0,
      extra_point_referral: 0,
      point_social_reward: 0,
      bonus_over_300_received: 0,
      reward: 800,
      currency: "THB",
    },
    {
      rank: 3,
      user_id: "u3",
      username: "cara",
      email: "cara@example.com",
      point: 400,
      extra_point_received: 0,
      extra_point_referral: 0,
      point_social_reward: 0,
      bonus_over_300_received: 0,
      reward: 500,
      currency: "THB",
    },
  ],
};

export const FIXTURE_LIVE_ON: AdminV2QuestLiveScoring = {
  quest_id: FIXTURE_OCTOBER._id,
  configured: true,
  mode: "live",
  live: true,
};

export const FIXTURE_LIVE_OFF: AdminV2QuestLiveScoring = {
  quest_id: FIXTURE_OCTOBER._id,
  configured: false,
  mode: "off",
  live: false,
};
