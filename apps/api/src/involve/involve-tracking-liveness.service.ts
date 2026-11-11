import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  OnModuleInit,
  UnprocessableEntityException,
  forwardRef,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { isValidObjectId, Model, Types } from 'mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { requireAdminActor } from 'src/admin/activity/admin-activity.actor';
import {
  assertOfferReadable,
  assertOfferWritable,
  countrySetInClause,
  tokensFromOffer,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { PARTNER_HIDDEN_CLEARED } from 'src/affiliate/catalogue-visibility';
import {
  AFFILIATE_MEMBER_TAG_UNAVAILABLE_CODE,
  assertGoLiveLinkCarriesMemberTag,
} from 'src/affiliate/member-tag';
import { escapeRegexLiteral } from 'src/common/escape-regex';
import {
  ACTIVE_OFFER_FILTER,
  isActiveOffer,
} from 'src/offer/active-offer-filter';
import { assertMemberRateForGoLive } from 'src/offer/member-rate-rule';
import {
  productAuthorityFor,
  reasonFor,
  type Mintability,
} from 'src/offer/mintability';
import { Offer } from 'src/offer/schemas/offer.schema';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';
import { parseMarketListFilter } from 'src/utils/market';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { ProgrammeRulesService } from 'src/programme-rules/programme-rules.service';
import { dispatchTrackingHopHiddenAlert } from 'src/ops-alert/tracking-hop-hidden-alert';

import {
  isDuplicateKeyError,
  throwTrackingLivenessError,
} from './involve-tracking-liveness-errors';
import { isTrackingLivenessProbesEnabled } from './involve-tracking-liveness-gate';
import {
  appliedByFields,
  persistHopObservationAndMaybeHide,
  type TrackingLivenessActor,
} from './involve-tracking-liveness-persist';
import {
  mapPool,
  TRACKING_HOP_PROBE_CONCURRENCY,
  type InvolveTrackingHopClass,
} from './involve-tracking-hop';
import {
  buildInPlaceInvolveTrackingRelinkPatch,
  findUniqueInvolveTrackingReplacement,
  type InvolveTrackingCatalogRow,
  type InvolveTrackingFeedRow,
  type InvolveTrackingRelinkPatch,
} from './involve-tracking-identity-relink';
import {
  isTrackingLivenessSource,
  probeTrackingLivenessHop,
  trackingLivenessSourceFilter,
  type TrackingLivenessSource,
} from './tracking-liveness-partner-hop';
import {
  relinkMissingInvolveTrackingIdentities,
  type RelinkCatalogRow,
} from './involve-tracking-relink-apply';
import {
  InvolveTrackingLivenessRun,
  type InvolveTrackingLivenessRunDocument,
  type InvolveTrackingLivenessRunKind,
} from './schemas/involve-tracking-liveness-run.schema';
import { InvolveService } from './involve.service';

type LivenessOfferDoc = {
  _id: Types.ObjectId;
  source?: string | null;
  offer_id?: number;
  merchant_id?: number;
  offer_name?: string;
  offer_name_display?: string;
  tracking_link?: string;
  preview_url?: string;
  provider_offer_id?: number;
  provider_merchant_id?: number;
  partner_availability?: string;
  countries_iso?: string[] | null;
  countries?: string | null;
  tracking_hop_class?: InvolveTrackingHopClass;
  tracking_hop_probed_at?: Date | string;
  tracking_hop_status?: number;
  tracking_hop_host?: string | null;
  tracking_hop_error?: string | null;
  tracking_hop_remap_previous_offer_id?: number | null;
  tracking_hop_remap_next_offer_id?: number | null;
  tracking_relinked_at?: Date | string;
  tracking_relink_from_offer_id?: number | null;
  tracking_relink_to_offer_id?: number | null;
  tracking_liveness_applied_by_type?: 'admin' | 'system';
  tracking_liveness_applied_by_label?: string;
  tracking_liveness_applied_at?: Date | string;
  tracking_liveness_unhide_override_reason?: string | null;
  tracking_liveness_skip_auto_hide?: boolean;
  partner_hidden_reason?: string | null;
  partner_hidden_at?: Date | string | null;
  partner_hidden_by_type?: 'admin' | 'system' | null;
  partner_hidden_by_label?: string | null;
  disabled?: boolean;
  status?: string;
  /** Read by the go-live gate (#3825). */
  cashback_allowed?: boolean | null;
  commission_store?: number | null;
  product_type?: unknown;
  merchant_domains?: string[];
};

const JOB_STALE_MS = 20 * 60 * 1000;
const OVERRIDE_REASON_MIN = 20;
const LIST_SEARCH_MAX = 120;

export type TrackingLivenessHopClassFilter =
  InvolveTrackingHopClass | 'never_probed';

export type TrackingLivenessListQuery = {
  page?: number;
  limit?: number;
  hop_class?: TrackingLivenessHopClassFilter;
  partner_availability?: 'available' | 'unavailable' | 'unknown';
  search?: string;
  market?: string;
};

const SYSTEM_MONTHLY_ACTOR: TrackingLivenessActor = {
  type: 'system',
  id: 'cron:offer-sync',
  label: 'monthly-findAll',
};

@Injectable()
export class InvolveTrackingLivenessService implements OnModuleInit {
  private readonly logger = new Logger(InvolveTrackingLivenessService.name);
  private indexSetup?: Promise<void>;
  private indexSetupError?: unknown;
  private drainInFlight?: Promise<void>;

  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(InvolveTrackingLivenessRun.name)
    private readonly runModel: Model<InvolveTrackingLivenessRunDocument>,
    @Inject(forwardRef(() => InvolveService))
    private readonly involve: InvolveService,
    private readonly adminActivity: AdminActivityService,
    private readonly opsAlerts: OpsAlertService,
    // #3825: the go-live gate (unhide, relink). Required, not @Optional(): an
    // optional last argument would let specs skip the gate silently.
    private readonly programmeRules: ProgrammeRulesService,
  ) {}

  onModuleInit(): void {
    this.startIndexSetup();
  }

  private startIndexSetup(): void {
    if (this.indexSetup) return;
    this.indexSetupError = undefined;
    this.indexSetup = this.runModel.createIndexes().then(
      () => undefined,
      (error: unknown) => {
        this.indexSetupError = error;
        this.logger.error(
          `Tracking liveness run index setup failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      },
    );
  }

  async ensureIndexReady(): Promise<void> {
    this.startIndexSetup();
    const attempt = this.indexSetup!;
    await attempt;
    if (this.indexSetupError) {
      if (this.indexSetup === attempt) this.indexSetup = undefined;
      throwTrackingLivenessError('TRACKING_LIVENESS_INDEX_NOT_READY');
    }
  }

  assertProbesEnabled(): void {
    if (!isTrackingLivenessProbesEnabled()) {
      throwTrackingLivenessError('TRACKING_LIVENESS_PROBES_DISABLED');
    }
  }

  async listHealth(query: TrackingLivenessListQuery, access: AdminGeoAccess) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));
    const filter = this.catalogFilter(access, {
      hopClass: query.hop_class,
      partnerAvailability: query.partner_availability,
      search: query.search,
      market: query.market,
      trackingLinkRequired: false,
    });

    const warm = this.involve.peekWarmOfferIndex();
    const feed = warm ? [...warm.values()] : [];
    if (!warm) {
      void this.involve.loadOfferIndex().catch(() => undefined);
    }

    const [total, rows, summary] = await Promise.all([
      this.offerModel.countDocuments(filter),
      this.offerModel.aggregate([
        { $match: filter },
        {
          $addFields: {
            _hop_rank: mongoose.trusted({
              $switch: {
                branches: [
                  {
                    case: {
                      $eq: ['$tracking_hop_class', 'paused_interstitial'],
                    },
                    then: 0,
                  },
                  {
                    case: { $eq: ['$tracking_hop_class', 'identity_remap'] },
                    then: 1,
                  },
                  {
                    case: { $eq: ['$tracking_hop_class', 'unknown'] },
                    then: 2,
                  },
                  {
                    case: {
                      $eq: [{ $ifNull: ['$tracking_hop_class', false] }, false],
                    },
                    then: 3,
                  },
                  {
                    case: { $eq: ['$tracking_hop_class', 'merchant'] },
                    then: 4,
                  },
                ],
                default: 5,
              },
            }),
          },
        },
        { $sort: { _hop_rank: 1, tracking_hop_probed_at: -1 } },
        { $skip: (page - 1) * limit },
        { $limit: limit },
      ]),
      page === 1 ? this.summaryCounts(access, query.market) : null,
    ]);

    return {
      data: rows.map((row) => this.toRow(row, feed, Boolean(warm))),
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      ...(summary ? { summary } : {}),
    };
  }

  async getOne(id: string, access: AdminGeoAccess) {
    const offer = await this.loadInvolveOffer(id, access, 'read');
    const warm = this.involve.peekWarmOfferIndex();
    const feed = warm ? [...warm.values()] : [];
    if (!warm) {
      void this.involve.loadOfferIndex().catch(() => undefined);
    }
    return this.toRow(offer, feed, Boolean(warm));
  }

  async getRun(runId: string, access: AdminGeoAccess) {
    if (!isValidObjectId(runId)) {
      throwTrackingLivenessError('JOB_NOT_FOUND');
    }
    const run = await this.runModel.findById(runId).lean();
    if (!run) throwTrackingLivenessError('JOB_NOT_FOUND');
    this.assertRunReadable(run as unknown as Record<string, unknown>, access);
    return this.serializeRun(run as unknown as Record<string, unknown>);
  }

  async probeOne(id: string, access: AdminGeoAccess, request: unknown) {
    this.assertProbesEnabled();
    const actor = this.adminActor(request);
    const offer = await this.loadInvolveOffer(id, access, 'write');
    const url = safeTrackingUrlOrNull(offer.tracking_link);
    if (!url) throwTrackingLivenessError('TRACKING_LINK_UNSAFE');
    const observation = await probeTrackingLivenessHop(offer.source, url);
    const result = await persistHopObservationAndMaybeHide({
      offerModel: this.offerModel,
      offerId: offer._id,
      observation,
      actor,
    });
    this.logProbe(offer, observation, result.hidden, actor);
    if (result.hidden) {
      await this.adminActivity.appendRequired({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'tracking_liveness.hide',
        entity_type: 'offer',
        entity_id: String(offer._id),
        summary: `Hid ${this.offerLabel(offer)} after paused tracking hop`,
        metadata: this.mutationMetadata(offer, {
          hop_class: observation.class,
          hop_status: observation.status,
          hop_host: observation.host,
          hidden: 1,
        }),
      });
    }
    return this.getOne(id, access);
  }

  async enqueueCatalogProbe(access: AdminGeoAccess, request: unknown) {
    this.assertProbesEnabled();
    return this.enqueueJob('catalog_probe', access, request);
  }

  async enqueueRelinkScan(access: AdminGeoAccess, request: unknown) {
    return this.enqueueJob('relink_scan', access, request);
  }

  async enqueueCatalogSync(access: AdminGeoAccess, request: unknown) {
    return this.enqueueJob('catalog_sync', access, request);
  }

  async relinkOne(id: string, access: AdminGeoAccess, request: unknown) {
    const actor = this.adminActor(request);
    // Relink still reads the Involve feed only — AccessTrade / Optimise /
    // Impact have no unique Involve-style replacement path (#4956).
    const offer = await this.loadInvolveOffer(id, access, 'write', {
      involveOnly: true,
    });
    let feed: InvolveTrackingFeedRow[];
    try {
      const index = await this.involve.loadOfferIndex();
      feed = [...index.values()];
    } catch {
      throwTrackingLivenessError('RELINK_NO_CANDIDATE');
    }
    this.assertUniqueRelink(offer, feed);
    const replacement = findUniqueInvolveTrackingReplacement(
      offer as InvolveTrackingCatalogRow,
      feed,
    );
    if (!replacement) throwTrackingLivenessError('RELINK_NO_CANDIDATE');
    const now = new Date();
    const patch = buildInPlaceInvolveTrackingRelinkPatch(replacement, now);
    if (!patch) throwTrackingLivenessError('RELINK_NO_CANDIDATE');
    await this.assertGoLiveTransition(offer, patch);
    const fromId = Number(offer.offer_id);
    await this.offerModel.updateOne(
      { _id: offer._id },
      {
        $set: {
          ...patch,
          // The relink puts the row live, so its saved hide reason goes in the
          // same write (#4108).
          ...PARTNER_HIDDEN_CLEARED,
          tracking_relinked_at: now,
          tracking_relink_from_offer_id: Number.isFinite(fromId)
            ? fromId
            : null,
          tracking_relink_to_offer_id: patch.provider_offer_id,
          ...appliedByFields(actor, now),
        },
      },
    );
    this.logger.log(
      `event=tracking_liveness_relink offer_id=${fromId} from=${fromId} to=${patch.provider_offer_id} actor=${actor.type}`,
    );
    await this.adminActivity.appendRequired({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'tracking_liveness.relink',
      entity_type: 'offer',
      entity_id: String(offer._id),
      summary: `Relinked ${this.offerLabel(offer)} to Involve offer ${patch.provider_offer_id}`,
      metadata: this.mutationMetadata(offer, {
        provider_offer_id: patch.provider_offer_id,
        provider_merchant_id: patch.provider_merchant_id,
        relinked: 1,
      }),
    });
    if (isTrackingLivenessProbesEnabled()) {
      const observation = await probeTrackingLivenessHop(
        'involve',
        patch.tracking_link,
      );
      const persist = await persistHopObservationAndMaybeHide({
        offerModel: this.offerModel,
        offerId: offer._id,
        observation,
        actor,
      });
      this.logProbe(offer, observation, persist.hidden, actor);
      if (persist.hidden) {
        await this.adminActivity.appendRequired({
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: 'tracking_liveness.hide',
          entity_type: 'offer',
          entity_id: String(offer._id),
          summary: `Hid ${this.offerLabel(offer)} after replacement hop paused`,
          metadata: this.mutationMetadata(offer, {
            hop_class: observation.class,
            hop_status: observation.status,
            hop_host: observation.host,
            hidden: 1,
          }),
        });
      }
    }
    return this.getOne(id, access);
  }

  /**
   * #3825: a write that puts a programme live is a go-live, whichever path it
   * takes (unhide, relink). It needs the member rate and the programme rules the
   * admin editor needs, and it is refused before any write. A write that leaves
   * the row live, or leaves it off, is never blocked. `changes` is what the
   * write sets. #3808: the link the row holds after the write must also be one
   * this programme can tag (an AccessTrade link needs an AccessTrade row).
   */
  private async assertGoLiveTransition(
    offer: LivenessOfferDoc,
    changes: Record<string, unknown>,
  ): Promise<void> {
    if (!isActiveOffer({ ...offer, ...changes }) || isActiveOffer(offer))
      return;
    assertGoLiveLinkCarriesMemberTag({ ...offer, ...changes });
    assertMemberRateForGoLive({
      commission_store: offer.commission_store,
      product_type: offer.product_type,
    });
    await this.programmeRules.assertGoLiveAllowed(offer._id);
  }

  /**
   * #3825: may a bulk relink also show the row? Yes when the write does not put
   * it live, or when the go-live gates pass. A gate refusal (409) keeps the row
   * hidden; any other failure is thrown, so the scan run fails.
   */
  private async mayReviveOnRelink(
    row: RelinkCatalogRow,
    patch: InvolveTrackingRelinkPatch,
  ): Promise<boolean> {
    try {
      await this.assertGoLiveTransition(row as LivenessOfferDoc, patch);
      return true;
    } catch (error) {
      if (error instanceof ConflictException) return false;
      // #3808: a link this programme cannot tag keeps the row hidden the same way.
      if (
        error instanceof UnprocessableEntityException &&
        (error.getResponse() as { code?: unknown }).code ===
          AFFILIATE_MEMBER_TAG_UNAVAILABLE_CODE
      ) {
        return false;
      }
      throw error;
    }
  }

  async unhide(
    id: string,
    access: AdminGeoAccess,
    request: unknown,
    body: { override?: boolean; reason?: string },
  ) {
    const actor = this.adminActor(request);
    const offer = await this.loadInvolveOffer(id, access, 'write');
    if (body.override === true) {
      if (actor.role !== 'superadmin') {
        throw new ForbiddenException(
          'Only a superadmin can override tracking hide.',
        );
      }
      const reason = (body.reason ?? '').trim();
      if (reason.length < OVERRIDE_REASON_MIN) {
        throwTrackingLivenessError('OVERRIDE_REASON_REQUIRED');
      }
      await this.assertGoLiveTransition(offer, {
        partner_availability: 'available',
      });
      const now = new Date();
      await this.offerModel.updateOne(
        { _id: offer._id },
        {
          $set: {
            partner_availability: 'available',
            tracking_liveness_skip_auto_hide: true,
            tracking_liveness_unhide_override_reason: reason,
            ...PARTNER_HIDDEN_CLEARED,
            ...appliedByFields(actor, now),
          },
        },
      );
      this.logger.log(
        `event=tracking_liveness_unhide offer_id=${offer.offer_id} override=true actor=admin`,
      );
      await this.adminActivity.appendRequired({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'tracking_liveness.unhide',
        entity_type: 'offer',
        entity_id: String(offer._id),
        summary: `Override-unhid ${this.offerLabel(offer)}`,
        metadata: this.mutationMetadata(offer, {
          override: true,
          skip_auto_hide: true,
        }),
      });
      return this.getOne(id, access);
    }

    this.assertProbesEnabled();
    const url = safeTrackingUrlOrNull(offer.tracking_link);
    if (!url) throwTrackingLivenessError('TRACKING_LINK_UNSAFE');
    // #3808: a go-live the link cannot carry is refused before the probe, so it
    // makes no request and writes nothing.
    if (
      isActiveOffer({ ...offer, partner_availability: 'available' }) &&
      !isActiveOffer(offer)
    ) {
      assertGoLiveLinkCarriesMemberTag(offer);
    }
    const observation = await probeTrackingLivenessHop(offer.source, url);
    const persist = await persistHopObservationAndMaybeHide({
      offerModel: this.offerModel,
      offerId: offer._id,
      observation,
      actor,
    });
    this.logProbe(offer, observation, persist.hidden, actor);
    if (observation.class !== 'merchant') {
      throwTrackingLivenessError('UNHIDE_HOP_NOT_MERCHANT');
    }
    // Involve unhide still requires feed membership. Other partners have no
    // Involve feed to check (#4956).
    const source = (offer.source ?? 'involve') as string;
    if (source === 'involve') {
      let index: Map<number, Record<string, unknown>>;
      try {
        index = await this.involve.loadOfferIndex();
      } catch {
        throwTrackingLivenessError('UNHIDE_NOT_IN_FEED');
      }
      const catalogId = Number(offer.offer_id);
      const providerId = Number(offer.provider_offer_id);
      const inFeed =
        (Number.isFinite(catalogId) && index.has(catalogId)) ||
        (Number.isFinite(providerId) &&
          providerId > 0 &&
          index.has(providerId));
      if (!inFeed) throwTrackingLivenessError('UNHIDE_NOT_IN_FEED');
    }
    await this.assertGoLiveTransition(offer, {
      partner_availability: 'available',
    });
    const now = new Date();
    await this.offerModel.updateOne(
      { _id: offer._id },
      {
        $set: {
          partner_availability: 'available',
          tracking_liveness_skip_auto_hide: false,
          tracking_liveness_unhide_override_reason: null,
          ...PARTNER_HIDDEN_CLEARED,
          ...appliedByFields(actor, now),
        },
      },
    );
    this.logger.log(
      `event=tracking_liveness_unhide offer_id=${offer.offer_id} override=false actor=admin`,
    );
    await this.adminActivity.appendRequired({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'tracking_liveness.unhide',
      entity_type: 'offer',
      entity_id: String(offer._id),
      summary: `Unhid ${this.offerLabel(offer)} after live merchant hop`,
      metadata: this.mutationMetadata(offer, {
        hop_class: observation.class,
        override: false,
        skip_auto_hide: false,
      }),
    });
    return this.getOne(id, access);
  }

  async clearOverride(id: string, access: AdminGeoAccess, request: unknown) {
    const actor = this.adminActor(request);
    const offer = await this.loadInvolveOffer(id, access, 'write');
    const now = new Date();
    await this.offerModel.updateOne(
      { _id: offer._id },
      {
        $set: {
          tracking_liveness_skip_auto_hide: false,
          tracking_liveness_unhide_override_reason: null,
          ...appliedByFields(actor, now),
        },
      },
    );
    await this.adminActivity.appendRequired({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'tracking_liveness.unhide',
      entity_type: 'offer',
      entity_id: String(offer._id),
      summary: `Cleared skip-auto-hide override on ${this.offerLabel(offer)}`,
      metadata: this.mutationMetadata(offer, {
        override: false,
        skip_auto_hide: false,
      }),
    });
    return this.getOne(id, access);
  }

  async drainNextRun(): Promise<void> {
    if (this.drainInFlight) return;
    this.drainInFlight = this.drainNextRunInner().finally(() => {
      this.drainInFlight = undefined;
    });
    await this.drainInFlight;
  }

  async hidePausedActiveCatalog(
    actor: TrackingLivenessActor = SYSTEM_MONTHLY_ACTOR,
  ): Promise<number> {
    if (!isTrackingLivenessProbesEnabled()) return 0;
    const rows = await this.offerModel
      .find({
        ...trackingLivenessSourceFilter(),
        tracking_link: mongoose.trusted({ $type: 'string' }),
        ...ACTIVE_OFFER_FILTER,
      })
      .select('_id source offer_id offer_name offer_name_display tracking_link')
      .lean();
    let hidden = 0;
    const hiddenNames: string[] = [];
    await mapPool(rows, TRACKING_HOP_PROBE_CONCURRENCY, async (row) => {
      const url = safeTrackingUrlOrNull(row.tracking_link);
      if (!url) return;
      const observation = await probeTrackingLivenessHop(
        (row as { source?: string | null }).source,
        url,
      );
      const persist = await persistHopObservationAndMaybeHide({
        offerModel: this.offerModel,
        offerId: row._id,
        observation,
        actor,
        activity: this.adminActivity,
        label: this.offerLabel(row),
      });
      this.logProbe(row, observation, persist.hidden, actor);
      if (persist.hidden) {
        hidden += 1;
        hiddenNames.push(this.offerLabel(row));
      }
    });
    if (hidden > 0) {
      this.logger.warn(`Tracking hop paused; hid ${hidden} catalog brand(s)`);
      const utcDate = new Date().toISOString().slice(0, 10);
      await dispatchTrackingHopHiddenAlert(this.opsAlerts, {
        count: hidden,
        names: hiddenNames,
        reference: `monthly-findAll:${utcDate}`,
      });
    }
    return hidden;
  }

  private async drainNextRunInner(): Promise<void> {
    await this.ensureIndexReady();
    const now = new Date();
    await this.reapStaleRunning(now);
    const claimed = await this.runModel.findOneAndUpdate(
      { status: 'queued' },
      { $set: { status: 'running', started_at: now, progressed_at: now } },
      { sort: { createdAt: 1 }, returnDocument: 'after' },
    );
    if (!claimed) return;
    try {
      if (claimed.kind === 'catalog_probe') {
        await this.runCatalogProbe(claimed);
      } else if (claimed.kind === 'relink_scan') {
        await this.runRelinkScan(claimed);
      } else {
        await this.runCatalogSync(claimed);
      }
    } catch (error) {
      const finished = new Date();
      await this.runModel.updateOne(
        { _id: claimed._id },
        {
          $set: {
            status: 'failed',
            error_code:
              error instanceof Error
                ? error.message.slice(0, 120)
                : 'JOB_FAILED',
            finished_at: finished,
            progressed_at: finished,
          },
        },
      );
      this.logger.error(
        `event=tracking_liveness_run kind=${claimed.kind} status=failed`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private async runCatalogProbe(
    run: InvolveTrackingLivenessRunDocument,
  ): Promise<void> {
    if (!isTrackingLivenessProbesEnabled()) {
      const finished = new Date();
      await this.runModel.updateOne(
        { _id: run._id },
        {
          $set: {
            status: 'failed',
            error_code: 'TRACKING_LIVENESS_PROBES_DISABLED',
            counts: {},
            total: 0,
            completed: 0,
            finished_at: finished,
            progressed_at: finished,
          },
        },
      );
      return;
    }
    const actor: TrackingLivenessActor = {
      type: run.actor_type,
      id: run.actor_id || 'cron:tracking-liveness',
      label: run.actor_label || 'catalog-probe',
    };
    const rows = await this.offerModel
      .find({
        ...trackingLivenessSourceFilter(),
        tracking_link: mongoose.trusted({ $type: 'string' }),
        ...this.jobGeoClause(run.country_set),
      })
      .select(
        '_id source offer_id offer_name offer_name_display tracking_link merchant_id provider_offer_id provider_merchant_id',
      )
      .lean();
    await this.runModel.updateOne(
      { _id: run._id },
      { $set: { total: rows.length, progressed_at: new Date() } },
    );
    const counts: Record<string, number> = {};
    let completed = 0;
    let hidden = 0;
    const hiddenNames: string[] = [];
    await mapPool(rows, TRACKING_HOP_PROBE_CONCURRENCY, async (row) => {
      const url = safeTrackingUrlOrNull(row.tracking_link);
      if (!url) {
        counts.unknown = (counts.unknown ?? 0) + 1;
        completed += 1;
        return;
      }
      const observation = await probeTrackingLivenessHop(
        (row as { source?: string | null }).source,
        url,
      );
      const persist = await persistHopObservationAndMaybeHide({
        offerModel: this.offerModel,
        offerId: row._id,
        observation,
        actor,
        activity: this.adminActivity,
        label: this.offerLabel(row),
      });
      this.logProbe(row, observation, persist.hidden, actor);
      counts[observation.class] = (counts[observation.class] ?? 0) + 1;
      if (persist.hidden) {
        hidden += 1;
        hiddenNames.push(this.offerLabel(row));
      }
      completed += 1;
      if (completed % 10 === 0 || completed === rows.length) {
        await this.runModel.updateOne(
          { _id: run._id },
          {
            $set: {
              completed,
              counts: { ...counts, hidden },
              progressed_at: new Date(),
            },
          },
        );
      }
    });
    counts.hidden = hidden;
    const finished = new Date();
    await this.runModel.updateOne(
      { _id: run._id },
      {
        $set: {
          status: 'succeeded',
          completed: rows.length,
          total: rows.length,
          counts,
          finished_at: finished,
          progressed_at: finished,
          error_code: null,
        },
      },
    );
    this.logger.log(
      `event=tracking_liveness_run kind=catalog_probe status=succeeded hidden=${hidden} duration_ms=${finished.getTime() - (run.started_at?.getTime() ?? finished.getTime())}`,
    );
    await this.appendJobSummary(run, 'tracking_liveness.catalog_probe', {
      hidden,
      ...counts,
    });
    if (hidden > 0) {
      await dispatchTrackingHopHiddenAlert(this.opsAlerts, {
        count: hidden,
        names: hiddenNames,
        reference: String(run._id),
      });
    }
  }

  private async runRelinkScan(
    run: InvolveTrackingLivenessRunDocument,
  ): Promise<void> {
    const now = new Date();
    let feed: InvolveTrackingFeedRow[];
    try {
      const index = await this.involve.loadOfferIndex();
      feed = [...index.values()];
    } catch (error) {
      const finished = new Date();
      await this.runModel.updateOne(
        { _id: run._id },
        {
          $set: {
            status: 'failed',
            error_code: 'RELINK_NO_CANDIDATE',
            finished_at: finished,
            progressed_at: finished,
          },
        },
      );
      this.logger.error(
        'event=tracking_liveness_run kind=relink_scan status=failed feed_load',
        error instanceof Error ? error.stack : String(error),
      );
      return;
    }
    const rows = await this.offerModel
      .find(this.relinkScanFilter(run.country_set))
      .select(
        '_id source offer_id merchant_id offer_name preview_url tracking_link provider_offer_id provider_merchant_id partner_availability disabled status cashback_allowed commission_store product_type',
      )
      .lean();
    // #3825: a hidden row the go-live gates refuse keeps its availability; its
    // link is still repaired and counted as kept hidden.
    let keptHidden = 0;
    const claimed = await relinkMissingInvolveTrackingIdentities(
      this.offerModel,
      rows,
      feed,
      now,
      undefined,
      async (row, patch) => {
        const mayRevive = await this.mayReviveOnRelink(row, patch);
        if (!mayRevive) keptHidden += 1;
        return mayRevive;
      },
    );
    const finished = new Date();
    await this.runModel.updateOne(
      { _id: run._id },
      {
        $set: {
          status: 'succeeded',
          total: rows.length,
          completed: rows.length,
          counts: { relinked: claimed.size, kept_hidden: keptHidden },
          finished_at: finished,
          progressed_at: finished,
          error_code: null,
        },
      },
    );
    await this.appendJobSummary(run, 'tracking_liveness.relink_scan', {
      relinked: claimed.size,
    });
  }

  private async runCatalogSync(
    run: InvolveTrackingLivenessRunDocument,
  ): Promise<void> {
    await this.involve.findAll();
    const finished = new Date();
    await this.runModel.updateOne(
      { _id: run._id },
      {
        $set: {
          status: 'succeeded',
          total: 1,
          completed: 1,
          counts: {},
          finished_at: finished,
          progressed_at: finished,
          error_code: null,
        },
      },
    );
    await this.appendJobSummary(run, 'tracking_liveness.catalog_sync', {});
  }

  private async enqueueJob(
    kind: InvolveTrackingLivenessRunKind,
    access: AdminGeoAccess,
    request: unknown,
  ) {
    await this.ensureIndexReady();
    const actor = this.adminActor(request);
    const now = new Date();
    await this.reapStaleRunning(now, kind);
    try {
      const created = await this.runModel.create({
        kind,
        status: 'queued',
        total: 0,
        completed: 0,
        counts: {},
        error_code: null,
        started_at: null,
        finished_at: null,
        progressed_at: now,
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        country_set: this.snapshotCountrySet(access),
      });
      await this.adminActivity.appendRequired({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action:
          kind === 'catalog_probe'
            ? 'tracking_liveness.catalog_probe'
            : kind === 'relink_scan'
              ? 'tracking_liveness.relink_scan'
              : 'tracking_liveness.catalog_sync',
        entity_type: 'tracking_liveness_run',
        entity_id: String(created._id),
        summary: `Queued ${kind.replace('_', ' ')}`,
        metadata: { run_id: String(created._id) },
      });
      return { run_id: String(created._id), status: 'queued' as const };
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
      const inflight = await this.runModel
        .findOne({
          kind,
          status: mongoose.trusted({ $in: ['queued', 'running'] }),
        })
        .lean();
      throwTrackingLivenessError('JOB_IN_PROGRESS', {
        run_id: inflight?._id ? String(inflight._id) : undefined,
      });
    }
  }

  private async reapStaleRunning(
    now: Date,
    kind?: InvolveTrackingLivenessRunKind,
  ): Promise<void> {
    const filter: Record<string, unknown> = {
      status: 'running',
      started_at: mongoose.trusted({
        $lt: new Date(now.getTime() - JOB_STALE_MS),
      }),
    };
    if (kind) filter.kind = kind;
    await this.runModel.updateMany(filter, {
      $set: {
        status: 'failed',
        error_code: 'JOB_STALE',
        finished_at: now,
        progressed_at: now,
      },
    });
  }

  private catalogFilter(
    access: AdminGeoAccess,
    opts: {
      hopClass?: TrackingLivenessHopClassFilter;
      partnerAvailability?: 'available' | 'unavailable' | 'unknown';
      search?: string;
      market?: string;
      trackingLinkRequired: boolean;
    },
  ): Record<string, unknown> {
    const filter: Record<string, unknown> = {
      ...trackingLivenessSourceFilter(),
      disabled: mongoose.trusted({ $ne: true }),
      status: mongoose.trusted({ $nin: ['pending_review', 'rejected'] }),
    };
    if (opts.trackingLinkRequired) {
      filter.tracking_link = mongoose.trusted({ $type: 'string' });
    }
    // The geo clause owns an `$or` (#2186) and the search box below assigns its
    // own, so the scope goes under `$and` instead of being spread. Assigning
    // over it would have silently unscoped the list for every country admin who
    // typed in the search box.
    const geo = this.accessGeoClause(access.countrySet);
    if (Object.keys(geo).length > 0) {
      filter.$and = [geo];
    }
    const market = parseMarketListFilter(opts.market);
    if (market) {
      filter.countries_iso = mongoose.trusted({
        $in: [market, 'INTERNATIONAL', 'GLOBAL'],
      });
    }
    if (opts.hopClass === 'never_probed') {
      filter.tracking_hop_class = mongoose.trusted({ $exists: false });
    } else if (opts.hopClass) {
      filter.tracking_hop_class = opts.hopClass;
    }
    if (opts.partnerAvailability) {
      filter.partner_availability = opts.partnerAvailability;
    }
    const search = (opts.search ?? '').trim().slice(0, LIST_SEARCH_MAX);
    if (search) {
      const escaped = escapeRegexLiteral(search);
      const asNumber = Number(search);
      const or: Record<string, unknown>[] = [
        { offer_name: mongoose.trusted({ $regex: escaped, $options: 'i' }) },
        {
          offer_name_display: mongoose.trusted({
            $regex: escaped,
            $options: 'i',
          }),
        },
      ];
      if (Number.isSafeInteger(asNumber) && asNumber > 0) {
        or.push({ offer_id: asNumber }, { provider_offer_id: asNumber });
      }
      filter.$or = or;
    }
    return filter;
  }

  private relinkScanFilter(
    countrySet: 'all' | string[],
  ): Record<string, unknown> {
    return {
      source: mongoose.trusted({ $in: ['involve', null] }),
      disabled: mongoose.trusted({ $ne: true }),
      status: mongoose.trusted({ $nin: ['pending_review', 'rejected'] }),
      tracking_link: mongoose.trusted({ $type: 'string' }),
      ...this.jobGeoClause(countrySet),
    };
  }

  private accessGeoClause(
    countrySet: AdminGeoAccess['countrySet'],
  ): Record<string, unknown> {
    if (countrySet !== 'all' && countrySet.length === 0) {
      return { _id: mongoose.trusted({ $in: [] }) };
    }
    return countrySetInClause(countrySet) ?? {};
  }

  private jobGeoClause(countrySet: 'all' | string[]): Record<string, unknown> {
    if (countrySet === 'all') return {};
    if (!Array.isArray(countrySet) || countrySet.length === 0) {
      return { _id: mongoose.trusted({ $in: [] }) };
    }
    return countrySetInClause(countrySet) ?? {};
  }

  private snapshotCountrySet(access: AdminGeoAccess): 'all' | string[] {
    if (access.countrySet === 'all') return 'all';
    return [...access.countrySet];
  }

  private async loadInvolveOffer(
    id: string,
    access: AdminGeoAccess,
    mode: 'read' | 'write',
    opts: { involveOnly?: boolean } = {},
  ): Promise<LivenessOfferDoc> {
    if (!isValidObjectId(id)) {
      throwTrackingLivenessError('NOT_INVOLVE_OFFER');
    }
    const offer = await this.offerModel.findById(id).lean();
    if (!offer) throwTrackingLivenessError('NOT_INVOLVE_OFFER');
    const source = offer.source ?? 'involve';
    if (opts.involveOnly) {
      if (source !== 'involve') throwTrackingLivenessError('NOT_INVOLVE_OFFER');
    } else if (!isTrackingLivenessSource(source)) {
      throwTrackingLivenessError('NOT_INVOLVE_OFFER');
    }
    const tokens = tokensFromOffer(offer);
    if (mode === 'write') assertOfferWritable(tokens, access);
    else assertOfferReadable(tokens, access.countrySet);
    return offer as unknown as LivenessOfferDoc;
  }

  private assertUniqueRelink(
    offer: InvolveTrackingCatalogRow,
    feed: InvolveTrackingFeedRow[],
  ): void {
    const replacement = findUniqueInvolveTrackingReplacement(offer, feed);
    if (replacement) return;
    const hostHits = this.hostHitCount(offer, feed);
    if (hostHits > 1) {
      throwTrackingLivenessError('RELINK_AMBIGUOUS', {
        candidate_count: hostHits,
      });
    }
    throwTrackingLivenessError('RELINK_NO_CANDIDATE');
  }

  private hostHitCount(
    catalog: InvolveTrackingCatalogRow & { preview_url?: unknown },
    feed: InvolveTrackingFeedRow[],
  ): number {
    const preview = safeTrackingUrlOrNull(catalog.preview_url);
    if (!preview) return 0;
    let host: string;
    try {
      host = new URL(preview).hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      return 0;
    }
    const catalogId = Number(catalog.offer_id);
    const bound = Number(catalog.provider_offer_id);
    return feed.filter((row) => {
      const id = Number(row.offer_id);
      if (!Number.isFinite(id) || id <= 0) return false;
      if (Number.isFinite(catalogId) && id === catalogId) return false;
      if (Number.isFinite(bound) && bound > 0 && id === bound) return false;
      const rowPreview = safeTrackingUrlOrNull(row.preview_url);
      if (!rowPreview) return false;
      try {
        return (
          new URL(rowPreview).hostname.toLowerCase().replace(/^www\./, '') ===
          host
        );
      } catch {
        return false;
      }
    }).length;
  }

  private toRow(
    offer: LivenessOfferDoc,
    feed: InvolveTrackingFeedRow[],
    cacheWarm: boolean,
  ) {
    const hopClass =
      (offer.tracking_hop_class as InvolveTrackingHopClass | undefined) ??
      'never_probed';
    const availability =
      (offer.partner_availability as
        'available' | 'unavailable' | 'unknown' | undefined) ?? 'unknown';
    const skip = offer.tracking_liveness_skip_auto_hide === true;
    const mintability = this.mintabilityOf(offer);
    const source = (offer.source ?? 'involve') as TrackingLivenessSource;
    const isInvolve = source === 'involve';
    return {
      _id: String(offer._id),
      offer_id: Number(offer.offer_id) || 0,
      merchant_id: Number(offer.merchant_id) || 0,
      offer_name: String(offer.offer_name ?? ''),
      offer_name_display: offer.offer_name_display
        ? String(offer.offer_name_display)
        : undefined,
      source,
      tracking_link_host: this.hostnameOf(offer.tracking_link),
      preview_host: this.hostnameOf(offer.preview_url),
      provider_offer_id: this.optionalId(offer.provider_offer_id),
      provider_merchant_id: this.optionalId(offer.provider_merchant_id),
      partner_availability: availability,
      mintability,
      hop_class: hopClass,
      hop_probed_at: this.iso(offer.tracking_hop_probed_at),
      hop_status:
        typeof offer.tracking_hop_status === 'number'
          ? offer.tracking_hop_status
          : null,
      hop_host:
        typeof offer.tracking_hop_host === 'string'
          ? offer.tracking_hop_host
          : null,
      hop_error:
        typeof offer.tracking_hop_error === 'string'
          ? offer.tracking_hop_error
          : null,
      remap_previous_offer_id: this.optionalId(
        offer.tracking_hop_remap_previous_offer_id,
      ),
      remap_next_offer_id: this.optionalId(
        offer.tracking_hop_remap_next_offer_id,
      ),
      relinked_at: this.iso(offer.tracking_relinked_at),
      relink_from_offer_id: this.optionalId(
        offer.tracking_relink_from_offer_id,
      ),
      relink_to_offer_id: this.optionalId(offer.tracking_relink_to_offer_id),
      applied_by_type: offer.tracking_liveness_applied_by_type ?? null,
      applied_by_label: offer.tracking_liveness_applied_by_label ?? null,
      applied_at: this.iso(offer.tracking_liveness_applied_at),
      unhide_override_reason:
        typeof offer.tracking_liveness_unhide_override_reason === 'string'
          ? offer.tracking_liveness_unhide_override_reason
          : null,
      // #3112 S1: why, when and by whom the hide in force was made. Only
      // while the row is hidden; a row hidden before #3112 has none.
      ...this.hiddenReasonView(offer, availability),
      skip_auto_hide: skip,
      can_relink:
        isInvolve && cacheWarm
          ? Boolean(findUniqueInvolveTrackingReplacement(offer, feed))
          : false,
      can_unhide:
        availability === 'unavailable' && (hopClass === 'merchant' || skip),
    };
  }

  private hiddenReasonView(
    offer: LivenessOfferDoc,
    availability: 'available' | 'unavailable' | 'unknown',
  ) {
    const hidden = availability === 'unavailable';
    const reason =
      hidden && typeof offer.partner_hidden_reason === 'string'
        ? offer.partner_hidden_reason
        : null;
    return {
      hidden_reason: reason,
      hidden_at: reason ? this.iso(offer.partner_hidden_at) : null,
      hidden_by_type: reason ? (offer.partner_hidden_by_type ?? null) : null,
      hidden_by_label: reason ? (offer.partner_hidden_by_label ?? null) : null,
    };
  }

  private mintabilityOf(offer: LivenessOfferDoc): Mintability {
    const reason = reasonFor(offer, true);
    return {
      can_mint: reason === 'ok',
      reason,
      product_authority: productAuthorityFor(offer),
    };
  }

  private async summaryCounts(access: AdminGeoAccess, market?: string) {
    const base = this.catalogFilter(access, {
      market,
      trackingLinkRequired: false,
    });
    const [classes, unavailable, lastProbe] = await Promise.all([
      this.offerModel.aggregate<{ _id: string | null; count: number }>([
        { $match: base },
        {
          $group: {
            _id: '$tracking_hop_class',
            count: mongoose.trusted({ $sum: 1 }),
          },
        },
      ]),
      this.offerModel.countDocuments({
        ...base,
        partner_availability: 'unavailable',
      }),
      this.runModel
        .findOne({ kind: 'catalog_probe', status: 'succeeded' })
        .sort({ finished_at: -1 })
        .select('finished_at')
        .lean(),
    ]);
    const byClass: Record<string, number> = {
      merchant: 0,
      paused_interstitial: 0,
      identity_remap: 0,
      unknown: 0,
      never_probed: 0,
    };
    for (const row of classes) {
      const key = row._id ?? 'never_probed';
      byClass[key] = row.count;
    }
    return {
      ...byClass,
      unavailable_count: unavailable,
      last_catalog_probe_at: this.iso(lastProbe?.finished_at),
    };
  }

  private serializeRun(run: Record<string, unknown>) {
    return {
      _id: String(run._id),
      kind: run.kind,
      status: run.status,
      total: Number(run.total) || 0,
      completed: Number(run.completed) || 0,
      counts: (run.counts as Record<string, number>) ?? {},
      error_code: run.error_code ?? null,
      started_at: this.iso(run.started_at),
      finished_at: this.iso(run.finished_at),
      progressed_at: this.iso(run.progressed_at),
      actor_type: run.actor_type,
      actor_label: run.actor_label,
    };
  }

  private assertRunReadable(
    run: Record<string, unknown>,
    access: AdminGeoAccess,
  ): void {
    if (access.countrySet === 'all') return;
    const snap = run.country_set;
    if (snap === 'all') {
      assertOfferReadable(['INTERNATIONAL'], access.countrySet);
    }
  }

  private adminActor(request: unknown): TrackingLivenessActor & {
    role?: string;
  } {
    const actor = requireAdminActor(request);
    return {
      type: 'admin',
      id: actor.id,
      label: actor.label,
      role: actor.role,
    };
  }

  private hostnameOf(value: unknown): string | null {
    const safe = safeTrackingUrlOrNull(value);
    if (!safe) return null;
    try {
      return new URL(safe).hostname.toLowerCase().replace(/^www\./, '') || null;
    } catch {
      return null;
    }
  }

  private optionalId(value: unknown): number | null {
    const n = typeof value === 'number' ? value : Number(value);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }

  private iso(value: unknown): string | null {
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
      return value.toISOString();
    }
    if (typeof value === 'string' && value.trim()) {
      const parsed = new Date(value);
      return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
    }
    return null;
  }

  private offerLabel(offer: {
    offer_id?: unknown;
    offer_name?: unknown;
    offer_name_display?: unknown;
  }): string {
    const name = String(
      offer.offer_name_display || offer.offer_name || '',
    ).trim();
    return name || `offer ${offer.offer_id ?? ''}`;
  }

  private mutationMetadata(
    offer: {
      offer_id?: unknown;
      merchant_id?: unknown;
      provider_offer_id?: unknown;
      provider_merchant_id?: unknown;
    },
    extra: Record<string, unknown>,
  ): Record<string, unknown> {
    return {
      offer_id: this.optionalId(offer.offer_id),
      merchant_id: this.optionalId(offer.merchant_id),
      provider_offer_id: this.optionalId(offer.provider_offer_id),
      provider_merchant_id: this.optionalId(offer.provider_merchant_id),
      ...extra,
    };
  }

  private logProbe(
    offer: { offer_id?: unknown },
    observation: { class: string; status: number | null },
    hidden: boolean,
    actor: TrackingLivenessActor,
  ): void {
    this.logger.log(
      `event=tracking_liveness_probe offer_id=${offer.offer_id} class=${observation.class} status=${observation.status ?? ''} hidden=${hidden} actor=${actor.type}`,
    );
  }

  private async appendJobSummary(
    run: InvolveTrackingLivenessRunDocument,
    action: string,
    counts: Record<string, number>,
  ): Promise<void> {
    try {
      await this.adminActivity.appendRequired({
        actor_type: run.actor_type === 'admin' ? 'admin' : 'system',
        actor_id: run.actor_id || 'cron:tracking-liveness',
        actor_label: run.actor_label || run.kind,
        action,
        entity_type: 'tracking_liveness_run',
        entity_id: String(run._id),
        summary: `${run.kind} succeeded`,
        metadata: {
          run_id: String(run._id),
          hidden: counts.hidden ?? 0,
          relinked: counts.relinked ?? 0,
        },
      });
    } catch (error) {
      this.logger.error(
        `tracking liveness job summary activity failed for ${String(run._id)}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
