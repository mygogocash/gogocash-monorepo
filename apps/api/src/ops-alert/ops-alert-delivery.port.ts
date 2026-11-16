import type {
  EmailCountGroup,
  EmailCountQuery,
} from 'src/notification/notification-delivery.port';

/**
 * The ops alert delivery ledger, as a port of the data-access layer (#6400
 * Part 6). This Part gives it the read side the admin email counts use. The
 * writes (`OpsAlertService` claims and settles rows) still go to the model
 * until the Part that moves them, and that Part adds its methods here.
 * `MongoOpsAlertDeliveryAdapter` is the MongoDB side, and every adapter runs
 * `ops-alert-delivery.port.contract.ts`.
 */
export abstract class OpsAlertDeliveryPort {
  /**
   * The ledger's rows in the window, grouped by alert kind, channel, status
   * and failure kind, each group with its row count and newest `sent_at`. The
   * same aggregate, answer and failure behaviour as
   * `NotificationDeliveryPort.outcomeCountsByMessage`, on `opsalertdeliveries`
   * (whose rows carry a `recipient`, which a group never does).
   */
  abstract outcomeCountsByAlert(
    query: EmailCountQuery,
    options: { maxTimeMS: number },
  ): Promise<EmailCountGroup[]>;

  /**
   * Whether the store holds the event index (`event_key`, `createdAt`
   * descending), under any name and with no option that narrows it. A store
   * with no collection yet has none (false). Any other failure throws.
   */
  abstract countIndexReady(): Promise<boolean>;
}
