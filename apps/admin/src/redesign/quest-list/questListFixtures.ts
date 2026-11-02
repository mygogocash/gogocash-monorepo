import type { ResponseQuestDate } from "@/types/quest";

export const FIXTURE_NOW_MS = Date.parse("2026-10-15T05:00:00+07:00");

export const FIXTURE_OCTOBER: ResponseQuestDate = {
  _id: "q_oct_2026",
  name: "GGC October 2026",
  quest_type: "ggq",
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
    },
    {
      task_key: "t2",
      task_type: "brand_purchase",
      points: 40,
      sort_order: 1,
      enabled: true,
    },
  ],
  rewards: [{ rank: 1, reward: 1200, currency: "THB" }],
  createdAt: "2026-09-01T00:00:00.000Z",
  updatedAt: "2026-09-01T00:00:00.000Z",
  __v: 0,
};

export const FIXTURE_SPONSOR: ResponseQuestDate = {
  ...FIXTURE_OCTOBER,
  _id: "q_sponsor_2026",
  name: "Partner October",
  quest_type: "sponsor",
  start_date: "2026-10-05T00:00:00+07:00",
  end_date: "2026-10-20T23:59:00+07:00",
};

export const FIXTURE_NOVEMBER: ResponseQuestDate = {
  ...FIXTURE_OCTOBER,
  _id: "q_nov_2026",
  name: "GGC November 2026",
  status: "scheduled",
  start_date: "2026-11-01T00:00:00+07:00",
  end_date: "2026-11-30T23:59:00+07:00",
};

export const FIXTURE_ENDED: ResponseQuestDate = {
  ...FIXTURE_OCTOBER,
  _id: "q_sep_2026",
  name: "GGC September 2026",
  status: "close",
  reward_status: true,
  start_date: "2026-09-01T00:00:00+07:00",
  end_date: "2026-09-30T23:59:00+07:00",
};
