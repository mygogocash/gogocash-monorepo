import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Collection } from 'mongoose';
import { Model } from 'mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import type { AppendActivityInput } from 'src/admin/activity/admin-activity.service';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import {
  AFFILIATE_MINT_RESERVATION_COLLECTION,
  type AffiliateMintReservation,
} from 'src/involve/schemas/affiliate-mint-reservation.schema';
import { STUCK_RESERVATION_GRACE_MS } from 'src/ops-alert/stuck-mint-reservation-alert.service';

export type ClearRefusal =
  | 'not_stuck'
  | 'provider_status_code_present'
  | 'deeplink_exists'
  | 'not_found';

export interface StuckReservationRow {
  reservation_id: string;
  user_id: string;
  offer_id: number;
  merchant_id: number;
  lease_expires_at: string;
  stuck_for_hours: number;
  provider_status_code: number | null;
  has_deeplink: boolean;
  clearable: boolean;
}

/** Identity of the admin who requested the clear, for the audit trail. */
export interface StuckReservationMutationActor {
  id: string;
  label: string;
}

const CLEAR_ACTION = 'affiliate.stuck_reservation.cleared';
/**
 * Distinct from CLEAR_ACTION on purpose: the money-path audit log has to be able to
 * answer "did a human decide this, or did the sweep?" without inference.
 */
const AUTO_CLEAR_ACTION = 'affiliate.stuck_reservation.auto_cleared';
const AUTO_CLEAR_ACTOR_ID = 'system:stuck-reservation-autoclear';
/**
 * Adoption is a different event from clearing and must be separable in the audit
 * log: one released a reservation, the other recognised a link we already held.
 */
const AUTO_ADOPT_ACTION = 'affiliate.stuck_reservation.auto_adopted';
const CLEAR_ENTITY_TYPE = 'affiliate_mint_reservation';

/**
 * Lists reservations left uncertain by a dead provider call, WITH the evidence
 * that decides whether clearing one is safe, and clears the ones that qualify.
 *
 * The two refusals are the checks that were run by hand during the 2026-08-06
 * incident. Keeping them in code is the point of this service: the safety
 * argument is "no provider answer was recorded AND no link was ever stored,
 * therefore no link reached the member, therefore there is no click to
 * duplicate". If either half is false, that argument collapses.
 */
@Injectable()
export class StuckReservationAdminService {
  constructor(
    @InjectModel(Deeplink.name)
    private readonly deeplinkModel: Model<Deeplink>,
    private readonly adminActivity: AdminActivityService,
  ) {}

  private reservations(): Collection<AffiliateMintReservation> {
    return this.deeplinkModel.db.collection<AffiliateMintReservation>(
      AFFILIATE_MINT_RESERVATION_COLLECTION,
    );
  }

  private async hasDeeplink(
    userId: unknown,
    offerId: number,
  ): Promise<boolean> {
    const count = await this.deeplinkModel.countDocuments({
      user_id: userId,
      offer_id: offerId,
    });
    return count > 0;
  }

  async listStuck(): Promise<StuckReservationRow[]> {
    const cutoff = new Date(Date.now() - STUCK_RESERVATION_GRACE_MS);
    const rows = await this.reservations()
      .find({ status: 'provider_started', lease_expires_at: { $lte: cutoff } })
      .toArray();

    return Promise.all(
      rows.map(async (r) => {
        const code =
          typeof r.provider_status_code === 'number'
            ? r.provider_status_code
            : null;
        const hasDeeplink = await this.hasDeeplink(r.user_id, r.offer_id);
        const lease = new Date(r.lease_expires_at);
        return {
          reservation_id: String(r._id),
          user_id: String(r.user_id),
          offer_id: r.offer_id,
          merchant_id: r.merchant_id,
          lease_expires_at: lease.toISOString(),
          stuck_for_hours:
            Math.round(((Date.now() - lease.getTime()) / 3_600_000) * 10) / 10,
          provider_status_code: code,
          has_deeplink: hasDeeplink,
          clearable: code === null && !hasDeeplink,
        };
      }),
    );
  }

  /**
   * Fails closed on a malformed/missing admin identity rather than letting
   * the write record as an anonymous 'system' actor. This is a money-path
   * mutation; it must not depend on AuthAdminGuard happening to populate
   * `sub` on every token that reaches here (see `BrandService.requireMutationActor`
   * for the same precedent).
   */
  private requireActor(
    actor: StuckReservationMutationActor,
  ): StuckReservationMutationActor {
    const id = actor?.id?.trim();
    if (!id) {
      throw new BadRequestException(
        'An authenticated administrator identity is required to clear a stuck reservation.',
      );
    }
    return { id, label: actor.label?.trim() || id };
  }

