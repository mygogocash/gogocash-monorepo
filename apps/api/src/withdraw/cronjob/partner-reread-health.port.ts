import type {
  PartnerRereadHealthState,
  PartnerRereadPartner,
} from './partner-reread-health';

/** One stored order whose write keeps failing, as written. */
export type StoredFailedOrder = {
  conversion_id: string;
  runs: number;
  last_failed_at: Date;
};

/**
 * One partner's stored re-read health, as stored: any field may be absent,
 * and `failed_orders` is read leniently by the caller.
 */
export type PartnerRereadHealthStoredRow = {
  _id: string;
  consecutive_failures?: number;
  consecutive_zero_row_runs?: number;
  first_zero_row_at?: Date | null;
  last_outcome?: PartnerRereadHealthState['lastOutcome'];
  last_reason?: string | null;
  dropped_no_currency?: number;
  failed_orders?: unknown;
  [field: string]: unknown;
};

/**
 * The fields one run writes. `failed_orders` absent leaves the stored list
 * as it is.
 */
export type PartnerRereadHealthWrite = {
  consecutive_failures: number;
  consecutive_zero_row_runs: number;
  first_zero_row_at: Date | null;
  last_outcome: PartnerRereadHealthState['lastOutcome'];
  last_reason: string | null;
  dropped_no_currency: number;
  failed_orders?: StoredFailedOrder[];
};

/**
 * #6405 Part 18: the partner re-read health rows (#3110), which
 * `PartnerRereadHealthService` reaches through this port.
 * `MongoPartnerRereadHealthAdapter` is the only file that holds the model.
 * One row per partner, keyed by the partner's id. A store failure rejects.
 */
export abstract class PartnerRereadHealthPort {
  /** The partner's stored row, or null when there is none. */
  abstract findHealth(
    partner: PartnerRereadPartner,
  ): Promise<PartnerRereadHealthStoredRow | null>;

  /**
   * Sets the given fields on the partner's row, creating the row when there
   * is none. Fields not given keep their stored values. Two writes at once
   * for one partner leave one row, holding one of the two writes whole.
   */
  abstract writeHealth(
    partner: PartnerRereadPartner,
    fields: PartnerRereadHealthWrite,
  ): Promise<void>;
}
