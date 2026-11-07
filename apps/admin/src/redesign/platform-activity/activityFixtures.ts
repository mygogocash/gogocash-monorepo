/**
 * Drawn-state fixtures for Platform activity (#3959). Times are fixed so day
 * groups stay stable in tests.
 */
import type { AdminV2ActivityEvent } from "@gogocash/contracts";

import type { DataWithdrawsList } from "@/types/api";

const DAY_A = "2026-10-28T10:15:00.000Z"; // Bangkok 28 Oct afternoon
const DAY_A_EARLIER = "2026-10-28T04:00:00.000Z";
const DAY_B = "2026-10-27T09:30:00.000Z";

export const FIXTURE_FEE: AdminV2ActivityEvent = {
  _id: "act_fee",
  occurred_at: DAY_A,
  actor_type: "admin",
  actor_id: "a1",
  actor_label: "admin@gogocash.co",
  action: "fee.rate_updated",
  entity_type: "fee_rate",
  entity_id: "fee-1",
  summary: "Changed the withdrawal fee",
  metadata: { market: "TH" },
  access_kind: "write",
  changes: [
    {
      field: "system",
      country: "TH",
      before: 5,
      after: 6,
      before_unit: "%",
      after_unit: "%",
    },
  ],
};

export const FIXTURE_WITHDRAW: AdminV2ActivityEvent = {
  _id: "act_withdraw",
  occurred_at: DAY_A_EARLIER,
  actor_type: "admin",
  actor_id: "a2",
  actor_label: "mod@gogocash.co",
  action: "withdraw.status_changed",
  entity_type: "withdraw",
  entity_id: "665f0c0ffee0000000000wd1",
  summary: "Approved a withdrawal",
  metadata: { from: "pending", to: "approved" },
  access_kind: "write",
  changes: [
    {
      field: null,
      country: null,
      before: "pending",
      after: "approved",
      before_unit: null,
      after_unit: null,
    },
  ],
};

export const FIXTURE_READ: AdminV2ActivityEvent = {
  _id: "act_read",
  occurred_at: DAY_B,
  actor_type: "admin",
  actor_id: "a1",
  actor_label: "admin@gogocash.co",
  action: "member.activity_viewed",
  entity_type: "user",
  entity_id: "665f0c0ffee00000000000a1",
  summary: "Viewed a member's activity",
  metadata: { result_count: 12 },
  access_kind: "read",
  expire_at: "2027-10-27T09:30:00.000Z",
  changes: [],
};

/**
 * #5706 S17: the same kind of read, made by the admin's in-page browser agent
 * (its WebMCP `search_users` tool), as the API stores it: `via: "webmcp"`.
 */
export const FIXTURE_AGENT_READ: AdminV2ActivityEvent = {
  _id: "act_read_agent",
  occurred_at: DAY_B,
  actor_type: "admin",
  actor_id: "a1",
  actor_label: "admin@gogocash.co",
  action: "user.list_viewed",
  entity_type: "user",
  summary: "Viewed customer list",
  metadata: { result_count: 3, query_kind: "text", query_len: 6 },
  access_kind: "read",
  via: "webmcp",
  expire_at: "2027-10-27T09:30:00.000Z",
  changes: [],
};

export const FIXTURE_TOP_BRANDS: AdminV2ActivityEvent = {
  _id: "act_top_brands",
  occurred_at: DAY_A,
  actor_type: "admin",
  actor_id: "a1",
  actor_label: "admin@gogocash.co",
  action: "top_brands.saved",
  entity_type: "top_brands",
  entity_id: "TH",
  summary: "Saved top brands",
  metadata: {
    market: "TH",
    brands_desktop: [
      { offer_id: "o-shopee", brand_id: "b-shopee", name: "Shopee TH" },
      { offer_id: "o-lazada", brand_id: "b-lazada", name: "Lazada TH" },
    ],
    brands_mobile: [
      { offer_id: "o-shopee", brand_id: "b-shopee", name: "Shopee TH" },
    ],
    previous_brands_desktop: [
      { offer_id: "o-lazada", brand_id: "b-lazada", name: "Lazada TH" },
    ],
    previous_brands_mobile: [],
  },
  access_kind: "write",
  changes: [],
};

export const FIXTURE_BRAND_GROUP: AdminV2ActivityEvent = {
  _id: "act_brand_group",
  occurred_at: DAY_B,
  actor_type: "admin",
  actor_id: "a2",
  actor_label: "mod@gogocash.co",
  action: "brand.grouping.applied",
  entity_type: "brand",
  entity_id: "b-shopee",
  summary: "Grouped 2 links into Shopee (TH)",
  metadata: {
    grouping_id: "grp-1",
    country: "TH",
    offer_ids: ["o-shopee-a", "o-shopee-b"],
    brand_created: false,
    brand_before: { name: "Shopee" },
    brand_after: { name: "Shopee" },
  },
  access_kind: "write",
  changes: [],
};

/**
 * Event whose live list has not yet shipped `changes` (#3960 BE-03). Typed as
 * a partial so tests can assert the greyed "Waiting on the server" panel.
 */