  private clearedActivity(
    id: string,
    row: Pick<AffiliateMintReservation, 'offer_id' | 'merchant_id'>,
    actor: StuckReservationMutationActor,
  ): AppendActivityInput {
    return {
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: CLEAR_ACTION,
      entity_type: CLEAR_ENTITY_TYPE,
      entity_id: id,
      summary: `Cleared stuck mint reservation for offer ${row.offer_id} merchant ${row.merchant_id}`,
      metadata: {
        offer_id: row.offer_id,
        merchant_id: row.merchant_id,
      },
    };
  }

  /**
   * A reservation stuck behind a deeplink that ALREADY EXISTS is not a candidate for
   * clearing — it is evidence the provider succeeded and we lost the confirmation.
   *
   * Refusing it, which is what the manual path does, leaves the row fenced forever:
   * production logs showed the same two rows reported "left for review
   * (deeplink_exists, deeplink_exists)" on every 10-minute tick from 20:40 onward,
   * with no possible resolution and a page for a human who cannot help either.
   *
   * Adopting is both cheaper and more honest. `provider_succeeded` is what a stored
   * deeplink evidences, and it costs zero quota because the link the member needs is
   * already in our database — clearing and reminting would spend a unit to obtain a
   * link we are holding.
   */
  private async adoptExistingDeeplink(
    id: string,
    row: Pick<StuckReservationRow, 'offer_id' | 'merchant_id'>,
  ): Promise<void> {
    const session = await this.deeplinkModel.db.startSession();
    try {
      await session.withTransaction(async () => {
        await this.reservations().updateOne(
          { _id: id, status: 'provider_started' },
          {
            $set: { status: 'provider_succeeded', updated_at: new Date() },
            // Same reasoning as the clear path: leaving this stamped makes a row
            // that gets stuck again permanently invisible to the alert sweep.
            $unset: { ops_alerted_at: '' },
          },
          { session },
        );
        await this.adminActivity.appendRequired(
          {
            actor_type: 'system' as const,
            actor_id: AUTO_CLEAR_ACTOR_ID,
            action: AUTO_ADOPT_ACTION,
            entity_type: CLEAR_ENTITY_TYPE,
            entity_id: id,
            summary: `Adopted existing deeplink for stuck reservation on offer ${row.offer_id} merchant ${row.merchant_id}`,
            metadata: {
              merchant_id: row.merchant_id,
              offer_id: row.offer_id,
            },
          },
          session,
        );
      });
    } finally {
      await session.endSession();
    }
  }

  /**
   * Automated recovery, for the fence nothing else resolves.
   *
   * A stuck reservation is deliberate: only 400/404/422/429 are definitive no-mint
   * and reclaimable, so timeouts and 5xx stay `provider_started` because Involve may
   * have minted a link and reclaiming could double-spend the 1,000-unique/30-day
   * budget. The problem was never the fence — it was that the sweep only ALERTED, so
   * an affected member could not earn cashback on that brand until a human clicked a
   * button. That happened twice (2026-08-06 and again the next day), and the first
   * time left no audit trail.
   *
   * Every guard the operator relies on is already in code — the expired-lease cutoff,
   * `provider_status_code_present`, and a stored deeplink — so the button was
   * providing accountability, not safety. This runs the identical guards on a schedule
   * and supplies the accountability itself by recording as `system`.
   *
   * Two outcomes, because the rows are not alike: a row with NO stored link is
   * released, and a row WITH one is adopted (see `adoptExistingDeeplink`).
   *
   * Residual risk on the release path, stated rather than hidden: if Involve minted a
   * link and OUR persist failed, `hasDeeplink` cannot see it, so a reclaim spends one
   * extra unit of the 1,000/30-day budget. That is the price of not leaving a member
   * permanently unable to earn — a trade the founder approved on 2026-08-07.
   */
  async autoClear(): Promise<{
    adopted: number;
    cleared: number;
    refused: Array<{ reservation_id: string; reason: ClearRefusal }>;
  }> {
    const stuck = await this.listStuck();

    // Partitioned BEFORE clearing, because the two groups need opposite actions: a
    // row with a stored link gets adopted, a row without one gets released.
    const adoptable = stuck.filter((row) => row.has_deeplink);
    let adopted = 0;
    for (const row of adoptable) {
      await this.adoptExistingDeeplink(row.reservation_id, row);
      adopted += 1;
    }

    const outcome = await this.clearRows(
      stuck.filter((row) => !row.has_deeplink).map((row) => row.reservation_id),
      (id, row) => ({
        // Honest actor. `clear()` files under actor_type 'admin' and fails closed on
        // a missing identity precisely so an automated write can never be attributed
        // to a human who did not approve it.
        actor_type: 'system' as const,
        actor_id: AUTO_CLEAR_ACTOR_ID,
        action: AUTO_CLEAR_ACTION,
        entity_type: CLEAR_ENTITY_TYPE,
        entity_id: id,
        summary: `Auto-cleared stuck mint reservation for offer ${row.offer_id} merchant ${row.merchant_id}`,
        metadata: {
          merchant_id: row.merchant_id,
          offer_id: row.offer_id,
        },
      }),
    );

    return { adopted, ...outcome };
  }

