import {
  BadGatewayException,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash, randomInt } from 'node:crypto';
import { optimiseGeneralDestinationHash } from './optimise-general-destination';
import axios from 'axios';
import mongoose, { Model, Types } from 'mongoose';
import { Offer } from 'src/offer/schemas/offer.schema';
import {
  buildManagedAffiliateSyncUpdate,
  keepStoredPayoutCap,
  resolveConfiguredSyncMarket,
  unavailableAffiliateSyncPatch,
} from 'src/affiliate/affiliate-commercial-sync';
import {
  isUpstreamNotFound,
  type CatalogueSyncOptions,
  type OfferLookupOptions,
} from 'src/affiliate/affiliate-provider.interface';
import {
  auditCatalogueVisibility,
  auditPartnerSyncCommercialChange,
  catalogueSyncActor,
  hideProgrammesMissingFromFeed,
  isFeedRefused,
  readFeedBaseline,
  recordFeedVerdict,
  shortListVerdict,
} from 'src/affiliate/catalogue-visibility';
import { PartnerFeedBaseline } from 'src/affiliate/schemas/partner-feed-baseline.schema';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { PARTNER_SYNC_COMMERCIAL_AUDIT_FIELDS } from 'src/admin/activity/offer-programme-activity';
import {
  CAP_CURRENCY_GUARD_FIELDS,
  capCurrencyGuardMode,
  type HeldCapCurrency,
  planCapCurrencyWrite,
  reportHeldCapCurrencies,
  settleCapCurrency,
  withCapCurrencyPlan,
} from 'src/affiliate/cap-currency-guard';
import {
  flagManualMemberRateAfterPartnerSync,
  manualFeeFlagPercent,
  PROGRAM_FEE_FLAG_FIELDS,
} from 'src/offer/program-fee-mode';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import {
  dispatchCatalogueShortListAlert,
  dispatchCatalogueVisibilityAlert,
} from 'src/ops-alert/catalogue-visibility-alert';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import {
  appendOptimiseUid,
  mapOptimiseCampaignToOffer,
  mapOptimiseConversionToConversionPayload,
} from './optimise.mappers';

const OPTIMISE_TIMEOUT_MS = 10_000;
const OPTIMISE_PAGE_LIMIT = 50;
/**
 * #3112 S3: the catalogue read's page budget (5,000 campaigns). A read that
 * reaches it stops, and the list counts as incomplete, so the #3112 S1 guard
 * hides nothing from it. Before this the loop had no bound.
 */
export const OPTIMISE_CATALOG_MAX_PAGES = 100;
/** Optimise's Kong gateway hard-caps every account at 5 requests/minute. */
const OPTIMISE_MIN_CALL_INTERVAL_MS = 12_000;
/**
 * #3111: tries per catalogue page. A page that gets no response, a 429 or a
 * 5xx is tried again after a backoff; any other status (403 ACCESS_DENIED,
 * 401, 400, 404) is a refusal and fails the run at once.
 */
const OPTIMISE_CATALOG_PAGE_ATTEMPTS = 4;
/** Backoff before the first retry; it doubles per retry up to the cap. */
const OPTIMISE_RETRY_BASE_MS = 15_000;
const OPTIMISE_RETRY_MAX_MS = 60_000;
/** Upstream statuses worth another try (0 means no response came back). */
const OPTIMISE_RETRYABLE_STATUSES: ReadonlySet<number> = new Set([
  0, 429, 500, 502, 503, 504,
]);
/**
 * #3111: the whole catalogue read's time budget. 100 pages at the gateway
 * pace take about 20 minutes; the rest is room for retries. A read that
 * reaches it stops and the list counts as incomplete, so a flaky gateway
 * cannot hold the worker for hours.
 */
const OPTIMISE_CATALOG_READ_BUDGET_MS = 30 * 60_000;
const OPTIMISE_DEFAULT_BASE = 'https://public.api.optimisemedia.com/v1';

type OptimiseCampaign = Record<string, unknown>;

/** A bare upstream code such as ACCESS_DENIED; free text is dropped. */
function upstreamErrorCode(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(value)
    ? value
    : undefined;
}

