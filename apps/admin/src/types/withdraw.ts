import type { ManualWithdrawCurrency } from "@gogocash/contracts";

export interface ResGetConversionInWithdraw {
  status: string;
  message: string;
  data: ConversionInWithdrawList;
}

export interface ConversionInWithdrawList {
  page: number;
  limit: number;
  count: number;
  nextPage: null;
  data: ConversionInWithdraw[];
}

export interface ConversionInWithdraw {
  conversion_id: number;
  offer_id: number;
  aff_sub1: string;
  aff_sub2: null;
  aff_sub3: null;
  aff_sub4: null;
  aff_sub5: null;
  adv_sub1: string;
  adv_sub2: string;
  adv_sub3: string;
  adv_sub4: string;
  adv_sub5: string;
  datetime_conversion: Date;
  conversion_status: string;
  affiliate_remarks: null;
  currency: string;
  sale_amount: string;
  payout: string;
  base_payout: string;
  bonus_payout: string;
  merchant_id: number;
  offer_name: string;
}

export interface ResDataWithdrawsListByUser {
  totalsByStatusAndCurrency: TotalsByStatusAndCurrency[];
  data: Data;
  fee: Fee;
  withdrawList: WithdrawList[];
  /**
   * The user's SAVED payout methods (from `withdrawMethodModel`), distinct from
   * `withdrawList` (past withdraw requests). Support reads this to confirm a
   * member's bank details — a member who saved a method but never completed a
   * withdrawal has an empty `withdrawList` yet still has payout methods here.
   * Optional: legacy API builds that predate the field omit it.
   */
  withdrawMethods?: WithdrawMethod[];
  allConversions: AllConversion[];
  user: User;
  withdrawSumByCurrency: ResWithdrawSumByStatus;
  /**
   * True when the requested id resolved to a MyCashback account that NO user
   * holds a link to, so `user` describes the MyCashback document rather than a
   * GoGoCash row. Only then may MyCashback timestamps fill the account-metadata
   * labels — on a real GoGoCash user they would show the wrong account's dates.
   */
  myCashbackOnly?: boolean;
}

/** A saved payout destination (`GET /withdraw/methods-list` shape). */
export interface WithdrawMethod {
  _id: string;
  /** Digits-only bank/PromptPay number or crypto address (never masked here). */
  account_no: string | number;
  account_name: string;
  bank_name: string;
  bank_code?: string;
  is_default?: boolean;
  method?: string;
  address?: string;
}
export interface ResWithdrawSumByStatus {
  [key: string]: WithdrawSumByCurrency;
}
export interface WithdrawSumByCurrency {
  [key: string]: DataSumByCurrency;
}

export interface DataSumByCurrency {
  netAmount: number;
  count: number;
}

export interface UserLogEntry {
  action?: string;
  at?: string;
  ip?: string;
}