  async clear(
    ids: string[],
    actor: StuckReservationMutationActor,
  ): Promise<{
    cleared: number;
    refused: Array<{ reservation_id: string; reason: ClearRefusal }>;
  }> {
    const clearingActor = this.requireActor(actor);

    return this.clearRows(ids, (id, row) =>
      this.clearedActivity(id, row, clearingActor),
    );
  }

  /**
   * The guard set, owned once. Both the operator path and the automated path route
   * through here so the checks that decide where real money attributes cannot drift
   * apart — only the audit entry differs.
   */
  private async clearRows(
    ids: string[],
    activityFor: (
      id: string,
      row: Pick<AffiliateMintReservation, 'offer_id' | 'merchant_id'>,
    ) => AppendActivityInput,
  ): Promise<{
    cleared: number;
    refused: Array<{ reservation_id: string; reason: ClearRefusal }>;
  }> {
    // Same cutoff formula as listStuck(). A row can only be genuinely stuck
    // if the provider's lease has actually expired — otherwise the provider
    // call may still be in flight, and flipping it to provider_rejected here
    // would race persistProviderResult's status-fenced update and open the
    // door to a second, real provider mint on retry.
    const cutoff = new Date(Date.now() - STUCK_RESERVATION_GRACE_MS);
    const refused: Array<{ reservation_id: string; reason: ClearRefusal }> = [];
    let cleared = 0;

    for (const id of ids) {
      const row = await this.reservations().findOne({ _id: id });
      if (!row) {
        refused.push({ reservation_id: id, reason: 'not_found' });
        continue;
      }
      const leaseExpired = new Date(row.lease_expires_at) <= cutoff;
      if (row.status !== 'provider_started' || !leaseExpired) {
        refused.push({ reservation_id: id, reason: 'not_stuck' });
        continue;
      }
      if (typeof row.provider_status_code === 'number') {
        refused.push({
          reservation_id: id,
          reason: 'provider_status_code_present',
        });
        continue;
      }
      if (await this.hasDeeplink(row.user_id, row.offer_id)) {
        refused.push({ reservation_id: id, reason: 'deeplink_exists' });
        continue;
      }

      // The manual clearing done during the 2026-08-06 incident left no
      // audit trail. This decides where real money attributes, so the
      // reservation write and its audit entry commit atomically: a failure
      // to record the audit rolls the reservation write back rather than
      // leaving a durably cleared row with no forensic record.
      const session = await this.deeplinkModel.db.startSession();
      try {
        await session.withTransaction(async () => {
          await this.reservations().updateOne(
            { _id: id },
            {
              $set: { status: 'provider_rejected', updated_at: new Date() },
              // Nothing else in the codebase ever unsets this once the sweep
              // stamps it (stuck-mint-reservation-alert.service.ts), and the
              // reservation `_id` is deterministic per
              // (source, user, offer, merchant, destination_hash) — so without
              // this, a member who gets stuck again on the SAME document is
              // permanently invisible to the alert after the first clear.
              // `reclaimProviderRejectedReservation` (involve.service.ts) does
              // not need the same unset: automatic remint off a stuck
              // `provider_started` row is disabled, so the only way a
              // previously-alerted row ever reaches `provider_rejected` is
              // through this clear — by the time a retry runs the reclaim,
              // `ops_alerted_at` is already gone.
              $unset: { ops_alerted_at: '' },
            },
            { session },
          );
          await this.adminActivity.appendRequired(
            activityFor(id, row),
            session,
          );
        });
      } finally {
        await session.endSession();
      }
      cleared += 1;
    }

    return { cleared, refused };
  }
}
