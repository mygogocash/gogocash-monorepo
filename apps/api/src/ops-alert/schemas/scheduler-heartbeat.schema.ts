import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type SchedulerHeartbeatDocument = HydratedDocument<SchedulerHeartbeat>;

/**
 * Liveness attestation for the legacy-cron owner (the gogocash-worker service
 * once the web/worker split is applied; today whichever stack has
 * CRON_ENABLED on).
 *
 * One document PER WRITING SERVICE, keyed by service name as `_id` — so no
 * unique index and no migration (upsert-by-_id is race-safe), and a process
 * restart overwrites its own document instead of looking like a second owner.
 * The writer does one unconditional upsert per beat and carries no conflict
 * logic; the watchdog infers everything from beat recency:
 *
 *  - zero FRESH documents (but some exist) = the owner is dead;
 *  - two or more FRESH documents = two services have CRON_ENABLED on.
 *
 * Old documents from retired services linger harmlessly: the watchdog filters
 * by beat age, and the collection is bounded by the number of services that
 * have ever owned the crons.
 *
 * KNOWN LIMITATION: two replicas of the SAME service share one document, so
 * replica-level duplication is invisible here. That invariant is enforced at
 * the deployment layer instead — numReplicas is pinned to 1 in
 * apps/api/railway.worker.json, and the provisioning checklist registers the
 * worker in scripts/railway-config-drift.mjs, whose always-on contract
 * asserts numReplicas === 1 continuously.
 *
 * No member data ever touches this collection — service names and boot UUIDs
 * only.
 */
@Schema({ timestamps: true, collection: 'scheduler_heartbeats' })
export class SchedulerHeartbeat {
  /**
   * Owner name of the writing service: SCHEDULER_OWNER_NAME, else
   * RAILWAY_SERVICE_NAME (common/platform-identity.ts) — not PII.
   */
  @Prop({ type: String, required: true })
  _id: string;

  /** Per-process boot UUID of the writer, for correlation in alert bodies. */
  @Prop({ type: String, required: true })
  owner_token: string;

  /** Refreshed on every beat; the watchdog's staleness/liveness signal. */
  @Prop({ type: Date, required: true })
  beat_at: Date;

  /** When the current writer process booted. */
  @Prop({ type: Date, required: true })
  boot_at: Date;
}

export const SchedulerHeartbeatSchema =
  SchemaFactory.createForClass(SchedulerHeartbeat);