export const FIXTURE_WAITING_CHANGES = {
  _id: "act_waiting",
  occurred_at: DAY_A,
  actor_type: "admin" as const,
  actor_id: "a1",
  actor_label: "admin@gogocash.co",
  action: "category.created",
  entity_type: "category",
  entity_id: "cat1",
  summary: "Created a category",
  metadata: { market: "TH" },
  access_kind: "write" as const,
} as unknown as AdminV2ActivityEvent;

/**
 * A Super Admin deleted a tier no member was on (#4367). The fields are what
 * `MembershipService.deleteTier` writes; the list derives no changes from
 * this metadata.
 */
export const FIXTURE_TIER_DELETED: AdminV2ActivityEvent = {
  _id: "act_tier_deleted",
  occurred_at: DAY_B,
  actor_type: "admin",
  actor_id: "a1",
  actor_label: "admin@gogocash.co",
  action: "membership_tier.deleted",
  entity_type: "membership_tier",
  entity_id: "665f0c0ffee00000000000t1",
  summary: 'Deleted membership tier "Gold"',
  metadata: { name: "Gold", price: 99, currency: "THB" },
  access_kind: "write",
  changes: [],
};

/**
 * #5211: the start entry page 22's month Apply writes before it reads Involve
 * (`AdminMoneyOperationsService.applyInvolveRefresh`). Its finish entry, the
 * IDs box's two entries and partner refresh's share the action.
 */
export const FIXTURE_PARTNER_REFRESH: AdminV2ActivityEvent = {
  _id: "act_partner_refresh",
  occurred_at: DAY_B,
  actor_type: "admin",
  actor_id: "a1",
  actor_label: "admin@gogocash.co",
  action: "conversion.partner_refresh",
  entity_type: "conversion_cohort",
  entity_id: "2026-09",
  summary: "Refreshing Involve conversions for 2026-09",
  metadata: {
    idempotency_key: "idem-key-00000001",
    reason: "Involve fixed the September approvals (ticket IA-88213)",
    cohort: "2026-09",
  },
  access_kind: "write",
  changes: [],
};

/**
 * #5536: opening a withdrawal with account details. The entry names the
 * withdrawal as its entity, and its member as the one person it names.
 */
export const FIXTURE_TX_VIEWED_WITHDRAWAL: AdminV2ActivityEvent = {
  _id: "act_tx_viewed_withdrawal",
  occurred_at: DAY_B,
  actor_type: "admin",
  actor_id: "a1",
  actor_label: "admin@gogocash.co",
  action: "transaction.detail_viewed",
  entity_type: "withdrawal",
  entity_id: "665f0c0ffee0000000000d01",
  summary: "Viewed a withdrawal with its account details",
  metadata: {
    result_count: 1,
    query_kind: "empty",
    query_len: 0,
    subject_ids: ["665f0c0ffee0000000000003"],
  },
  access_kind: "read",
  expire_at: "2027-10-27T09:30:00.000Z",
  changes: [],
};

/**
 * #5536: opening a MyCashback buyer's conversion a claim gave a member. The
 * entry names the conversion as its entity, and as its people the claimant,
 * the buyer's MyCashback account and the member who linked that account.
 */
export const FIXTURE_TX_VIEWED_CONVERSION: AdminV2ActivityEvent = {
  _id: "act_tx_viewed_conversion",
  occurred_at: DAY_B,
  actor_type: "admin",
  actor_id: "a1",
  actor_label: "admin@gogocash.co",
  action: "transaction.detail_viewed",
  entity_type: "conversion",
  entity_id: "665f0c0ffee0000000000c02",
  summary: "Viewed a conversion with a MyCashback phone",
  metadata: {
    result_count: 1,
    query_kind: "empty",
    query_len: 0,
    subject_ids: [
      "665f0c0ffee0000000000003",
      "665f0c0ffee0000000000a01",
      "665f0c0ffee0000000000005",
    ],
  },
  access_kind: "read",
  expire_at: "2027-10-27T09:30:00.000Z",
  changes: [],
};

export const FIXTURE_LIST: AdminV2ActivityEvent[] = [
  FIXTURE_FEE,
  FIXTURE_TOP_BRANDS,
  FIXTURE_WITHDRAW,
  FIXTURE_BRAND_GROUP,
  FIXTURE_READ,
];

export const FIXTURE_WITHDRAW_ROW: DataWithdrawsList = {
  _id: "665f0c0ffee0000000000wd1",
  user_id: {
    _id: "665f0c0ffee00000000000a1",
    username: "somchai",
    email: "somchai@example.com",
    address: "",
  },
  address: "",
  account_number: "1234567890",
  account_name: "Somchai Jaidee",
  bank_name: "Kasikornbank",
  amount_total: 500,
  amount_net: 480,
  percent_fee: 4,
  status: "approved",
  method: "bank",
  tx_hash: "",
  conversion_id: [],
  currency: "THB",
  createdAt: new Date(DAY_A_EARLIER),
  updatedAt: new Date(DAY_A_EARLIER),
  __v: 0,
  slip_file: "withdraw-slips/demo-slip.png",
};
