import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';

import { Offer } from 'src/offer/schemas/offer.schema';
import { digestOf } from './occurrence-digest';
import { OpsAlertService } from './ops-alert.service';

/** Hard ceiling on ids stamped per pass, so one alert cannot become a huge update. */
const MAX_BATCH = 200;
/** Offer names listed inline before the alert switches to "…and N more". */
const MAX_NAMED = 25;

interface PendingOfferRow {
  _id: Types.ObjectId;
  offer_name?: string;
  offer_name_display?: string;
}

/**
 * Announces offers that a catalogue sync left in `pending_review`, one batched
 * email per sync run rather than one per offer.
 *
 * Why a sweep and not a return value from the sync: both providers upsert with
 * `updateOne(..., { $setOnInsert: { status } }, { upsert: true })` and return only
 * an aggregate count, so which rows were genuinely inserted is discarded at the
 * write site. Threading `upsertedId` back out would touch the provider port, all
 * three providers, the shared util and both callers — and would still lose the
 * case where a run dies between the insert and the send.
 *
 * Sweeping `{ status: 'pending_review', ops_alerted_at: { $exists: false } }`
 * instead is provider-agnostic (it covers Involve, Optimise, AccessTrade and
 * anything added later with no port change) and self-healing: because the stamp
 * is written only AFTER a successful send, a crashed run is simply picked up on
 * the next pass.
 */
@Injectable()
export class OfferPendingReviewAlertService {
  private readonly logger = new Logger(OfferPendingReviewAlertService.name);

  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  /**
   * Send one alert for every not-yet-announced pending-review offer, then stamp
   * them. Never throws: a mail failure must not be mistaken for a sync failure.
   */
  async sweepAndAlert(): Promise<{
    alerted: number;
    status: 'sent' | 'skipped' | 'noop' | 'failed';
  }> {
    try {
      const rows = (await this.offerModel
        .find({
          status: 'pending_review',
          ops_alerted_at: mongoose.trusted({ $exists: false }),
        })
        .select({ _id: 1, offer_name: 1, offer_name_display: 1 })
        .sort({ createdAt: -1 })
        .limit(MAX_BATCH)
        .lean()) as unknown as PendingOfferRow[];

      if (rows.length === 0) {
        // No email and no ledger row: an empty sweep is the normal case on most
        // cron passes and must be free.
        return { alerted: 0, status: 'noop' };
      }

      const ids = rows.map((row) => String(row._id));
      const names = rows
        .map((row) => (row.offer_name_display || row.offer_name || '').trim())
        .filter((name) => name.length > 0);

      const result = await this.opsAlerts.dispatch({
        event: 'ops.offers.pending_review_batch',
        // Content-addressed: an identical retry is `skipped_duplicate`, while a
        // genuinely different set of offers is a different occurrence. A
        // timestamp or run counter would either re-alert or suppress wrongly.
        occurrenceId: digestOf(ids),
        vars: {
          count: String(rows.length),
          items: summariseNames(names),
          reference: digestOf(ids),
        },
        batchSize: rows.length,
      });

      // Only 'sent' and 'skipped_duplicate' mean the batch was actually
      // announced (a duplicate proves an earlier attempt already claimed this
      // exact set). Anything else — including 'skipped_not_configured', where
      // no email was ever sent because OPS_ALERT_EMAIL is unset or invalid —
      // must leave the rows unstamped so the next pass retries them. Stamping
      // here would permanently hide these offers the moment the mailbox is
      // fixed.
      const wasAnnounced =
        result.status === 'sent' || result.status === 'skipped_duplicate';

      if (!wasAnnounced) {
        if (result.status === 'skipped_not_configured') {
          this.logger.warn(
            `Ops alert for ${rows.length} pending-review offer(s) skipped: OPS_ALERT_EMAIL is not configured. Leaving them unstamped for retry.`,
          );
        } else {
          this.logger.error(
            `Ops alert for ${rows.length} pending-review offer(s) failed; leaving them unstamped for retry.`,
          );
        }
        return { alerted: 0, status: 'failed' };
      }

      await this.offerModel.updateMany(
        { _id: mongoose.trusted({ $in: rows.map((row) => row._id) }) },
        { $set: { ops_alerted_at: new Date() } },
      );

      if (rows.length === MAX_BATCH) {
        // Never let a cap look like a complete picture.
        this.logger.warn(
          `Pending-review alert hit the ${MAX_BATCH}-offer cap; remaining offers will be announced on the next sync.`,
        );
      }

      return {
        alerted: rows.length,
        status: result.status === 'sent' ? 'sent' : 'skipped',
      };
    } catch (error) {
      this.logger.error(
        'Pending-review ops alert sweep failed.',
        error instanceof Error ? error.stack : String(error),
      );
      return { alerted: 0, status: 'failed' };
    }
  }
}

/** First `MAX_NAMED` names, with an explicit remainder rather than silent truncation. */
function summariseNames(names: readonly string[]): string {
  if (names.length === 0) return '';
  const shown = names.slice(0, MAX_NAMED).join(', ');
  const remaining = names.length - MAX_NAMED;
  return remaining > 0 ? `${shown} …and ${remaining} more` : shown;
}