export interface User {
  _id?: string;
  /**
   * The member's username, the name the admin shows (D3). The profile edit
   * form's Username box changes it, sent as `fullName` (#5314).
   */
  username?: string;
  /** Legacy primary email; mirrors first entry of `emails` when present */
  email?: string;
  /**
   * Legacy MyCashback email stored on the GoGoCash record at migration time.
   *
   * Display only. It is NOT a link and NOT proof of MyCashback account
   * ownership — account linking is product-disabled, and a link exists only
   * where an operator explicitly recorded one. Never match on this value.
   */
  emailMcb?: string;
  /**
   * Whether an operator has explicitly recorded a MyCashback link for this
   * account. Drives the "Linked" badge; absence of the badge is the statement
   * that no link exists. Resolved server-side from `mycashback_linked_ids`, the
   * same source the money path settles against.
   */
  hasLinkedMyCashback?: boolean;
  /** Legacy primary phone; mirrors first entry of `mobiles` when present */
  mobile?: string;
  /** All known emails for this user (2–3+ supported) */
  emails?: string[];
  /** All known phone numbers for this user */
  mobiles?: string[];
  fullName?: string;
  firstName?: string;
  lastName?: string;
  gender?: string;
  birthdate?: string;
  wallet?: string;
  /** GoGoPass membership; when omitted, UI shows an em dash until the API supplies it */
  gogopassActive?: boolean;
  userLog?: UserLogEntry[];
  totalCashback?: number;
  totalCashbackCurrency?: string;
  /** When the API exposes account lifecycle timestamps (ISO strings) */
  createdAt?: string;
  updatedAt?: string;
  /** MyCashBack / partner identifiers when merged into this profile */
  buyerId?: string;
  publisherId?: string;
  /** Street / mailing address (not crypto wallet — see `wallet`) */
  streetAddress?: string;
  city?: string;
  /** Country (same source as the Users table — e.g. ISO code "TH" / "US"). */
  country?: string;
  zipCode?: string;
  rating?: number;
  creditScoreType?: number;
  /** Credit score (same source as the Credit Score module / Users table Tier). */
  creditScore?: number;
  /** Subscription plan name (same source as the Users table); cycle is inferred. */
  subscriptionPlan?: string;
  emailVerified?: boolean;
  phoneVerified?: boolean;
  /**
   * #4066: the member's account deletion, as the list-check-admin summary
   * sends it. `deletionScheduledFor` is when the nightly purge anonymizes the
   * account; `anonymizedAt` is set once it has. Null when there is none.
   */
  deletionRequestedAt?: string | null;
  deletionScheduledFor?: string | null;
  anonymizedAt?: string | null;
}
export interface WithdrawList {
  _id: string;
  address: string;
  account_number: string;
  account_name: string;
  bank_name: string;
  amount_total: number;
  amount_net: number;
  percent_fee: number;
  /** Server-computed bank-transfer fee breakdown (optional on legacy rows). */
  withdraw_fee_base?: number;
  withdraw_fee_discount?: number;
  withdraw_fee_final?: number;
  coupon_code?: string;
  status: Status;
  method: string;
  tx_hash: string;
  tx_hash_record: string;
  user_id: string;
  conversion_id: number[];
  /**
   * Narrow enough to type-gate the admin UI (USDT/USDC are the MiniPay
   * manual-payout tokens; THB is retained for legacy bank_transfer rows).
   * Widened to `string` at the boundary as a defensive fallback if the API
   * returns an unexpected value — the UI validates at render time.
   */
  currency: "THB" | ManualWithdrawCurrency | (string & {});
  mycashback_id: string[];
  /**
   * Set on the MyCashback leg of a GGC + MCB request, pointing at its GoGoCash
   * parent. The list-check read returns both legs as separate rows.
   */
  parent_withdraw_id?: string;
  createdAt: Date;
  updatedAt: Date;
  __v: number;
  slip_file: string;
  /**
   * "auto" (default) — user signed the on-chain tx themselves.
   * "manual" — request submitted via MiniPay (or similar custodial flow);
   *            admin fulfils externally via PATCH /withdraw/:id/mark-paid.
   */
  withdraw_mode?: "auto" | "manual";
  /** Payout chain (e.g. "CELO") — populated on manual rows. */
  chain?: string;
  /** Admin user id who marked the manual request paid. */
  paid_by?: string;
  paid_at?: string | Date;
}
export interface AllConversion {
  _id: string;
  conversion_id: number;
  __v: number;
  adv_sub1: string;
  adv_sub2: string;
  adv_sub3: string;
  adv_sub4: string;
  adv_sub5: string;
  aff_sub1: string;
  aff_sub2: null;
  aff_sub3: null;
  aff_sub4: null;
  aff_sub5: null;
  affiliate_remarks: string;
  base_payout: number;
  bonus_payout: number;
  conversion_status: Status;
  /**
   * #3107 follow-up 6: `true` only while paid-only withdrawals are on and the
   * partner approved this order but has not paid GoGoCash yet, so it is not
   * withdrawable. Absent otherwise.
   */
  awaiting_partner_payment?: true;
  /**
   * #3107 D3-B: `true` only while the partner's take-back of this order is
   * open: the partner reversed it after it was Confirmed, a take-back line on
   * the member's balance offsets its cashback, and it stays approved. Absent
   * otherwise.
   */
  partner_reversal_open?: true;
  /**
   * 18B (#4812, R119): `"referral_bonus"` only on a take-back or give-back line
   * (`row_kind: "partner_reversal"`, appended to this list on the admin
   * route) that takes back or gives back the member's referral bonus as an
   * inviter. Absent on a partner's line and on every order.
   */
  partner_reversal_subject?: "referral_bonus";
  createdAt: Date;
  currency: Currency;
  datetime_conversion: Date;
  merchant_id: number;
  offer_id: number;
  offer_name: OfferName;
  payout: number;
  sale_amount: number;
  updatedAt: Date;
}

