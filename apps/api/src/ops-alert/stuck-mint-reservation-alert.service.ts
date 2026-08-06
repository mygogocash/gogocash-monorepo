import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Collection } from 'mongoose';
import { Model } from 'mongoose';

import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import {
  AFFILIATE_MINT_RESERVATION_COLLECTION,
  type AffiliateMintReservation,
} from 'src/involve/schemas/affiliate-mint-reservation.schema';
import { OpsAlertService } from './ops-alert.service';

/** Wait this long past lease expiry before calling a reservation stuck. */
export const STUCK_RESERVATION_GRACE_MS = 15 * 60 * 1000;
/** Hard ceiling on rows stamped per pass, so one alert cannot become a huge update. */
const MAX_BATCH = 200;
/** Offer ids listed inline before the alert switches to "…and N more". */
const MAX_NAMED = 25;

interface StuckRow {
  _id: string;
  offer_id: number;
  merchant_id: number;
  lease_expires_at: Date;
}

function digestOf(ids: string[]): string {
  return createHash('sha256')
    .update(ids.slice().sort().join('|'))
    .digest('hex')
    .slice(0, 16);
}

function summariseOffers(offerIds: number[]): string {
  const unique = [...new Set(offerIds)];
  const named = unique.slice(0, MAX_NAMED).join(', ');
  const rest = unique.length - MAX_NAMED;
  return rest > 0 ? `${named} …and ${rest} more` : named;
}

/**
 * Announces mint reservations left uncertain by a provider call that started and
 * never reported back. Those members are permanently blocked on that brand until
 * a human clears the row, and nothing else surfaces them.
 *
 * Deliberately a cron sweep rather than a hook on the mint failure path: the
 * process that would have raised it is exactly the one that died. Also
 * deliberately NOT attached to a sync run — the sibling pending-review alert is
 * called from affiliate-sync.util.ts and that sync has never run in production,
 * so it has almost certainly never fired.
 */
@Injectable()
export class StuckMintReservationAlertService {
  private readonly logger = new Logger(StuckMintReservationAlertService.name);

  constructor(
    @InjectModel(Deeplink.name)
    private readonly deeplinkModel: Model<Deeplink>,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  private reservations(): Collection<AffiliateMintReservation> {
    return this.deeplinkModel.db.collection<AffiliateMintReservation>(
      AFFILIATE_MINT_RESERVATION_COLLECTION,
    );
  }

  async sweepAndAlert(): Promise<{
    alerted: number;
    status: 'sent' | 'skipped' | 'noop' | 'failed';
  }> {
    try {
      const cutoff = new Date(Date.now() - STUCK_RESERVATION_GRACE_MS);
      const rows = (await this.reservations()
        .find({
          status: 'provider_started',
          lease_expires_at: { $lte: cutoff },
          ops_alerted_at: { $exists: false },
        })
        .project({ _id: 1, offer_id: 1, merchant_id: 1, lease_expires_at: 1 })
        .sort({ lease_expires_at: 1 })
        .limit(MAX_BATCH)
        .toArray()) as unknown as StuckRow[];

      if (rows.length === 0) {
        return { alerted: 0, status: 'noop' };
      }

      const ids = rows.map((r) => String(r._id));
      const result = await this.opsAlerts.dispatch({
        event: 'ops.affiliate.stuck_mint_reservations',
        occurrenceId: digestOf(ids),
        vars: {
          count: String(rows.length),
          items: summariseOffers(rows.map((r) => r.offer_id)),
          reference: digestOf(ids),
        },
        batchSize: rows.length,
      });

      // Only 'sent' and 'skipped_duplicate' mean the batch was actually
      // announced (a duplicate proves an earlier attempt already claimed this
      // exact set). Anything else — including 'skipped_not_configured', where
      // no email was ever sent because OPS_ALERT_EMAIL is unset or invalid —
      // must leave the rows unstamped so the next pass retries them. Stamping
      // here would permanently hide members the moment the mailbox is fixed.
      const wasAnnounced =
        result.status === 'sent' || result.status === 'skipped_duplicate';

      if (!wasAnnounced) {
        if (result.status === 'skipped_not_configured') {
          this.logger.warn(
            `Ops alert for ${rows.length} stuck reservation(s) skipped: OPS_ALERT_EMAIL is not configured. Leaving them unstamped for retry.`,
          );
        } else {
          this.logger.error(
            `Ops alert for ${rows.length} stuck reservation(s) failed; leaving them unstamped for retry.`,
          );
        }
        return { alerted: 0, status: 'failed' };
      }

      await this.reservations().updateMany(
        { _id: { $in: rows.map((r) => r._id) } },
        { $set: { ops_alerted_at: new Date() } },
      );

      if (rows.length === MAX_BATCH) {
        this.logger.warn(
          `Stuck-reservation alert hit the ${MAX_BATCH}-row cap; the rest will be announced next pass.`,
        );
      }

      return {
        alerted: rows.length,
        status: result.status === 'sent' ? 'sent' : 'skipped',
      };
    } catch (error) {
      this.logger.error(
        'Stuck-reservation ops alert sweep failed.',
        error instanceof Error ? error.stack : String(error),
      );
      return { alerted: 0, status: 'failed' };
    }
  }
}