/**
 * The upstream status and code of a failed {@link OptimiseService.httpGet}
 * call, read from its leak-safe 502 body. Null for any other error.
 */
function upstreamFailure(
  error: unknown,
): { status: number; code?: string } | null {
  if (!(error instanceof BadGatewayException)) return null;
  const body = error.getResponse() as {
    code?: unknown;
    upstreamStatusCode?: unknown;
    upstreamError?: unknown;
  };
  if (
    body?.code !== 'OPTIMISE_UPSTREAM_ERROR' ||
    typeof body.upstreamStatusCode !== 'number'
  ) {
    return null;
  }
  return {
    status: body.upstreamStatusCode,
    code: upstreamErrorCode(body.upstreamError),
  };
}

/** "upstream 503", "upstream 403 ACCESS_DENIED", "upstream no response ECONNABORTED". */
function upstreamLabel(error: unknown): string {
  const failure = upstreamFailure(error);
  if (!failure) return 'request error';
  const status = failure.status === 0 ? 'no response' : String(failure.status);
  return `upstream ${status}${failure.code ? ` ${failure.code}` : ''}`;
}

/** One catalogue page, or why it was given up on (the last error kept). */
type CampaignPageRead =
  | { kind: 'page'; data: unknown; headers: Record<string, unknown> }
  | { kind: 'gave_up'; error: unknown; why: string };

/**
 * Optimise Media network service: HTTP (throttled, apikey-authed) + Mongo
 * (offer upsert, deeplink mint/persist). Mirrors {@link InvolveService}'s
 * responsibilities behind the affiliate seam. Pure campaign->Offer translation
 * lives in optimise.mappers.ts; this file owns I/O.
 *
 * NOTE: conversion ingestion (money path) is deliberately NOT here — it belongs
 * in the per-network cron (withdraw/cronjob) and is gated/validated separately.
 */