export enum Status {
  Approved = "approved",
  Pending = "pending",
  Rejected = "rejected",
}

export enum Currency {
  Thb = "THB",
}

export enum OfferName {
  BananaITTHCPS = "Banana IT TH - CPS",
}

export interface Data {
  approved: Approved;
  pending: Approved;
  rejected: Approved;
}

export interface Approved {
  count: number;
  totalPayout: number;
  items: AllConversion[];
}

export interface Fee {
  _id: string;
  system: number;
  store: number;
  createdAt: Date;
  updatedAt: Date;
  __v: number;
  fee_withdraw_usd: number;
  fee_withdraw_thb: number;
  minimum_withdraw_thb: number;
  minimum_withdraw_usd: number;
  minimum_withdraw: number;
}

export interface TotalsByStatusAndCurrency {
  status: Status;
  count: number;
  totalPayout: number;
  currencyBreakdown: CurrencyBreakdown[];
  totalUSD: number;
  totalTHB: number;
}

export interface CurrencyBreakdown {
  currency: Currency;
  amount: number;
  usdAmount: number;
  thbAmount: number;
}

export interface ResMCBDetail {
  totalMyCashbackTHB: number;
  totalMyCashbackUSD: number;
  availableUSD: number;
  availableTHB: number;
  /**
   * The reserved total, split into money that LEFT and money still on hold, so
   * the wallet tile can state all four figures without the operator opening a
   * modal. `availableTHB = totalMyCashbackTHB - withdrawnTHB - pendingTHB`.
   *
   * OPTIONAL on purpose, even though the API always sends them. Admin and API
   * deploy independently, so an admin build can be live against a server that
   * predates these fields; `mcbWalletDisplay` omits a row it did not receive
   * rather than printing a confident 0.00. Do not tighten to required without
   * a deploy-order guarantee.
   */
  withdrawnTHB?: number;
  withdrawnUSD?: number;
  pendingTHB?: number;
  pendingUSD?: number;
  conversionIdMyCashback: string[];
  /**
   * Present only when the subject of the page is a MyCashback account that no
   * GoGoCash user is linked to (#810). The totals are zero in that case because
   * nobody is authorised to withdraw that balance — render it as unclaimed, not
   * as an available figure.
   */
  myCashbackAccountUnlinked?: true;

  /**
   * Present only when the subject of the page is a USER who holds no MyCashback
   * link at all (#1468).
   *
   * Distinct from the flag above: that one says "this ACCOUNT is unclaimed",
   * this one says "this MEMBER is not linked". Without it both an unlinked
   * member and a linked member who has spent everything render "0.00 THB", and
   * an operator cannot tell "nothing left" from "nobody authorised".
   *
   * It does NOT assert that a balance exists somewhere. After #810 an unlinked
   * member is fail-closed by design.
   */
  myCashbackUserUnlinked?: true;
}
