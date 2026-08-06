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

  async clear(
    ids: string[],
    actor: StuckReservationMutationActor,
  ): Promise<{
    cleared: number;
    refused: Array<{ reservation_id: string; reason: ClearRefusal }>;
  }> {
    const clearingActor = this.requireActor(actor);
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
            this.clearedActivity(id, row, clearingActor),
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
