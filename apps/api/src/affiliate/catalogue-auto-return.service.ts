import { HttpException, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AFFILIATE_MEMBER_TAG_UNAVAILABLE_CODE,
  goLiveLinkCanCarryMemberTag,
} from 'src/affiliate/member-tag';
import {
  BRAND_MINT_CIRCUIT_COOLDOWN_MS,
  BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD,
  brandMintCircuitState,
} from 'src/involve/brand-mint-circuit';
import { appliedByFields } from 'src/involve/involve-tracking-liveness-persist';
import { isTrackingLivenessProbesEnabled } from 'src/involve/involve-tracking-liveness-gate';
import {
  mapPool,
  probeInvolveTrackingHop,
  trackingHopPersistFields,
  TRACKING_HOP_PROBE_CONCURRENCY,
  type InvolveTrackingHopObservation,
} from 'src/involve/involve-tracking-hop';
import {
  CASHBACK_ALLOWED_CLAUSE,
  CASHBACK_ALLOWED_UNANSWERED,
} from 'src/offer/cashback-allowed';
import { hasMemberRate, MEMBER_RATE_MISSING } from 'src/offer/member-rate-rule';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';
import {
  Offer,
  type PartnerHiddenReason,
} from 'src/offer/schemas/offer.schema';
import { probeOptimiseTrackingHop } from 'src/optimise/optimise-tracking-hop';
import { dispatchCatalogueVisibilityAlert } from 'src/ops-alert/catalogue-visibility-alert';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { ProgrammeRulesService } from 'src/programme-rules/programme-rules.service';

import {
  auditCatalogueVisibility,
  AUTO_RETURN_HIDDEN_REASONS,
  catalogueRowName,
  PARTNER_HIDDEN_CLEARED,
  type CatalogueActor,
  type CatalogueVisibilityRow,
} from './catalogue-visibility';

/** Networks whose catalogue sync can bring a hidden programme back. */
export type AutoReturnNetwork = 'involve' | 'optimise';

/**
 * #3112 S2 switch for the auto-return WRITE. Fail-closed like
 * `MULTI_LINK_RATE_REFRESH_ENABLED`: only the literal `1` turns it on. Off, the
 * run is report-only: it checks every candidate and logs what it would bring
 * back, and changes nothing. Read on every run.
 */
const CATALOGUE_AUTO_RETURN_ENABLED_ENV = 'CATALOGUE_AUTO_RETURN_ENABLED';

export function isCatalogueAutoReturnEnabled(
  raw: string | undefined = process.env[CATALOGUE_AUTO_RETURN_ENABLED_ENV],
): boolean {
  return raw === '1';
}

/** Link checks per run. Hidden programmes past this wait for the next run. */
export const AUTO_RETURN_MAX_PER_RUN = 200;

function autoReturnActor(network: AutoReturnNetwork): CatalogueActor {
  return {
    type: 'system',
    id: `catalogue-auto-return:${network}`,
    label: 'Catalogue auto-return',
  };
}

export type AutoReturnReport = {
  enabled: boolean;
  candidates: number;
  returned: string[];
  wouldReturn: string[];
  /**
   * Listed again but kept hidden this run, and why: `link_unsafe`,
   * `link_not_shop`, `link_check_off`, `changed_meanwhile`, `circuit_open`,
   * `write_failed`, or the go-live gate's own code
   * (`CASHBACK_ALLOWED_UNANSWERED`, `MEMBER_RATE_MISSING`,
   * `PROGRAMME_RULES_MISSING`, `PROGRAMME_RULES_PROHIBIT_CASHBACK`,
   * `PROGRAMME_RULES_UNREADABLE`, `AFFILIATE_MEMBER_TAG_UNAVAILABLE`).
   */
  kept: { offerId: string; why: string }[];
  /** The `returned` ids that passed only on the was-live tolerance (#4108 N1). */
  returnedUnreviewed: string[];
};

type Candidate = {
  _id: Types.ObjectId;
  source?: string | null;
  offer_id?: number;
  offer_name?: string;
  offer_name_display?: string;
  tracking_link?: string;
  cashback_allowed?: boolean | null;
  commission_store?: unknown;
  product_type?: unknown;
  partner_hidden_reason?: PartnerHiddenReason | null;
  partner_hidden_was_live?: boolean | null;
  consecutive_mint_failures?: number | null;
  mint_circuit_last_failure_at?: Date | null;
};

