/**
 * DashboardMoneyPort: the data-access port of the admin dashboard's money
 * reads (#6402 Part 11). `DashboardService` reads the summary's conversion
 * totals, the insights page's conversion facets, the withdrawals by status,
 * the money waiting on member bank details, the wallet's Fee Structure and
 * GoGoCash's share only through it. `MongoDashboardMoneyAdapter` is the
 * MongoDB side, and every adapter runs `dashboard-money.port.contract.ts`.
 * Nothing here writes. Conversions, withdrawals, offers and the Fee
 * Structure belong to `withdraw` and `offer`; the dashboard reads them in its
 * own adapter, as it did before the move (#6402 question 2, option A).
 *
 * Every method is a read the service sent before the move, call for call.
 * The service keeps every catch, warning and answer field; a method answers
 * the rows as the store returns them, and the service checks them as before.
 *
 * Words used below:
 * - **in scope:** a conversion whose `quest_synthetic_reward` is not `true`
 *   and whose `offer_name` is not `reward_conversion_quest` (a quest's reward
 *   is not commercial), in the admin's markets;
 * - **markets:** `'all'` reads every record; a list reads a record whose
 *   `market` is in it and, when the home market (`TH`) is in it, a record
 *   with no market or a null one; an empty list reads nothing;
 * - **a number:** a stored number, or text that reads as one; anything else,
 *   missing or null is 0;
 * - **cut:** cut to 2 decimals, never rounded up (#3106); **minor:** cut to
 *   whole satang or cents, as an integer;
 * - **eligible:** a conversion whose status, trimmed and in lower case, is
 *   one of `FINANCIAL_INCLUDED_STATUSES`; **THB-eligible:** eligible, and its
 *   currency, trimmed and in upper case, is `DASHBOARD_CURRENCY`;
 * - **currency key:** a stored currency as text, trimmed, in upper case
 *   (missing or null is `''`).
 *
 * A window keeps both of its ends. A money sum adds each row's cut amount, so
 * it is a sum of cut lines; amounts in different currencies are never added
 * together (D22, #4416). A list with no promised order may come in any order.
 *
 * Timing: every method but `walletFee` only builds its read, and the read is
 * sent when the caller awaits it, as the store's own query was; a read that
 * cannot even be built throws at once. `walletFee` is sent when it is called.
 *
 * No method returns a store type, and none logs. A store failure rejects: no
 * method answers zero, an empty list or a missing Fee Structure for a
 * database that is down.
 */
import type { AdminCountrySet } from '../scope/admin-geo-scope';
import type { DashboardRangeWindow } from './dashboard-range';

export const DASHBOARD_CURRENCY = 'THB' as const;
// `yet to consume` (#5456, founder 4 Nov 2026): Involve's word for a travel
// booking whose stay has not happened yet. It is open money, like pending, so
// it counts in every total pending counts in and is never an unknown status.
export const FINANCIAL_INCLUDED_STATUSES = [
  'approved',
  'pending',
  'paid',
  'yet to consume',
] as const;

/**
 * The wallet's Fee Structure as stored (`FeeRate.system` and
 * `FeeRate.max_cap`): a value that is not a number crosses as null.
 */
export type StoredWalletFee = { system: number | null; max_cap: number | null };

/** A Fee Structure whose fee and Max cap are both finite numbers. */
export type WalletFee = { system: number; max_cap: number };

/** One row of totals: `count`, and the THB-eligible payout and sale amount. */
export type ConversionTotalsRow = {
  _id: null;
  count: number;
  totalPayout: number;
  totalSaleAmount: number;
};

/** One currency key's money: every conversion, the eligible gmv and payout. */
export type ConversionCurrencyRow = {
  _id: string;
  conversions: number;
  gmv: number;
  payout: number;
};

/** A Top brands identity: the partner, the account and the offer id. */
export type TopOfferIdentity = {
  networkId: string;
  providerAccount: unknown;
  offerId?: unknown;
};

/**
 * The insights page's conversion facets, over the conversions in scope whose
 * `datetime_conversion` is in the window asked for (`current`) or in the
 * window before (`prior`, when there is one; its lists are empty otherwise):
 *
 * - `currentTotals`, `priorTotals`: the totals of each window, one row or
 *   none (`count` is every conversion of any currency and status);
 * - `byStatus`: one row per status, trimmed and in lower case, with `paid`
 *   read as `approved` and a missing or null one as `unknown`; no order;
 * - `currencyBreakdown`, `priorCurrencyBreakdown`: one row per currency key
 *   of each window, the most conversions first, then by key;
 * - `topOfferCurrencies`, `networkCurrencies`: the same money per Top brands
 *   identity and currency key, and per partner and currency key; no order;
 * - `dataQuality`: the latest `datetime_conversion` and how many conversions
 *   have a store id as their `user_id`, one row or none;
 * - `topOffers`: at most 8 Top brands rows, the most conversions first, then
 *   by partner, account and offer id; each with its latest conversion's
 *   names (the latest by date, then by id), its count, its THB-eligible gmv
 *   and payout, and the offer it shows (`offer`: a list of at most one
 *   offer's logo fields, joined by the latest conversion's catalogue identity
 *   when it has one, else by the row's own);
 * - `networkBreakdown`: one row per partner, with the distinct offer ids and
 *   accounts it holds (no order), its count and its THB-eligible money, the
 *   most conversions first, then by partner;
 * - `timeSeries`: one row per Bangkok day, the earliest first, with the
 *   day's count and THB-eligible money.
 *
 * A partner is the stored `source` in lower case (`involve` when missing); an
 * account is `provider_account`, else `network_account`, else `default`.
 */