@Injectable()
export class OptimiseService {
  private readonly logger = new Logger(OptimiseService.name);
  private lastCallAt = 0;

  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Deeplink.name) private readonly deeplinkModel: Model<Deeplink>,
    // #3112 S1: the short-list guard's baseline, the hide audit trail and the
    // emails. Optional only for hand-built specs: without the baseline store
    // the guard fails closed and the sync hides nothing.
    @Optional()
    @InjectModel(PartnerFeedBaseline.name)
    private readonly feedBaselines?: Model<PartnerFeedBaseline>,
    @Optional() private readonly adminActivity?: AdminActivityService,
    @Optional() private readonly opsAlerts?: OpsAlertService,
    // #4969: Fee Structure's fee for the Manual fee flag. Optional only for
    // hand-built specs; optimise.module.spec asserts it is registered.
    @Optional()
    @InjectModel(FeeRate.name)
    private readonly feeRateModel?: Model<FeeRate>,
  ) {}

  private base(): string {
    return (
      process.env.OPTIMISE_API_BASE?.replace(/\/$/, '') || OPTIMISE_DEFAULT_BASE
    );
  }
  private contactId(): string {
    // M2 — no hardcoded fallback: the contact id IS the market/account
    // identity, and silently defaulting to one publisher account is exactly
    // how a second market's conversions would land in the wrong books.
    // Missing config now fails visibly at call time instead.
    const contactId = process.env.OPTIMISE_CONTACT_ID?.trim();
    if (!contactId) {
      throw new ServiceUnavailableException(
        'OPTIMISE_CONTACT_ID is not configured.',
      );
    }
    return contactId;
  }
  private agencyId(): string {
    return process.env.OPTIMISE_AGENCY_ID ?? '';
  }

  /** Space outbound calls to respect the 5 req/min gateway ceiling. */
  private async throttle(): Promise<void> {
    const wait = OPTIMISE_MIN_CALL_INTERVAL_MS - (Date.now() - this.lastCallAt);
    if (wait > 0) {
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
    this.lastCallAt = Date.now();
  }

  /**
   * Authenticated GET. The key rides in the lowercase `apikey` header (verified
   * against the live Kong gateway — `x-api-key` / `Authorization` are rejected).
   * Never rethrow the raw axios error — its config echoes the apikey header.
   */
  private async httpGet<T = unknown>(
    path: string,
    params: Record<string, unknown>,
  ): Promise<{ data: T; headers: Record<string, unknown> }> {
    await this.throttle();
    try {
      const res = await axios.get<T>(`${this.base()}${path}`, {
        params,
        headers: { apikey: process.env.OPTIMISE_API_KEY ?? '' },
        timeout: OPTIMISE_TIMEOUT_MS,
      });
      return {
        data: res.data,
        headers: res.headers as Record<string, unknown>,
      };
    } catch (error) {
      const failure = error as {
        code?: unknown;
        response?: { status?: number; data?: { error?: unknown } };
      };
      const status = failure?.response?.status ?? 0;
      // Optimise answers a denied account with 403 {"error":"ACCESS_DENIED"};
      // without a response, axios's transport code (ECONNABORTED, ENOTFOUND…)
      // is the only clue. Either is kept only when it is a bare code token.
      const upstreamError = upstreamErrorCode(
        failure?.response ? failure.response.data?.error : failure?.code,
      );
      // Secret-leak-safe: build a fresh error carrying only the upstream codes.
      throw new BadGatewayException({
        code: 'OPTIMISE_UPSTREAM_ERROR',
        upstreamStatusCode: status,
        ...(upstreamError ? { upstreamError } : {}),
      });
    }
  }

  /** Page through GET /campaigns/ (publisher scope), respecting X-Total-Count. */
  async fetchAllCampaigns(): Promise<OptimiseCampaign[]> {
    return (await this.fetchCampaignFeed()).campaigns;
  }

  /**
   * The paged read, saying whether it reached the last page. Stops at
   * `OPTIMISE_CATALOG_MAX_PAGES` with `complete: false`.
   *
   * #3111: a page that fails with no response, a 429 or a 5xx is retried
   * (see {@link readCampaignPage}). A refusal (any other status, such as
   * 403 ACCESS_DENIED) throws at once, so the run fails with the partner's
   * status in its log line. When the first page cannot be read the run fails
   * the same way. When a later page cannot be read, or the read runs out of
   * its time budget, the read stops with `complete: false`: the campaigns
   * already read are saved and the #3112 S1 guard hides nothing.
   */
  async fetchCampaignFeed(): Promise<{
    campaigns: OptimiseCampaign[];
    complete: boolean;
  }> {
    const params = {
      contactId: this.contactId(),
      agencyId: this.agencyId(),
      limit: OPTIMISE_PAGE_LIMIT,
    };
    const deadline = Date.now() + OPTIMISE_CATALOG_READ_BUDGET_MS;
    const all: OptimiseCampaign[] = [];
    let offset = 0;
    for (let page = 1; ; page++) {
      const read: CampaignPageRead =
        page > 1 && Date.now() >= deadline
          ? { kind: 'gave_up', error: null, why: 'time budget used up' }
          : await this.readCampaignPage(page, { ...params, offset }, deadline);
      if (read.kind === 'gave_up') {
        if (page === 1) throw read.error;
        this.logger.error(
          `Optimise catalogue read stopped at page ${page} ` +
            `(${read.why}${read.error ? `, last ${upstreamLabel(read.error)}` : ''}); ` +
            `returning ${all.length} campaigns as an incomplete list, so nothing is hidden`,
        );
        return { campaigns: all, complete: false };
      }
      const { data, headers } = read;
      const rows = Array.isArray(data) ? (data as OptimiseCampaign[]) : [];
      all.push(...rows);
      const total = Number(
        headers['x-total-count'] ?? headers['X-Total-Count'],
      );
      offset += OPTIMISE_PAGE_LIMIT;
      if (rows.length < OPTIMISE_PAGE_LIMIT) break;
      if (Number.isFinite(total) && offset >= total) break;
      if (page >= OPTIMISE_CATALOG_MAX_PAGES) {
        this.logger.error(
          `Optimise catalogue read hit OPTIMISE_CATALOG_MAX_PAGES=${OPTIMISE_CATALOG_MAX_PAGES}; ` +
            `returning ${all.length} campaigns, the partner reports more`,
        );
        return { campaigns: all, complete: false };
      }
    }
    return { campaigns: all, complete: true };
  }

  /**
   * #3111: one catalogue page, tried up to `OPTIMISE_CATALOG_PAGE_ATTEMPTS`
   * times while it fails with no response, a 429 or a 5xx. Each retry waits
   * an exponential backoff with jitter, on top of the gateway pace. A refusal
   * or any other error is thrown as is. Gives up (without throwing) when the
   * attempts are used or the next wait would pass `deadline`.
   */
  private async readCampaignPage(
    page: number,
    params: Record<string, unknown>,
    deadline: number,
  ): Promise<CampaignPageRead> {
    for (let attempt = 1; ; attempt++) {
      try {
        const { data, headers } = await this.httpGet<unknown>(
          '/campaigns/',
          params,
        );
        return { kind: 'page', data, headers };
      } catch (error) {
        const failure = upstreamFailure(error);
        if (!failure || !OPTIMISE_RETRYABLE_STATUSES.has(failure.status)) {
          throw error;
        }
        if (attempt >= OPTIMISE_CATALOG_PAGE_ATTEMPTS) {
          return { kind: 'gave_up', error, why: `${attempt} attempts` };
        }
        const delay = this.retryDelay(attempt);
        if (Date.now() + delay >= deadline) {
          return { kind: 'gave_up', error, why: 'time budget used up' };
        }
        this.logger.warn(
          `Optimise catalogue page ${page} failed (${upstreamLabel(error)}), ` +
            `attempt ${attempt} of ${OPTIMISE_CATALOG_PAGE_ATTEMPTS}; retrying in ${delay} ms`,
        );
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }

  /** Exponential backoff with equal jitter: half the step, plus up to half again. */
  private retryDelay(attempt: number): number {
    const step = Math.min(
      OPTIMISE_RETRY_MAX_MS,
      OPTIMISE_RETRY_BASE_MS * 2 ** (attempt - 1),
    );
    // randomInt, not Math.random: the API source sweep allows no Math.random.
    const half = Math.floor(step / 2);
    return half + randomInt(0, half + 1);
  }

  /**
   * Sync the Optimise catalogue into the Offer store. Upserts each campaign
   * scoped to `source:'optimise'` (compound-unique `{source, offer_id}`), then
   * disables offers no longer returned — guarded by `ids.length > 0` so a
   * transient empty pull never disables the whole catalogue.
   *
   * Both filters match `source: 'optimise'` EXACTLY. Involve's sync widens to
   * `$in: ['involve', null]` because a source-less legacy document *is* an
   * Involve offer (offer.schema.ts defaults `source` to 'involve'); copying that
   * arm here would let this sweep disable the entire legacy Involve catalogue on
   * the first run after the key is provisioned, and let an `offer_id` collision
   * overwrite an Involve offer's tracking link with an Optimise one.
   *
   * `status` is admin curation, not upstream state, so it rides `$setOnInsert`:
   * newly-seen campaigns seed to pending_review, and a re-sync never reverts an
   * approve/reject. `partner_availability` is seeded on insert only too: the
   * upsert never revives a hidden campaign. Coming back is the catalogue
   * auto-return (#3112), after this sync, once the Optimise link probe says
   * the shop opens.
   */
  async syncOffers(
    options: CatalogueSyncOptions = {},
  ): Promise<{ upserted: number; feedRows: Array<{ offer_id: number }> }> {
    const { campaigns, complete } = await this.fetchCampaignFeed();
    const ids: number[] = [];
    const now = new Date();
    const syncActor = catalogueSyncActor('optimise');
    const commercialSelect = [
      ...new Set([
        '_id',
        'brand_id',
        'offer_name',
        'offer_name_display',
        'currency',
        'source',
        'offer_id',
        ...PARTNER_SYNC_COMMERCIAL_AUDIT_FIELDS,
        // #4969: the mode and typed rates the Manual fee flag reads.
        ...PROGRAM_FEE_FLAG_FIELDS,
        // #5438: the currency and both caps the currency guard reads.
        ...CAP_CURRENCY_GUARD_FIELDS,
      ]),
    ].join(' ');
    // #4969: once per run, and only while PROGRAM_MANUAL_FEE_ENABLED=1.
    const manualFeePercent = await manualFeeFlagPercent(this.feeRateModel);
    // #5438: read once per run; the capped programs whose currency it kept.
    const guardMode = capCurrencyGuardMode();
    const heldCurrencies: HeldCapCurrency[] = [];
    for (const campaign of campaigns) {
      const mapped = mapOptimiseCampaignToOffer(campaign);
      const offerId = mapped.offer_id as number;
      if (!Number.isFinite(offerId) || offerId === 0) continue;
      const built = buildManagedAffiliateSyncUpdate(
        'optimise',
        mapped,
        now,
        resolveConfiguredSyncMarket(process.env.OPTIMISE_MARKET),
      );
      if (!built) continue;
      // #3112 S3: the daily run keeps each stored programme's max_cap.
      const update = options.keepPayoutCap ? keepStoredPayoutCap(built) : built;
      ids.push(offerId);
      const offerFilter: Record<string, unknown> = {
        source: 'optimise',
        offer_id: offerId,
      };
      const before = (await this.offerModel
        .findOne(offerFilter)
        .select(commercialSelect)
        .lean()
        .exec()) as unknown as Record<string, unknown> | null;
      // #5438: a capped program keeps its currency (cap-currency-guard.ts).
      const currency = planCapCurrencyWrite(guardMode, before, update.$set);
      const written = await this.offerModel.updateOne(
        offerFilter,
        withCapCurrencyPlan(update, currency),
        { upsert: true },
      );
      // #3982: best-effort commercial history on refresh; never fails the sync.
      if (before && written.upsertedId == null) {
        const afterPatch = {
          ...currency.$set,
          ...(await settleCapCurrency(
            this.offerModel,
            currency,
            before,
            heldCurrencies,
          )),
        };
        await auditPartnerSyncCommercialChange(this.adminActivity, {
          actor: syncActor,
          before,
          afterPatch,
          now,
        });
        // #4969: a new partner rate above a Manual rate is flagged for ops.
        await flagManualMemberRateAfterPartnerSync(this.adminActivity, {
          actor: syncActor,
          before,
          afterPatch,
          feePercent: manualFeePercent,
          now,
        });
      }
    }
    await reportHeldCapCurrencies(this.adminActivity, this.opsAlerts, {
      source: 'optimise',
      actor: syncActor,
      held: heldCurrencies,
      now: new Date(),
      // #5438 slice 3: marks each record reported once it is out.
      offers: this.offerModel as never,
    });
    await this.hideMissingCampaigns(ids, complete);
    return {
      upserted: ids.length,
      // #3112: the auto-return needs this list's offer ids, same shape Involve
      // hands the provider after findAll.
      feedRows: ids.map((offer_id) => ({ offer_id })),
    };
  }

  /**
   * #3112 S1: hide the campaigns this list does not have, unless the
   * short-list guard refuses ("refuse to hide anything when the list is under
   * ~80% of the last good run; alert instead"). Saves why on each programme it
   * hides, audits it, and emails the live ones (when the email switch is on).
   */
  private async hideMissingCampaigns(
    ids: readonly number[],
    complete: boolean,
  ): Promise<void> {
    const now = new Date();
    const baseline = await readFeedBaseline(this.feedBaselines, 'optimise');
    const verdict = shortListVerdict({
      feedCount: new Set(ids).size,
      feedComplete: complete,
      baselineCount: baseline.count,
      baselineUnavailable: baseline.unavailable,
    });
    if (isFeedRefused(verdict)) {
      this.logger.warn(
        `Optimise catalogue sync hid nothing: short-list guard refused (${verdict.why}); ` +
          `list ${verdict.feedCount}, last good ${verdict.baselineCount ?? 'none'}`,
      );
      await recordFeedVerdict(this.feedBaselines, 'optimise', verdict, now);
      await dispatchCatalogueShortListAlert(this.opsAlerts, {
        source: 'optimise',
        why: verdict.why,
        feedCount: verdict.feedCount,
        baselineCount: verdict.baselineCount,
        minimumCount: verdict.minimumCount,
        now,
      });
      return;
    }
    // A transient empty pull never hides the whole catalogue (and `$nin: []`
    // would match every row).
    if (ids.length === 0) return;
    const actor = catalogueSyncActor('optimise');
    const hidden = await hideProgrammesMissingFromFeed({
      offerModel: this.offerModel,
      filter: {
        source: 'optimise',
        offer_id: mongoose.trusted({ $nin: [...ids] }),
      },
      patch: unavailableAffiliateSyncPatch(now),
      actor,
      now,
    });
    await recordFeedVerdict(this.feedBaselines, 'optimise', verdict, now);
    await auditCatalogueVisibility(this.adminActivity, {
      kind: 'hidden',
      reason: 'partner_dropped',
      actor,
      rows: hidden,
      now,
    });
    const live = hidden.filter((row) => row.live === true);
    await dispatchCatalogueVisibilityAlert(this.opsAlerts, {
      kind: 'hidden',
      source: 'optimise',
      programmeIds: live.map((row) => String(row._id)),
      names: live.map((row) => row.name),
      reason: 'partner_dropped',
      now,
    });
  }

  /** Live single-campaign lookup for the admin commission refresh. */
  async findOfferByOfferId(
    offerId: number,
    options: OfferLookupOptions = {},
  ): Promise<Record<string, unknown> | null> {
    if (!Number.isFinite(offerId)) return null;
    try {
      const { data } = await this.httpGet<OptimiseCampaign>(
        `/campaigns/${offerId}`,
        { contactId: this.contactId(), agencyId: this.agencyId() },
      );
      if (!data || typeof data !== 'object') return null;
      return mapOptimiseCampaignToOffer(data);
    } catch (error) {
      // #2881: a caller that must tell an outage from a delisting gets the
      // (already credential-free) request error; a 404 is an answered miss.
      if (options.throwOnRequestError && !isUpstreamNotFound(error)) {
        throw error;
      }
      // Live-lookup miss is non-fatal — leave the stored offer untouched.
      return null;
    }
  }

  private destinationHash(destination: string): string {
    if (!destination) return optimiseGeneralDestinationHash();
    return createHash('sha256').update(destination, 'utf8').digest('hex');
  }

  /**
   * #3054: the observe-only read the Shop now page fallback uses. The identity is
   * the one createTrackingLink reuses. Nothing is minted and no tap time is written.
   */
  async readCachedDestinationLink(req: {
    userId: string;
    offerId: number;
    merchantId: number;
    targetUrl: string;
  }): Promise<{ deeplink: string; recordTap?: () => void } | null> {
    const existing = await this.deeplinkModel
      .findOne({
        source: 'optimise',
        user_id: new Types.ObjectId(req.userId),
        offer_id: req.offerId,
        merchant_id: req.merchantId,
        destination_hash: this.destinationHash(req.targetUrl),
      })
      .lean()
      .exec();
    if (!existing?.deeplink) return null;
    return {
      deeplink: existing.deeplink,
      // #3054 (R2-L3): best effort, and only a mint-path fallback calls it.
      recordTap: () => this.appendTapTime(existing._id),
    };
  }

  /**
   * Mint (or reuse) a user-scoped Optimise tracking link. Reuse-first on the
   * shared Deeplink identity to avoid burning the 5rpm budget. The GoGoCash
   * userId is appended as `uid=` so it surfaces in the conversion's
   * `uniqueIds.uid` (attribution key is `assumed` pending Optimise confirmation).
   */
  async createTrackingLink(req: {
    userId: string;
    offerId: number;
    merchantId: number;
    targetUrl: string;
  }): Promise<{ deeplink: string } | null> {
    const userObjectId = new Types.ObjectId(req.userId);
    const destinationHash = this.destinationHash(req.targetUrl);
    const identity = {
      source: 'optimise',
      user_id: userObjectId,
      offer_id: req.offerId,
      merchant_id: req.merchantId,
      destination_hash: destinationHash,
    };

    const existing = await this.deeplinkModel.findOne(identity).lean().exec();
    if (existing?.deeplink) {
      this.appendTapTime(existing._id);
      return { deeplink: existing.deeplink };
    }

    const deeplinkUrl = await this.generateDeeplink(req.offerId, req.targetUrl);
    const tracked = appendOptimiseUid(deeplinkUrl, req.userId);
    if (!tracked) {
      throw new BadGatewayException({
        code: 'OPTIMISE_EMPTY_DEEPLINK',
        upstreamStatusCode: 502,
      });
    }

    const created = await this.deeplinkModel.create({
      ...identity,
      deeplink: tracked,
      destination_url: req.targetUrl || undefined,
      click_date: [new Date()],
    });
    return { deeplink: created.deeplink };
  }

  /**
   * #2873 — append this tap's time to a reused link, the way Involve pushes
   * `click_date`, so the missing-order tracer sees every tap and not only the
   * first. Best-effort and not awaited: a failed write must never delay or
   * fail the member's click-out.
   */
  private appendTapTime(rowId: unknown): void {
    if (!rowId) return;
    try {
      Promise.resolve(
        this.deeplinkModel.updateOne(
          { _id: rowId },
          { $push: { click_date: new Date() } },
        ),
      ).catch((error: unknown) => {
        this.logger.warn(
          `Optimise tap time not recorded: ${
            error instanceof Error ? error.message : 'unknown error'
          }`,
        );
      });
    } catch (error) {
      this.logger.warn(
        `Optimise tap time not recorded: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
    }
  }

  /** GET /campaigns/deeplink — pass pid (campaign) or url; returns deeplinkUrl. */
  private async generateDeeplink(
    offerId: number,
    targetUrl: string,
  ): Promise<string> {
    const params: Record<string, unknown> = {
      agencyId: this.agencyId(),
      aid: this.contactId(),
    };
    if (targetUrl) params.url = targetUrl;
    else params.pid = offerId;
    const { data } = await this.httpGet<{ deeplinkUrl?: string }>(
      '/campaigns/deeplink',
      params,
    );
    return typeof data?.deeplinkUrl === 'string' ? data.deeplinkUrl : '';
  }

  /** Fetch conversion range from GET /conversions/ respecting 5 req/min throttle. */
  /**
   * `options.maxPages` (#3110, the nightly re-read) caps the pages read: when
   * the partner still has more, this throws `OPTIMISE_CONVERSIONS_PAGE_CAP`
   * and returns nothing, so a capped month is a failed month, never a silent
   * partial one. Without it every page is read, as before.
   */
  async getConversions(
    startDate?: string,
    endDate?: string,
    options: { maxPages?: number } = {},
  ): Promise<Record<string, unknown>[]> {
    const all: Record<string, unknown>[] = [];
    let offset = 0;
    let pagesRead = 0;
    const params: Record<string, unknown> = {
      contactId: this.contactId(),
      agencyId: this.agencyId(),
      limit: OPTIMISE_PAGE_LIMIT,
    };
    if (startDate) params.startDate = startDate;
    if (endDate) params.endDate = endDate;

    for (;;) {
      if (options.maxPages !== undefined && pagesRead >= options.maxPages) {
        throw new Error('OPTIMISE_CONVERSIONS_PAGE_CAP');
      }
      pagesRead += 1;
      const { data, headers } = await this.httpGet<Record<string, unknown>[]>(
        '/conversions/',
        { ...params, offset },
      );
      const page = Array.isArray(data) ? data : [];
      for (const item of page) {
        const mapped = mapOptimiseConversionToConversionPayload(item);
        if (mapped) all.push(mapped);
      }
      const total = Number(
        headers['x-total-count'] ?? headers['X-Total-Count'],
      );
      offset += OPTIMISE_PAGE_LIMIT;
      if (page.length < OPTIMISE_PAGE_LIMIT) break;
      if (Number.isFinite(total) && offset >= total) break;
    }
    return all;
  }
}
