import type { PartnerNoticeOutcome } from './schemas/partner-order-notice.schema';

/**
 * Partner order notices, as a port of the data-access layer (#6401 Part 4).
 * `PartnerOrderNoticeService` writes one notice and reads the newest time,
 * the outcome counts and the awaiting-pull groups.
 * `MongoPartnerOrderNoticeAdapter` is the MongoDB side, and every adapter
 * runs `partner-order-notice.port.contract.ts`.
 *
 * Writes here run outside a transaction. A store failure throws. The service
 * catches it: `record` never throws. The TTL index stays on the schema and
 * is created by its migration, not by this port.
 */

/** One notice row, already normalised by the service. */
export type PartnerNoticeInsert = {
  received_at: Date;
  partner: string;
  outcome: PartnerNoticeOutcome;
  reason: string;
  conversion_id?: string;
  offer_id?: number;
  conversion_status?: string;
};

/** One outcome group. `_id` is the stored outcome, including one this code does not know. */
export type PartnerNoticeOutcomeCount = {
  _id: unknown;
  count: number;
};

/**
 * One awaiting-pull group. `_id` is the partner conversion id, or null when
 * the notice named no order. `latest_at` is that group's newest `received_at`.
 */
export type PartnerNoticeAwaitingPullGroup = {
  _id: unknown;
  count: number;
  latest_at: Date;
};

export abstract class PartnerOrderNoticePort {
  /**
   * Inserts `row` as given. Throws when the store refuses the write, and
   * does not answer success for that.
   */
  abstract insert(row: PartnerNoticeInsert): Promise<void>;

  /**
   * `received_at` of the newest notice from `partner`, or null when that
   * partner has none. Another partner's newer row does not win. Throws when
   * the store cannot be read, and does not answer null for that.
   */
  abstract latestReceivedAt(partner: string): Promise<Date | null>;

  /**
   * Notices from `partner` with `received_at` in `[from, to)`, grouped by
   * outcome. A row for another partner, a row before `from`, and a row at
   * `to` are absent. A row with no conversion id still counts. Throws when
   * the store cannot be read, and does not answer an empty list for that.
   */
  abstract outcomeCounts(
    partner: string,
    from: Date,
    to: Date,
  ): Promise<PartnerNoticeOutcomeCount[]>;

  /**
   * Notices from `partner` in `[from, to)` that were dropped because the
   * postback awaits the daily pull, grouped by conversion id. A group whose
   * id is null counted a notice that named no order. Another partner,
   * another reason, another outcome, and a row outside the window are
   * absent. Throws when the store cannot be read.
   */
  abstract awaitingPullGroups(
    partner: string,
    from: Date,
    to: Date,
  ): Promise<PartnerNoticeAwaitingPullGroup[]>;
}