export type ConversionInsights = {
  currentTotals: ConversionTotalsRow[];
  priorTotals: ConversionTotalsRow[];
  byStatus: Array<{ _id: string; count: number }>;
  currencyBreakdown: ConversionCurrencyRow[];
  priorCurrencyBreakdown: ConversionCurrencyRow[];
  topOfferCurrencies: Array<
    Omit<ConversionCurrencyRow, '_id'> & {
      _id: TopOfferIdentity & { currency: string };
    }
  >;
  networkCurrencies: Array<
    Omit<ConversionCurrencyRow, '_id'> & {
      _id: { networkId: string; currency: string };
    }
  >;
  dataQuality: Array<{
    _id: null;
    latestConversionAt: unknown;
    attributedCount: number;
  }>;
  topOffers: Array<{
    _id: TopOfferIdentity;
    latest: Record<string, unknown>;
    conversions: number;
    gmv: number;
    payout: number;
    offer: Array<Record<string, unknown>>;
  }>;
  networkBreakdown: Array<{
    _id: string;
    offerIds: Array<{ offerId?: unknown; providerAccount: unknown }>;
    conversions: number;
    gmv: number;
    payout: number;
  }>;
  timeSeries: Array<{
    _id: string;
    count: number;
    totalPayout: number;
    totalSaleAmount: number;
  }>;
};

/**
 * The withdrawals of one stored status, in lower case (`unknown` when
 * missing). `totalAmount` and `netAmount` are cut sums of `amount_total` and
 * `amount_net`; `feeAmount` adds each row's total less its net, in minor
 * units, when above 0, divided by 100. `oldestAt` and `newestAt` are the
 * least and greatest `createdAt` as stored. The three pending counts are the
 * rows whose status in lower case is `pending`, made at most a day before
 * `now`, one to two days before, and more than two days before (a
 * `createdAt` that is not a date is in the last).
 */
export type WithdrawalStatusRow = {
  _id: string;
  count: number;
  totalAmount: number;
  netAmount: number;
  feeAmount: number;
  oldestAt: unknown;
  newestAt: unknown;
  pendingUnder24h: number;
  pending24To48h: number;
  pendingOver48h: number;
};

/**
 * One currency key's requests waiting on member bank details, and their
 * money in minor units: each request's `amount_total` plus each of its live
 * MyCashback halves still to be sent (#4965).
 */
export type AwaitingPayoutDetailsRow = {
  _id: string;
  count: number;
  minor: number;
};

/**
 * One window's and currency key's share sums, in minor units (#4366): the
 * commission (`payout` as a number) and the member cashback the wallets
 * show for those orders.
 */
export type CurrencyShareRow = {
  _id: { period: 'current' | 'prior'; currency: string };
  commission: number;
  memberCashback: number;
};

export abstract class DashboardMoneyPort {
  /**
   * The wallet's Fee Structure: the one the store holds (the first it
   * returns, in no promised order), or null when it holds none. `undefined`
   * when this adapter was built without the Fee Structure's store (only a
   * hand-built one can be): then nothing is read.
   */
  abstract walletFee(): Promise<StoredWalletFee | null | undefined>;

  /**
   * `GET /admin/dashboard/summary`: the totals of every conversion in scope,
   * one row, or none when there is none.
   */
  abstract conversionTotals(
    countrySet: AdminCountrySet,
  ): Promise<ConversionTotalsRow[]>;

  /** The insights page's conversion facets, as one document. */
  abstract conversionInsights(
    window: DashboardRangeWindow,
    countrySet: AdminCountrySet,
  ): Promise<ConversionInsights[]>;

  /**
   * The withdrawals in `DASHBOARD_CURRENCY` (stored exactly so) of the
   * admin's markets, one row per status, with their ages at `now`; no order.
   */
  abstract withdrawalsByStatus(
    now: Date,
    countrySet: AdminCountrySet,
  ): Promise<WithdrawalStatusRow[]>;

  /**
   * The requests waiting on member bank details, one row per currency key,
   * the most requests first, then by key. A request is a withdrawal whose
   * `status` is `awaiting_payout_details`, with no parent and no MyCashback
   * void, in the admin's markets. A half is a withdrawal whose
   * `parent_withdraw_id` is the request's id, with no MyCashback void and a
   * status that, trimmed and in lower case, is still to be sent
   * (`ADMIN_V2_DASHBOARD_UNSENT_WITHDRAW_STATUSES`), whatever its market.
   * Bounded by the store's time limit for this read.
   */
  abstract awaitingPayoutDetails(
    countrySet: AdminCountrySet,
  ): Promise<AwaitingPayoutDetailsRow[]>;

  /**
   * GoGoCash's share (#4366): the eligible orders in scope of the window and
   * the one before it (an order between the two is in neither), each priced
   * by the wallet's offer join and payout stages on `fee`, one row per window
   * and currency key; no order. A member's cashback counts only for an order
   * a wallet holds: its `user_id` is a store id, or its `aff_sub1` is exactly
   * `user_id:` and 24 lower-case hex characters. Bounded by the store's time
   * limit for this read.
   */
  abstract currencyShare(
    window: DashboardRangeWindow,
    countrySet: AdminCountrySet,
    fee: WalletFee,
  ): Promise<CurrencyShareRow[]>;
}
