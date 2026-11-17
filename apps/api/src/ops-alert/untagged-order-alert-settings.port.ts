/**
 * Untagged-order alert settings, as a port of the data-access layer
 * (#6401 Part 5). `UntaggedOrderAlertSettingsService` reads and updates the
 * singleton through it. `MongoUntaggedOrderAlertSettingsAdapter` is the
 * MongoDB side, and every adapter runs
 * `untagged-order-alert-settings.port.contract.ts`.
 *
 * The singleton id and the timestamps stay in the adapter. Clamping and the
 * env fallback stay in the service. A missing row is `null`, which the
 * service turns into that fallback. A store failure throws. It is never a
 * `null` read or a successful update.
 */

/** The stored singleton, as a plain row. Absent fields are whatever the store kept. */
export type StoredUntaggedOrderAlertSettings = {
  _id: string;
  weekly_threshold: number;
  alert_enabled: boolean;
  updated_by?: string;
  createdAt?: Date;
  updatedAt?: Date;
};

/** The three fields an update writes. The adapter fills the singleton id. */
export type UntaggedOrderAlertSettingsWrite = {
  weekly_threshold: number;
  alert_enabled: boolean;
  updated_by: string;
};

export abstract class UntaggedOrderAlertSettingsPort {
  /**
   * The singleton, or `null` when it has never been saved. Throws when the
   * store cannot be read, and does not answer `null` for that.
   */
  abstract read(): Promise<StoredUntaggedOrderAlertSettings | null>;

  /**
   * Creates the singleton or updates it. Sets `weekly_threshold`,
   * `alert_enabled` and `updated_by`, and no other stored field. A second
   * row is left untouched. Throws when the store refuses the write.
   */
  abstract update(row: UntaggedOrderAlertSettingsWrite): Promise<void>;
}
