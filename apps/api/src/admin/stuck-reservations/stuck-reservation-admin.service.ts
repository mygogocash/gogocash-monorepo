import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash } from 'node:crypto';
import type { ClientSession, Collection } from 'mongoose';
import { Model } from 'mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import type { AppendActivityInput } from 'src/admin/activity/admin-activity.service';
import { isTrustedInvolveTrackingLink } from 'src/affiliate/tracking-link-authority';
import { currentWriteFence } from 'src/common/scheduler-lock/scheduler-fence';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import {
  AFFILIATE_MINT_RESERVATION_COLLECTION,
  type AffiliateMintReservation,
} from 'src/involve/schemas/affiliate-mint-reservation.schema';
import { STUCK_RESERVATION_GRACE_MS } from 'src/ops-alert/stuck-mint-reservation-alert.service';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';

export type ClearRefusal =
  | 'not_stuck'
  | 'provider_status_code_present'
  | 'deeplink_exists'
  | 'deeplink_review_required'
  | 'auto_adoption_not_proven'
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
  deeplink_evidence: 'missing' | 'exact_trusted' | 'review_required';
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
const AUTO_CLEAR_ACTOR_ID = 'system:stuck-reservation-autoclear';
/**
 * Adoption is a different event from clearing and must be separable in the audit
 * log: one released a reservation, the other recognised a link we already held.
 */
const AUTO_ADOPT_ACTION = 'affiliate.stuck_reservation.auto_adopted';
const CLEAR_ENTITY_TYPE = 'affiliate_mint_reservation';
const GENERAL_DESTINATION_SENTINEL =
  'gogocash:affiliate:general-destination:v1';

type CachedDeeplinkEvidence =
  | { kind: 'missing' }
  | { kind: 'review_required'; hasCandidate: boolean }
  | { kind: 'adoptable'; trackedDeeplink: string };