/**
 * Involve and Optimise hop observations share the persist shape. Optimise never
 * sets a remap class; its `merchant` / `unknown` values are Involve-compatible.
 */
type TrackingHopObservation = InvolveTrackingHopObservation;

function liveRowFilter(network: AutoReturnNetwork) {
  return {
    source:
      network === 'involve'
        ? mongoose.trusted({ $in: ['involve', null] })
        : 'optimise',
    disabled: mongoose.trusted({ $ne: true }),
    status: mongoose.trusted({ $nin: ['pending_review', 'rejected'] }),
    ...CASHBACK_ALLOWED_CLAUSE,
  };
}

/**
 * Involve can also return a closed mint-circuit hide. Optimise has no mint
 * circuit, so only the partner-list / pause reasons apply there.
 */
function returnableReasons(
  network: AutoReturnNetwork,
): readonly PartnerHiddenReason[] {
  return network === 'involve'
    ? [...AUTO_RETURN_HIDDEN_REASONS, 'mint_failures']
    : AUTO_RETURN_HIDDEN_REASONS;
}

async function probeTrackingHop(
  network: AutoReturnNetwork,
  url: string,
): Promise<TrackingHopObservation> {
  if (network === 'involve') return probeInvolveTrackingHop(url);
  // Optimise's merchant/unknown map onto the Involve persist enum; remap ids
  // stay null.
  const hop = await probeOptimiseTrackingHop(url);
  return {
    class: hop.class === 'merchant' ? 'merchant' : 'unknown',
    status: hop.status,
    host: hop.host,
    error: hop.error,
    remap_previous_offer_id: null,
    remap_next_offer_id: null,
  };
}

/**
 * The mint circuit's hide may be undone only while the circuit is not open:
 * fewer failures than the threshold (a missing count is none), or half-open,
 * with the cooldown passed since the last failure. The Mongo twin of
 * `brandMintCircuitState`; keep the two in step.
 */
