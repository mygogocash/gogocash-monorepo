import type {
  QuestTask,
  QuestTaskDeeplinkSummary,
  QuestTaskInsightRow,
  ResponseQuestDate,
} from "@/types/quest";

export const FIXTURE_NOW_MS = Date.parse("2026-10-15T05:00:00+07:00");

export const FIXTURE_BRAND_TASK: QuestTask = {
  task_key: "t_shopee",
  task_type: "brand_purchase",
  points: 50,
  sort_order: 0,
  enabled: true,
  offer: "offer_shopee",
  wording_en: "Shop at Shopee",
  wording_th: "ช้อปที่ Shopee",
  notes: "Hero brand",
};

const FIXTURE_REFERRAL_TASK: QuestTask = {
  task_key: "t_referral",
  task_type: "friend_referral",
  points: 100,
  sort_order: 1,
  enabled: true,
  completion_rule: "account_created",
  wording_en: "Invite a friend",
  wording_th: "ชวนเพื่อน",
};

export const FIXTURE_SPEND_TASK: QuestTask = {
  task_key: "t_spend",
  task_type: "spend_target",
  points: 80,
  sort_order: 2,
  enabled: true,
  spend_scope: "any_shop_via_ggc",
  target_thb_minor: 100_000,
  wording_en: "Spend 1,000 THB",
  wording_th: "ใช้จ่าย 1,000 บาท",
};

export const FIXTURE_PARTNER_TASK: QuestTask = {
  task_key: "t_partner",
  task_type: "partner_action",
  points: 60,
  sort_order: 3,
  enabled: true,
  partner_key: "line_oa",
  action_key: "follow",
  wording_en: "Follow on LINE",
  wording_th: "ติดตาม LINE",
};

export const FIXTURE_QUEST: ResponseQuestDate = {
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
  reward_model: "task_v2",
  config_revision: 3,
  audience: { kind: "all" },
  reward_caps: {
    max_awards_per_user: 3,
    max_referrals_per_user: 5,
  },
  tasks: [
    FIXTURE_BRAND_TASK,
    FIXTURE_REFERRAL_TASK,
    FIXTURE_SPEND_TASK,
    FIXTURE_PARTNER_TASK,
    {
      ...FIXTURE_BRAND_TASK,
      task_key: "t_lazada",
      offer: "offer_lazada",
      sort_order: 4,
      wording_en: "Shop at Lazada",
      wording_th: "ช้อปที่ Lazada",
      points: 40,
    },
  ],
  rewards: [{ rank: 1, reward: 1200, currency: "THB" }],
  createdAt: "2026-09-01T00:00:00.000Z",
  updatedAt: "2026-09-01T00:00:00.000Z",
  __v: 0,
};

export const FIXTURE_DEEPLINK_SHOPEE: QuestTaskDeeplinkSummary = {
  offer: "offer_shopee",
  offer_id: 1,
  merchant_id: 1,
  offer_name: "Shopee TH",
  extra_point: 50,
  sort_order: 0,
  wording: "Shop at Shopee",
  tracking_link: "https://invl.me/mock-shopee",
  customer_path: "/go/shopee",
  generated_count: 12,
  latest_click: "2026-10-14T10:00:00+07:00",
  sample_deeplink: "https://invl.me/mock-shopee",
};

/** Stale last tap — more than 3 Bangkok days before FIXTURE_NOW_MS. */
export const FIXTURE_DEEPLINK_STALE: QuestTaskDeeplinkSummary = {
  ...FIXTURE_DEEPLINK_SHOPEE,
  offer: "offer_lazada",
  offer_name: "Lazada TH",
  latest_click: "2026-10-01T10:00:00+07:00",
};

export const FIXTURE_INSIGHT_SHOPEE: QuestTaskInsightRow = {
  taskKey: "t_shopee",
  taskType: "brand_purchase",
  clicks: 40,
  clickPeople: 18,
  clickPeopleAuthed: 15,
  views: 100,
  viewPeople: 60,
  clickThroughRatePct: 40,
};