/**
 * Lists reservations left uncertain by a dead provider call, WITH the evidence
 * that decides whether one exact cached result can be adopted. Automatic recovery
 * never releases an unproven row; authenticated manual clear remains separate.
 *
 * The two manual-clear refusals are the checks that were run by hand during the
 * 2026-08-06 incident. The automatic path is deliberately stricter: only one
 * exact, canonical, trusted cache row can move provider state.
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

  private canonicalHttpUrl(value: unknown, allowEmpty = false): string | null {
    if (allowEmpty && value === '') return '';
    const safe = safeTrackingUrlOrNull(value);
    if (!safe) return null;
    const canonical = new URL(safe).toString();
    return canonical === safe ? canonical : null;
  }

  private destinationHash(destination: string): string {
    return createHash('sha256')
      .update(destination || GENERAL_DESTINATION_SENTINEL, 'utf8')
      .digest('hex');
  }

  private providerStatusFence(row: AffiliateMintReservation) {
    return Object.prototype.hasOwnProperty.call(row, 'provider_status_code')
      ? { provider_status_code: row.provider_status_code }
      : { provider_status_code: { $exists: false } };
  }

  /**
   * Field presence is the safety signal here, not URL validity. A provider
   * result may already have been persisted on the reservation even when the
   * cache write was lost (or the stored value is malformed). Releasing that
   * row would make a later retry eligible to mint a second paid link.
   */
  private hasReservationTrackedDeeplink(
    row: AffiliateMintReservation,
  ): boolean {
    return Object.prototype.hasOwnProperty.call(row, 'tracked_deeplink');
  }

  /**
   * Finds adoption evidence by the full bounded identity, then re-checks the
   * unbounded canonical URL and tracked link. Reading at most two rows makes a
   * missing/altered unique index fail closed instead of selecting an arbitrary
   * duplicate.
   */
  private async cachedDeeplinkEvidence(
    row: AffiliateMintReservation,
    session?: ClientSession,
  ): Promise<CachedDeeplinkEvidence> {
    const destination = this.canonicalHttpUrl(row.destination_url, true);
    if (
      row.source !== 'involve' ||
      !row.user_id ||
      !Number.isFinite(row.offer_id) ||
      !Number.isFinite(row.merchant_id) ||
      typeof row.destination_hash !== 'string' ||
      destination === null ||
      row.destination_hash !== this.destinationHash(destination)
    ) {
      return { kind: 'review_required', hasCandidate: false };
    }

    const candidates = await this.deeplinkModel.collection
      .find(
        {
          source: row.source,
          user_id: row.user_id,
          offer_id: row.offer_id,
          merchant_id: row.merchant_id,
          destination_hash: row.destination_hash,
        },
        { session },
      )
      .limit(2)
      .toArray();
    if (candidates.length === 0) return { kind: 'missing' };
    if (candidates.length !== 1) {
      return { kind: 'review_required', hasCandidate: true };
    }

    const [candidate] = candidates;
    const trackedDeeplink = this.canonicalHttpUrl(candidate.deeplink);
    if (
      candidate.source !== row.source ||
      String(candidate.user_id) !== String(row.user_id) ||
      candidate.offer_id !== row.offer_id ||
      candidate.merchant_id !== row.merchant_id ||
      candidate.destination_hash !== row.destination_hash ||
      candidate.destination_url !== destination ||
      !trackedDeeplink ||
      !isTrustedInvolveTrackingLink(trackedDeeplink)
    ) {
      return { kind: 'review_required', hasCandidate: true };
    }
    return { kind: 'adoptable', trackedDeeplink };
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
        const reservationHasTrackedDeeplink =
          this.hasReservationTrackedDeeplink(r);
        const evidence: CachedDeeplinkEvidence = reservationHasTrackedDeeplink
          ? { kind: 'review_required', hasCandidate: true }
          : await this.cachedDeeplinkEvidence(r);
        const hasDeeplink =
          reservationHasTrackedDeeplink ||
          evidence.kind === 'adoptable' ||
          (evidence.kind === 'review_required' && evidence.hasCandidate);
        const deeplinkEvidence =
          evidence.kind === 'adoptable'
            ? 'exact_trusted'
            : evidence.kind === 'review_required'
              ? 'review_required'
              : 'missing';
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
          deeplink_evidence: deeplinkEvidence,
          clearable: code === null && evidence.kind === 'missing',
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
  private async adoptExistingDeeplink(id: string): Promise<boolean> {
    const session = await this.deeplinkModel.db.startSession();
    let adopted = false;
    try {
      await session.withTransaction(async () => {
        // The first write (#6358 Part 2): inside the cron's run, refuses with
        // WriteFenceLostError when the scheduler lock changed hands since the
        // run started, so this row commits nothing. Null outside a fenced run.
        await currentWriteFence()?.assertInSession(session);
        const cutoff = new Date(Date.now() - STUCK_RESERVATION_GRACE_MS);
        const row = await this.reservations().findOne(
          {
            _id: id,
            status: 'provider_started',
            lease_expires_at: { $lte: cutoff },
          },
          { session },
        );
        if (
          !row ||
          typeof row.provider_status_code === 'number' ||
          this.hasReservationTrackedDeeplink(row)
        )
          return;
        const evidence = await this.cachedDeeplinkEvidence(row, session);
        if (evidence.kind !== 'adoptable') return;

        const now = new Date();
        const result = await this.reservations().updateOne(
          {
            _id: id,
            status: 'provider_started',
            source: row.source,
            user_id: row.user_id,
            offer_id: row.offer_id,
            merchant_id: row.merchant_id,
            destination_hash: row.destination_hash,
            destination_url: row.destination_url,
            lease_expires_at: { $lte: cutoff },
            ...this.providerStatusFence(row),
            tracked_deeplink: { $exists: false },
          },
          {
            $set: {
              status: 'provider_succeeded',
              tracked_deeplink: evidence.trackedDeeplink,
              provider_succeeded_at: now,
              updated_at: now,
            },
            // Same reasoning as the clear path: leaving this stamped makes a row
            // that gets stuck again permanently invisible to the alert sweep.
            $unset: { ops_alerted_at: '' },
          },
          { session },
        );
        if (result.matchedCount !== 1 || result.modifiedCount !== 1) return;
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
        adopted = true;
      });
    } finally {
      await session.endSession();
    }
    return adopted;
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
   * Automatic recovery now has one outcome only: adopt one exact trustworthy cache
   * row. Missing, non-exact, ambiguous, or malformed evidence stays fenced for an
   * authenticated operator. The manual clear path remains available after review.
   *
   * A refused write fence (`WriteFenceLostError`, only inside the cron's run) is
   * not caught here: it ends the loop, and the cron logs it.
   */
  async autoClear(): Promise<{
    adopted: number;
    cleared: number;
    refused: Array<{ reservation_id: string; reason: ClearRefusal }>;
  }> {
    const stuck = await this.listStuck();

    let adopted = 0;
    const refused: Array<{ reservation_id: string; reason: ClearRefusal }> = [];
    for (const row of stuck) {
      if (await this.adoptExistingDeeplink(row.reservation_id)) adopted += 1;
      else {
        refused.push({
          reservation_id: row.reservation_id,
          reason: 'auto_adoption_not_proven',
        });
      }
    }
    return { adopted, cleared: 0, refused };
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
   * The guard set of the admin's manual clear. The automated path no longer routes
   * here (it only adopts, above). It carries no write fence (#6358 Part 2): an
   * operator's clear does not depend on which process holds the scheduler lock.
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
      if (this.hasReservationTrackedDeeplink(row)) {
        refused.push({
          reservation_id: id,
          reason: 'deeplink_review_required',
        });
        continue;
      }
      // The manual clearing done during the 2026-08-06 incident left no
      // audit trail. This decides where real money attributes, so the
      // reservation write and its audit entry commit atomically: a failure
      // to record the audit rolls the reservation write back rather than
      // leaving a durably cleared row with no forensic record.
      const session = await this.deeplinkModel.db.startSession();
      let transactionRefusal: ClearRefusal | null = null;
      try {
        await session.withTransaction(async () => {
          const current = await this.reservations().findOne(
            {
              _id: id,
              status: 'provider_started',
              source: row.source,
              user_id: row.user_id,
              offer_id: row.offer_id,
              merchant_id: row.merchant_id,
              destination_hash: row.destination_hash,
              destination_url: row.destination_url,
              lease_expires_at: row.lease_expires_at,
              ...this.providerStatusFence(row),
              tracked_deeplink: { $exists: false },
            },
            { session },
          );
          if (!current) {
            transactionRefusal = 'not_stuck';
            return;
          }
          // Read cache evidence in the same transaction as the clear so a newly
          // inserted exact link cannot land between the safety check and release.
          // Truly unrelated bounded identities remain invisible. One exact trusted
          // row refuses as already issued; ambiguous/malformed exact-key evidence
          // refuses with its own explicit manual-review reason.
          const evidence = await this.cachedDeeplinkEvidence(current, session);
          if (evidence.kind === 'adoptable') {
            transactionRefusal = 'deeplink_exists';
            return;
          }
          if (evidence.kind === 'review_required') {
            transactionRefusal = 'deeplink_review_required';
            return;
          }
          const result = await this.reservations().updateOne(
            {
              _id: id,
              status: 'provider_started',
              source: row.source,
              user_id: row.user_id,
              offer_id: row.offer_id,
              merchant_id: row.merchant_id,
              destination_hash: row.destination_hash,
              destination_url: row.destination_url,
              lease_expires_at: row.lease_expires_at,
              ...this.providerStatusFence(row),
              tracked_deeplink: { $exists: false },
            },
            {
              $set: { status: 'provider_rejected', updated_at: new Date() },
              // Nothing else in the codebase ever unsets this once the sweep
              // stamps it (stuck-mint-reservation-alert.service.ts), and the
              // reservation `_id` is deterministic per
              // (source, user, offer, merchant, destination_hash) — so without
              // this, a member who gets stuck again on the SAME document is
              // permanently invisible to the alert after the first clear.
              // `reclaimProviderRejectedReservation` (involve.service.ts) does
              // not need the same unset: a retry that thaws `provider_started`
              // (#2161) or reclaims `provider_rejected` already drops
              // `ops_alerted_at` on the reservation write. This clear is the
              // operator path that also reaches `provider_rejected`.
              $unset: { ops_alerted_at: '' },
            },
            { session },
          );
          if (result.matchedCount !== 1 || result.modifiedCount !== 1) {
            throw new Error('Stuck reservation clear lost its identity fence');
          }
          await this.adminActivity.appendRequired(
            activityFor(id, current),
            session,
          );
        });
      } finally {
        await session.endSession();
      }
      if (transactionRefusal) {
        refused.push({ reservation_id: id, reason: transactionRefusal });
        continue;
      }
      cleared += 1;
    }

    return { cleared, refused };
  }
}
