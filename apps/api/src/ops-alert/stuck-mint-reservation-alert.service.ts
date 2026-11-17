import { Injectable, Logger } from '@nestjs/common';

import {
  AlertSweepsPort,
  type StuckMintReservation,
} from './alert-sweeps.port';
import { digestOf } from './occurrence-digest';
import { OpsAlertService } from './ops-alert.service';

/** Wait this long past lease expiry before calling a reservation stuck. */
export const STUCK_RESERVATION_GRACE_MS = 15 * 60 * 1000;
/** Hard ceiling on rows stamped per pass, so one alert cannot become a huge update. */
const MAX_BATCH = 200;
/** Brands listed inline before the alert switches to "…and N more". */
const MAX_NAMED = 25;

/**
 * How many distinct PEOPLE are waiting, which is not the row count: one member
 * blocked on two brands is two rows and one person. A row with no `user_id`
 * counts as its own person rather than collapsing with every other unknown —
 * under-reporting an outage is the worse failure.
 */
function countDistinctUsers(rows: StuckMintReservation[]): number {
  const keys = rows.map((row) =>
    row.user_id ? `u:${String(row.user_id)}` : `r:${String(row._id)}`,
  );
  return new Set(keys).size;
}

/**
 * Brand names for the bullet list.
 *
 * This used to join the raw `offer_id` numbers, so the email listed database
 * keys where the reader expected shops. An id with no catalogue row is labelled
 * rather than dropped: a brand deleted from the catalogue still has members
 * stuck on it, and a silently shorter list contradicts the brand count.
 */
function summariseBrands(
  offerIds: number[],
  namesById: Map<number, string>,
): string {
  const unique = [...new Set(offerIds)];
  const named = unique
    .slice(0, MAX_NAMED)
    .map((id) => namesById.get(id) ?? `Brand #${id}`)
    .join(', ');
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
    private readonly sweeps: AlertSweepsPort,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  /** Catalogue names for exactly the stuck ids — never the whole catalogue. */
  private async brandNames(offerIds: number[]): Promise<Map<number, string>> {
    const unique = [...new Set(offerIds)];
    if (unique.length === 0) return new Map();
    const rows = await this.sweeps.offerNamesForIds(unique);
    const byId = new Map<number, string>();
    for (const row of rows) {
      const name = (row.offer_name_display || row.offer_name || '').trim();
      if (name && !byId.has(row.offer_id)) byId.set(row.offer_id, name);
    }
    return byId;
  }

  async sweepAndAlert(): Promise<{
    alerted: number;
    status: 'sent' | 'skipped' | 'noop' | 'failed';
  }> {
    try {
      const cutoff = new Date(Date.now() - STUCK_RESERVATION_GRACE_MS);
      const rows = await this.sweeps.stuckMintReservations(cutoff, MAX_BATCH);

      if (rows.length === 0) {
        return { alerted: 0, status: 'noop' };
      }

      const ids = rows.map((r) => String(r._id));
      const offerIds = rows.map((r) => r.offer_id);
      const namesById = await this.brandNames(offerIds);
      const result = await this.opsAlerts.dispatch({
        event: 'ops.affiliate.stuck_mint_reservations',
        occurrenceId: digestOf(ids),
        // `user_id` is READ to count distinct people and never travels into the
        // vars — PDPA: an ops alert carries counts and brand names, never a
        // member identifier. `stuck-mint-reservation-alert.service.spec.ts`
        // fences that.
        vars: {
          count: String(countDistinctUsers(rows)),
          brands: String(new Set(offerIds).size),
          items: summariseBrands(offerIds, namesById),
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

      await this.sweeps.stampReservationsAlerted(
        rows.map((r) => r._id),
        new Date(),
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
