import type { ScheduledFlowKey } from './schemas/scheduled-flow-health.schema';

/**
 * Scheduler liveness and per-flow health, as a port of the data-access layer
 * (#6401 Part 3). The heartbeat writer, the watchdog, the healthy digest and
 * the flow recorder go through it. `MongoSchedulerHealthAdapter` is the
 * MongoDB side, and every adapter runs `scheduler-health.port.contract.ts`.
 *
 * Writes here run outside a transaction. A duplicate key on the first
 * concurrent heartbeat insert is the named result `'duplicate'`: the other
 * writer stored this service's row, and the next beat updates it. A duplicate
 * key on a flow stamp is not that answer. It throws, like any other store
 * failure, and the recorder logs the error and continues.
 */

/** One heartbeat upsert. `_id` is the Railway service name. */
export type HeartbeatBeat = {
  _id: string;
  owner_token: string;
  beat_at: Date;
  boot_at: Date;
};

/**
 * `'written'` means the upsert was accepted. `'duplicate'` means the first
 * insert raced another insert of the same service name, so this call changed
 * nothing.
 */
export type HeartbeatBeatResult = 'written' | 'duplicate';

/** One stored heartbeat. Dates are the writer's clock. */
export type StoredHeartbeat = {
  _id: string;
  owner_token: string;
  beat_at: Date;
  boot_at: Date;
};

/** A flow that finished. `last_error` is cleared. */
export type FlowHealthOkStamp = {
  last_run_at: Date;
  last_outcome: 'ok';
  last_ok_at: Date;
  last_error: null;
};

/**
 * A flow that threw. `last_ok_at` is absent, so a later failure does not
 * move the last success.
 */
export type FlowHealthFailedStamp = {
  last_run_at: Date;
  last_outcome: 'failed';
  last_error: string;
};

export type FlowHealthStamp = FlowHealthOkStamp | FlowHealthFailedStamp;

/** One stored flow row. The fields the digest reads. */
export type StoredFlowHealth = {
  _id: string;
  last_run_at?: Date;
  last_outcome?: 'ok' | 'failed';
  last_ok_at?: Date;
  last_error?: string | null;
};

export abstract class SchedulerHealthPort {
  /**
   * Upserts the heartbeat whose id is this service name. Sets `owner_token`,
   * `beat_at` and `boot_at`, and no other field. A duplicate key answers
   * `'duplicate'` and leaves the stored row. Any other store failure throws.
   */
  abstract recordBeat(beat: HeartbeatBeat): Promise<HeartbeatBeatResult>;

  /**
   * Every heartbeat, as a plain row, in the store's own order. No filter,
   * sort or projection. An empty list means no owner has ever beaten. Throws
   * when the store cannot be read, and does not answer an empty list for that.
   */
  abstract listHeartbeats(): Promise<StoredHeartbeat[]>;

  /**
   * Upserts the flow row whose id is `id`, setting exactly the fields of
   * `stamp`. A missing row is inserted. Throws when the store refuses the
   * write, including a duplicate key.
   */
  abstract stampFlow(
    id: ScheduledFlowKey,
    stamp: FlowHealthStamp,
  ): Promise<void>;

  /**
   * Every flow row, as a plain row, in the store's own order. No filter,
   * sort or projection. An empty list means nothing has been recorded.
   * Throws when the store cannot be read, and does not answer an empty list
   * for that.
   */
  abstract listFlows(): Promise<StoredFlowHealth[]>;
}