function mintCircuitNotOpen(now: Date) {
  return {
    $or: [
      {
        consecutive_mint_failures: mongoose.trusted({
          $lt: BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD,
        }),
      },
      { consecutive_mint_failures: null },
      {
        mint_circuit_last_failure_at: mongoose.trusted({
          $lte: new Date(now.getTime() - BRAND_MINT_CIRCUIT_COOLDOWN_MS),
        }),
      },
    ],
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function feedOfferIds(rows: readonly Record<string, unknown>[]): number[] {
  const ids = new Set<number>();
  for (const row of rows) {
    const id = Number(row?.offer_id);
    if (Number.isSafeInteger(id) && id > 0) ids.add(id);
  }
  return [...ids];
}

/**
 * #3112 S2: "bring it back automatically when the partner lists it again and
 * its link opens the shop; send the "returned" email" (owner decision,
 * 2 Oct 2026).
 *
 * Runs after each Involve catalogue sync with that sync's list. A programme
 * comes back only when ALL of these hold:
 *  - it is on and approved (the admin's Live switch was never turned off),
 *    cashback is allowed, and it is hidden with a saved reason the auto-return
 *    can bring back: `partner_dropped` or `link_paused` (`AUTO_RETURN_HIDDEN_REASONS`),
 *    or a mint-circuit hide (`mint_failures`). Its mint circuit must not be
 *    open, whatever the reason (#4108). A hide from before #3112 with no saved
 *    reason, an admin's PATCH hide (which saves none), and anything an admin
 *    switched off, never come back here;
 *  - the partner's list has it again (its catalogue id or its relinked live id);
 *  - its own tracking link, probed now, reaches the shop (`merchant`), the same
 *    check the admin Unhide button makes;
 *  - it passes today's go-live gates: "Partner allows cashback" answered
 *    (#3737; a legacy row with no answer at all counts as allowed, as it does
 *    for serving), a member rate (#3810), and the programme rules gate (#3829).
 *    A programme that fails one stays hidden and is logged with the gate's code.
 *    For a hide recorded from this release, a programme that was customer-live
 *    before its hide skips only an unanswered cashback question and a missing
 *    rules record (#4108 N1); see `goLiveBlock`. A hide from before it keeps
 *    every check.
 *
 * Only `partner_availability` and the saved reason change. Rates, payouts,
 * `disabled` and `status` are never written. Off by default
 * (`CATALOGUE_AUTO_RETURN_ENABLED`): report-only until switched on. Never
 * throws, so a failure cannot turn a good sync into a failed one.
 */
@Injectable()
export class CatalogueAutoReturnService {
  private readonly logger = new Logger(CatalogueAutoReturnService.name);

  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    private readonly programmeRules: ProgrammeRulesService,
    @Optional() private readonly adminActivity?: AdminActivityService,
    @Optional() private readonly opsAlerts?: OpsAlertService,
  ) {}

  async returnRelistedInvolve(
    feedRows: readonly Record<string, unknown>[],
    now: Date = new Date(),
  ): Promise<AutoReturnReport> {
    return this.returnRelisted('involve', feedRows, now);
  }

  /**
   * #3112: same auto-return as Involve, for Optimise. Uses the Optimise link
   * probe (redirect leaves Optimise hosts → shop). Optimise has no mint
   * circuit, so only `partner_dropped` / `link_paused` come back. Report-only
   * until `CATALOGUE_AUTO_RETURN_ENABLED=1`. Never throws.
   */
  async returnRelistedOptimise(
    feedRows: readonly Record<string, unknown>[],
    now: Date = new Date(),
  ): Promise<AutoReturnReport> {
    return this.returnRelisted('optimise', feedRows, now);
  }

  private async returnRelisted(
    network: AutoReturnNetwork,
    feedRows: readonly Record<string, unknown>[],
    now: Date,
  ): Promise<AutoReturnReport> {
    const enabled = isCatalogueAutoReturnEnabled();
    const report: AutoReturnReport = {
      enabled,
      candidates: 0,
      returned: [],
      wouldReturn: [],
      kept: [],
      returnedUnreviewed: [],
    };
    try {
      await this.run(network, feedRows, now, report);
    } catch (error) {
      this.logger.error(
        `Catalogue auto-return (${network}) failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    return report;
  }

  private async run(
    network: AutoReturnNetwork,
    feedRows: readonly Record<string, unknown>[],
    now: Date,
    report: AutoReturnReport,
  ): Promise<void> {
    const ids = feedOfferIds(feedRows);
    if (ids.length === 0) return;
    const actor = autoReturnActor(network);
    const liveRow = liveRowFilter(network);
    const reasons = returnableReasons(network);
    const andClauses: Record<string, unknown>[] = [
      {
        $or: [
          { offer_id: mongoose.trusted({ $in: ids }) },
          { provider_offer_id: mongoose.trusted({ $in: ids }) },
        ],
      },
      { partner_hidden_reason: mongoose.trusted({ $in: [...reasons] }) },
    ];
    // Involve only: a mint-circuit hide waits for the circuit to close.
    if (network === 'involve') {
      andClauses.push(mintCircuitNotOpen(now));
    }
    const filter = {
      ...liveRow,
      partner_availability: 'unavailable',
      tracking_link: mongoose.trusted({ $type: 'string' }),
      $and: andClauses,
    };
    const selected = (await this.offerModel
      .find(filter as never)
      .select(
        '_id source offer_id offer_name offer_name_display tracking_link cashback_allowed commission_store product_type partner_hidden_reason partner_hidden_was_live consecutive_mint_failures mint_circuit_last_failure_at',
      )
      // Oldest hop probe first, missing first, before the limit: a row kept
      // every run cannot starve the rest of the list.
      .sort({ tracking_hop_probed_at: 1, _id: 1 })
      .limit(AUTO_RETURN_MAX_PER_RUN)
      .lean()
      .exec()) as unknown as Candidate[];
    report.candidates = selected.length;
    if (selected.length === 0) return;
    // Involve only: the query already leaves out an open circuit. The same rule
    // is applied again in memory, so a query that drifts from
    // brandMintCircuitState cannot return a programme whose circuit is open.
    const candidates =
      network === 'involve'
        ? selected.filter((row) => {
            if (brandMintCircuitState(row, now) !== 'open') return true;
            report.kept.push({
              offerId: String(row._id),
              why: 'circuit_open',
            });
            return false;
          })
        : selected;

    if (!isTrackingLivenessProbesEnabled()) {
      // No link check, no return: "its link opens the shop" cannot be shown.
      for (const row of candidates) {
        report.kept.push({ offerId: String(row._id), why: 'link_check_off' });
      }
      this.logSummary(network, report);
      return;
    }

    const returned: {
      row: Candidate;
      reason: PartnerHiddenReason;
      unreviewed: boolean;
    }[] = [];
    await mapPool(candidates, TRACKING_HOP_PROBE_CONCURRENCY, async (row) => {
      const offerId = String(row._id);
      const url = safeTrackingUrlOrNull(row.tracking_link);
      if (!url) {
        report.kept.push({ offerId, why: 'link_unsafe' });
        return;
      }
      // #3808: an AccessTrade link cannot be shown on a non-AccessTrade row, so the
      // row is kept before any probe, and nothing is written.
      if (!goLiveLinkCanCarryMemberTag(row)) {
        report.kept.push({
          offerId,
          why: AFFILIATE_MEMBER_TAG_UNAVAILABLE_CODE,
        });
        return;
      }
      const observation = await probeTrackingHop(network, url);
      if (observation.class !== 'merchant') {
        await this.keepHidden(report, row, 'link_not_shop', observation, now);
        return;
      }
      const gate = await this.goLiveBlock(row);
      if (gate.code) {
        // The probe ran: its result and time are saved, so a row the go-live
        // checks keep every run moves behind the rest of the sorted list.
        await this.keepHidden(report, row, gate.code, observation, now);
        return;
      }
      if (!report.enabled) {
        report.wouldReturn.push(offerId);
        return;
      }
      const reason = row.partner_hidden_reason as PartnerHiddenReason;
      const unchanged: Record<string, unknown> = {
        _id: row._id,
        ...liveRow,
        partner_availability: 'unavailable',
        partner_hidden_reason: reason,
      };
      // Involve only: a failure during the probe may have re-opened the circuit.
      if (network === 'involve') {
        unchanged.$and = [mintCircuitNotOpen(now)];
      }
      let matched: boolean;
      try {
        const result = await this.offerModel.updateOne(unchanged as never, {
          $set: {
            partner_availability: 'available',
            ...PARTNER_HIDDEN_CLEARED,
            ...trackingHopPersistFields(observation, now),
            ...appliedByFields(actor, now),
          },
        });
        matched = (result?.matchedCount ?? 0) > 0;
      } catch (error) {
        this.logger.warn(
          `Catalogue auto-return could not show ${offerId}: ${errorMessage(error)}`,
        );
        // #4108 N4: the reply may have been lost after the server applied the
        // write. The row's own state decides: it is returned only if it landed.
        matched = await this.returnLanded(row._id, now, actor);
        if (!matched) {
          report.kept.push({ offerId, why: 'write_failed' });
          return;
        }
      }
      if (!matched) {
        report.kept.push({ offerId, why: 'changed_meanwhile' });
        return;
      }
      report.returned.push(offerId);
      if (gate.unreviewed) report.returnedUnreviewed.push(offerId);
      returned.push({ row, reason, unreviewed: gate.unreviewed });
    });

    for (const reason of reasons) {
      const rows: CatalogueVisibilityRow[] = returned
        .filter((entry) => entry.reason === reason)
        .map(({ row, unreviewed }) => ({
          _id: row._id,
          offer_id: row.offer_id,
          source: row.source ?? network,
          name: catalogueRowName(row),
          live: true,
          unreviewed,
        }));
      await auditCatalogueVisibility(this.adminActivity, {
        kind: 'returned',
        reason,
        actor,
        rows,
        now,
      });
    }
    await dispatchCatalogueVisibilityAlert(this.opsAlerts, {
      kind: 'returned',
      source: network,
      programmeIds: returned.map(({ row }) => String(row._id)),
      names: returned.map(({ row }) => catalogueRowName(row)),
      now,
    });
    this.logSummary(network, report);
  }

  /**
   * Keeps a programme hidden for `why`. With the switch on, the probe's result
   * and time are saved first, so a row kept every run moves behind the rest of
   * the sorted list (#4108). A failed save is recorded as `write_failed`, and it
   * never aborts the run.
   */
  private async keepHidden(
    report: AutoReturnReport,
    row: Candidate,
    why: string,
    observation: TrackingHopObservation,
    now: Date,
  ): Promise<void> {
    const offerId = String(row._id);
    if (report.enabled) {
      try {
        await this.offerModel.updateOne(
          { _id: row._id },
          { $set: trackingHopPersistFields(observation, now) },
        );
      } catch (error) {
        this.logger.warn(
          `Catalogue auto-return could not save the link check for ${offerId}: ${errorMessage(error)}`,
        );
        report.kept.push({ offerId, why: 'write_failed' });
        return;
      }
    }
    report.kept.push({ offerId, why });
  }

  /**
   * The go-live gates a fresh go-live would pass. `code` is the first gate that
   * refuses, or null when all pass. `unreviewed` is set when a programme that was
   * customer-live before its hide passed only on the was-live tolerance (#4108
   * N1): an unanswered cashback question, or a missing rules record. A rules read
   * that fails keeps the programme hidden.
   */
  private async goLiveBlock(
    row: Candidate,
  ): Promise<{ code: string | null; unreviewed: boolean }> {
    const wasLive = row.partner_hidden_was_live === true;
    const cashbackUnanswered = row.cashback_allowed === null;
    if (cashbackUnanswered && !wasLive) {
      return { code: CASHBACK_ALLOWED_UNANSWERED, unreviewed: false };
    }
    if (!hasMemberRate(row)) {
      return { code: MEMBER_RATE_MISSING, unreviewed: false };
    }
    try {
      const { unreviewed } =
        await this.programmeRules.assertAutoReturnGoLiveAllowed(
          row._id,
          wasLive,
        );
      return { code: null, unreviewed: cashbackUnanswered || unreviewed };
    } catch (error) {
      if (error instanceof HttpException) {
        const body = error.getResponse();
        const code =
          body && typeof body === 'object'
            ? (body as { code?: unknown }).code
            : undefined;
        if (typeof code === 'string' && code) {
          return { code, unreviewed: false };
        }
      }
      return { code: 'PROGRAMME_RULES_UNREADABLE', unreviewed: false };
    }
  }

  /**
   * #4108 N4: after a compare-and-set write threw, did it land? It did when the
   * row is available again and carries this run's stamp: the auto-return actor
   * and this run's applied time (#4108 L2). An earlier run's stamp is not this
   * run's return. A failed read says no.
   */
  private async returnLanded(
    id: Types.ObjectId,
    now: Date,
    actor: CatalogueActor,
  ): Promise<boolean> {
    try {
      const row = (await this.offerModel
        .findOne({ _id: id })
        .select(
          'partner_availability tracking_liveness_applied_by_id tracking_liveness_applied_at',
        )
        .lean()
        .exec()) as unknown as {
        partner_availability?: unknown;
        tracking_liveness_applied_by_id?: unknown;
        tracking_liveness_applied_at?: unknown;
      } | null;
      const appliedAt = row?.tracking_liveness_applied_at;
      return (
        row?.partner_availability === 'available' &&
        row?.tracking_liveness_applied_by_id === actor.id &&
        appliedAt instanceof Date &&
        appliedAt.getTime() === now.getTime()
      );
    } catch {
      return false;
    }
  }

  private logSummary(
    network: AutoReturnNetwork,
    report: AutoReturnReport,
  ): void {
    const kept = new Map<string, number>();
    for (const entry of report.kept) {
      kept.set(entry.why, (kept.get(entry.why) ?? 0) + 1);
    }
    const keptText = [...kept.entries()]
      .map(([why, count]) => `${why}=${count}`)
      .join(' ');
    const message =
      `Catalogue auto-return (${network}, ${report.enabled ? 'on' : 'report-only'}): ` +
      `candidates=${report.candidates} returned=${report.returned.length} ` +
      `returned_unreviewed=${report.returnedUnreviewed.length} ` +
      `would_return=${report.wouldReturn.length} kept=${report.kept.length}` +
      (keptText ? ` (${keptText})` : '');
    // #4108 N4: a row whose write failed is an error, so the summary reaches
    // whatever watches error lines. The run itself still fails closed.
    if (kept.has('write_failed')) {
      this.logger.error(message);
      return;
    }
    this.logger.log(message);
  }
}
