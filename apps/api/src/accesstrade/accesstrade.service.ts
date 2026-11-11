import {
  BadGatewayException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash } from 'node:crypto';
import axios from 'axios';
import mongoose, { Model, Types } from 'mongoose';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  CAP_CURRENCY_GUARD_SELECT,
  capCurrencyGuardMode,
  type HeldCapCurrency,
  planCapCurrencyWrite,
  reportHeldCapCurrencies,
  settleCapCurrency,
  withCapCurrencyPlan,
} from 'src/affiliate/cap-currency-guard';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import type { CatalogueActor } from 'src/affiliate/catalogue-visibility';
import { Offer } from 'src/offer/schemas/offer.schema';
import {
  flagManualMemberRateAfterPartnerSync,
  manualFeeFlagPercent,
  PROGRAM_FEE_FLAG_FIELDS,
} from 'src/offer/program-fee-mode';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import {
  buildManagedAffiliateSyncUpdate,
  keepStoredPayoutCap,
  resolveConfiguredSyncMarket,
  unavailableAffiliateSyncPatch,
} from 'src/affiliate/affiliate-commercial-sync';
import {
  accesstradeProgrammeIntake,
  isProgrammeIntakeRulesEnabled,
} from 'src/affiliate/programme-intake-rules';
import {
  isUpstreamNotFound,
  type CatalogueSyncOptions,
  type OfferLookupOptions,
} from 'src/affiliate/affiliate-provider.interface';
import { hideProgrammesMissingFromFeed } from 'src/affiliate/catalogue-visibility';
import { memberTagUnavailable } from 'src/affiliate/member-tag';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';
import {
  buildAccesstradeProvisioningAuth,
  buildAccesstradePublisherJwt,
} from './accesstrade.auth';
import {
  mapAccesstradeCampaignToOffer,
  mapAccesstradeConversionToConversionPayload,
} from './accesstrade.mappers';

/** #4969: who the Manual fee flag names when this catalogue sync raises it. */
const ACCESSTRADE_SYNC_ACTOR: CatalogueActor = {
  type: 'system',
  id: 'catalogue-sync:accesstrade',
  label: 'AccessTrade catalogue sync',
};

const ACCESSTRADE_TIMEOUT_MS = 10_000;
const ACCESSTRADE_PAGE_LIMIT = 20;
/** Hard stop so a full-page partner feed cannot loop forever. 25 × 20 = 500. */
const ACCESSTRADE_MAX_PAGES = 25;
/** The member tag is the user's ObjectId hex, as the conversion mapper reads it back. */
const MEMBER_ID = /^[a-f0-9]{24}$/i;
/**
 * #3111 — fail-closed opt-in for the per-programme ended check. Only the
 * literal `1` runs it; unset, `0`, `true` and `' 1 '` leave the sync add-and-
 * refresh only (no hide from list absence).
 */
const ACCESSTRADE_ENDED_PROGRAMME_HIDE_ENV =
  'ACCESSTRADE_ENDED_PROGRAMME_HIDE_ENABLED';
/** Cap single-programme lookups per sync so a large stale set cannot hang the run. */
const ACCESSTRADE_ENDED_CHECK_MAX = 200;

function isAccesstradeEndedProgrammeHideEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env[ACCESSTRADE_ENDED_PROGRAMME_HIDE_ENV] === '1';
}

const ACCESSTRADE_ENDED_ACTOR = {
  type: 'system' as const,
  id: 'catalogue-sync:accesstrade',
  label: 'AccessTrade catalogue sync',
};

type AccesstradeItem = Record<string, unknown>;
type Provisioned = { userUid: string; secretKey: string };

/**
 * Accesstrade Global publisher network service: two-stage JWT auth + per-site
 * campaign discovery + custom-creative deeplink minting + offer upsert. Mirrors
 * OptimiseService/InvolveService behind the affiliate seam. Conversion
 * ingestion (money path) is deliberately NOT here.
 */
@Injectable()
export class AccesstradeService {
  private readonly logger = new Logger(AccesstradeService.name);
  private provisioned: Provisioned | null = null;

  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Deeplink.name) private readonly deeplinkModel: Model<Deeplink>,
    // #4969: the Manual fee flag's activity log and Fee Structure. Optional
    // only for hand-built specs; accesstrade.module.spec asserts both.
    @Optional() private readonly adminActivity?: AdminActivityService,
    @Optional()
    @InjectModel(FeeRate.name)
    private readonly feeRateModel?: Model<FeeRate>,
    // #5438: the held-currency alert. Optional only for hand-built specs;
    // accesstrade.module.spec asserts the module imports it.
    @Optional() private readonly opsAlerts?: OpsAlertService,
  ) {}

  private base(): string {
    return (
      process.env.ACCESSTRADE_API_BASE?.replace(/\/$/, '') ||
      'https://gurkha.accesstrade.in.th'
    );
  }
  private siteId(): string {
    return process.env.ACCESSTRADE_SITE_ID ?? '';
  }

  /** Stage 1: exchange username+password for { userUid, secretKey }. Cached. */
  private async provision(): Promise<Provisioned> {
    if (this.provisioned) return this.provisioned;
    const username = process.env.ACCESSTRADE_USERNAME ?? '';
    const password = process.env.ACCESSTRADE_PASSWORD ?? '';
    try {
      const res = await axios.get<{ userUid?: string; secretKey?: string }>(
        `${this.base()}/publishers/auth/${encodeURIComponent(username)}`,
        {
          headers: {
            Authorization: buildAccesstradeProvisioningAuth(username, password),
          },
          timeout: ACCESSTRADE_TIMEOUT_MS,
        },
      );
      const userUid = res.data?.userUid;
      const secretKey = res.data?.secretKey;
      if (!userUid || !secretKey) {
        throw new BadGatewayException({
          code: 'ACCESSTRADE_PROVISION_INVALID',
        });
      }
      this.provisioned = { userUid, secretKey };
      return this.provisioned;
    } catch (error) {
      if (error instanceof BadGatewayException) throw error;
      const status =
        (error as { response?: { status?: number } })?.response?.status ?? 0;
      // Leak-safe: never echo the provisioning header (derived from the password).
      throw new BadGatewayException({
        code: 'ACCESSTRADE_PROVISION_FAILED',
        upstreamStatusCode: status,
      });
    }
  }

  /** Stage 2: a fresh HS256 publisher JWT bearer for a call. */
  private async authHeaders(): Promise<Record<string, string>> {
    const { userUid, secretKey } = await this.provision();
    const iat = Math.floor(Date.now() / 1000);
    return {
      Authorization: `Bearer ${buildAccesstradePublisherJwt(userUid, secretKey, iat)}`,
      'X-Accesstrade-User-Type': 'publisher',
    };
  }

  private async httpGet<T = unknown>(
    path: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    try {
      const res = await axios.get<T>(`${this.base()}${path}`, {
        params,
        headers: await this.authHeaders(),
        timeout: ACCESSTRADE_TIMEOUT_MS,
      });
      return res.data;
    } catch (error) {
      if (error instanceof BadGatewayException) throw error;
      const status =
        (error as { response?: { status?: number } })?.response?.status ?? 0;
      throw new BadGatewayException({
        code: 'ACCESSTRADE_UPSTREAM_ERROR',
        upstreamStatusCode: status,
      });
    }
  }

  /**
   * Live gurkha returns a raw JSON array. The published docs also show a
   * `{ content: [] }` envelope. Reading only `.content` drops every row.
   */
  private unwrapCampaignPage(data: unknown): AccesstradeItem[] {
    if (Array.isArray(data)) return data as AccesstradeItem[];
    if (data && typeof data === 'object') {
      const content = (data as { content?: unknown }).content;
      if (Array.isArray(content)) return content as AccesstradeItem[];
    }
    return [];
  }

  private async fetchCampaignList(
    kind: 'affiliated' | 'unaffiliated',
  ): Promise<AccesstradeItem[]> {
    const all: AccesstradeItem[] = [];
    let page = 1;
    for (;;) {
      const data = await this.httpGet<unknown>(
        `/v1/publishers/me/sites/${this.siteId()}/campaigns/${kind}`,
        { limit: ACCESSTRADE_PAGE_LIMIT, page },
      );
      const content = this.unwrapCampaignPage(data);
      const firstId = Number(content[0]?.id);
      if (
        Number.isFinite(firstId) &&
        all.some((row) => Number(row.id) === firstId)
      ) {
        break;
      }
      all.push(...content);
      if (content.length < ACCESSTRADE_PAGE_LIMIT) break;
      if (page >= ACCESSTRADE_MAX_PAGES) break;
      page += 1;
    }
    return all;
  }

  /**
   * Affiliated first (mintable), then unaffiliated (discovery). Same id keeps
   * the affiliated row because that is the one that carries a tracking URL.
   * #3884: each row says which list it came from.
   */
  async fetchCampaignsWithAffiliation(): Promise<
    Array<{ item: AccesstradeItem; affiliated: boolean }>
  > {
    const affiliated = await this.fetchCampaignList('affiliated');
    const unaffiliated = await this.fetchCampaignList('unaffiliated');
    const seen = new Set<number>();
    const out: Array<{ item: AccesstradeItem; affiliated: boolean }> = [];
    const lists: ReadonlyArray<[AccesstradeItem[], boolean]> = [
      [affiliated, true],
      [unaffiliated, false],
    ];
    for (const [rows, isAffiliated] of lists) {
      for (const item of rows) {
        const id = Number(item?.id);
        if (!Number.isFinite(id) || id <= 0 || seen.has(id)) continue;
        seen.add(id);
        out.push({ item, affiliated: isAffiliated });
      }
    }
    return out;
  }

  /** The merged campaign list, in the same order, without the list marker. */
  async fetchAllCampaigns(): Promise<AccesstradeItem[]> {
    return (await this.fetchCampaignsWithAffiliation()).map(({ item }) => item);
  }

  /**
   * Sync discovered Accesstrade campaigns into the Offer store.
   *
   * The filter matches `source: 'accesstrade'` EXACTLY. Involve's sync widens to
   * `$in: ['involve', null]` because a source-less legacy document *is* an
   * Involve offer (offer.schema.ts defaults `source` to 'involve'); copying that
   * arm here would let an `offer_id` collision overwrite an Involve offer's
   * tracking link with an Accesstrade one.
   *
   * `status` is admin curation, not upstream state, so it rides `$setOnInsert`:
   * newly-seen campaigns seed to pending_review and a re-sync never reverts an
   * approve/reject. `type`/`disabled` still track upstream state each pass.
   *
   * NO LIST-ABSENCE SWEEP. Affiliated + unaffiliated is still a partial
   * catalogue: applied/rejected live on other lists. Sweeping "everything
   * absent from this union" would disable a campaign the moment it left
   * affiliated for a reason we do not model.
   *
   * #3111: with `ACCESSTRADE_ENDED_PROGRAMME_HIDE_ENABLED=1`, live programmes
   * missing from this run's list are checked one by one (`GET /v1/campaigns/{id}`);
   * only an answered "not found" hides. An outage never hides.
   *
   * #3884: with PROGRAMME_INTAKE_RULES_ENABLED=1 a campaign only on the
   * unaffiliated list is not inserted (see programme-intake-rules.ts); it still
   * never hides from list absence alone.
   */
  async syncOffers(
    options: CatalogueSyncOptions = {},
  ): Promise<{ upserted: number }> {
    // #3884: with the intake rules on, a campaign only on the unaffiliated
    // list (not approved) is never brought in; a stored one is still
    // refreshed. Off: every campaign is upserted exactly as before.
    const campaigns = isProgrammeIntakeRulesEnabled()
      ? await this.fetchCampaignsWithAffiliation()
      : (await this.fetchAllCampaigns()).map((item) => ({
          item,
          affiliated: true,
        }));
    const ids: number[] = [];
    // #4969: once per run, and only while PROGRAM_MANUAL_FEE_ENABLED=1.
    const manualFeePercent = await manualFeeFlagPercent(this.feeRateModel);
    // #5438: read once per run; the capped programs whose currency it kept.
    const guardMode = capCurrencyGuardMode();
    const heldCurrencies: HeldCapCurrency[] = [];
    for (const { item: campaign, affiliated } of campaigns) {
      const mapped = mapAccesstradeCampaignToOffer(campaign);
      const offerId = mapped.offer_id as number;
      if (!Number.isFinite(offerId) || offerId === 0) continue;
      const now = new Date();
      const built = buildManagedAffiliateSyncUpdate(
        'accesstrade',
        mapped,
        now,
        resolveConfiguredSyncMarket(process.env.ACCESSTRADE_MARKET),
      );
      if (!built) continue;
      // #3112 S3: the daily run keeps each stored programme's max_cap.
      const update = options.keepPayoutCap ? keepStoredPayoutCap(built) : built;
      ids.push(offerId);
      const filter = { source: 'accesstrade' as const, offer_id: offerId };
      // #4969: the Manual program this write refreshes, read only while the
      // switch is on, so an off run reads nothing more than before.
      const manualBefore =
        manualFeePercent === undefined
          ? null
          : await this.offerModel
              .findOne({ ...filter, fee_mode: 'manual' })
              .select(
                ['_id', 'brand_id', 'source', 'offer_id']
                  .concat(PROGRAM_FEE_FLAG_FIELDS)
                  .join(' '),
              )
              .lean()
              .exec();
      // #5438: the stored program the currency guard reads, only while the
      // guard is not off, so an off run reads nothing more than before.
      const guardBefore =
        guardMode === 'off'
          ? null
          : ((await this.offerModel
              .findOne(filter)
              .select(CAP_CURRENCY_GUARD_SELECT)
              .lean()
              .exec()) as unknown as Record<string, unknown> | null);
      const currency = planCapCurrencyWrite(
        guardMode,
        guardBefore,
        update.$set,
      );
      const written = await this.offerModel.updateOne(
        filter,
        withCapCurrencyPlan(update, currency),
        { upsert: accesstradeProgrammeIntake(affiliated).insert },
      );
      // A program the upsert inserted again (deleted since the guard read
      // it) was born with the partner's currency (`$setOnInsert`): there is
      // nothing to settle, and the row read is gone.
      const afterPatch = {
        ...currency.$set,
        ...(written?.upsertedId == null
          ? await settleCapCurrency(
              this.offerModel,
              currency,
              guardBefore,
              heldCurrencies,
            )
          : {}),
      };
      // #4969: a new partner rate above a Manual rate is flagged for ops.
      await flagManualMemberRateAfterPartnerSync(this.adminActivity, {
        actor: ACCESSTRADE_SYNC_ACTOR,
        before: manualBefore as unknown as Record<string, unknown> | null,
        afterPatch,
        feePercent: manualFeePercent,
        now,
      });
    }
    await reportHeldCapCurrencies(this.adminActivity, this.opsAlerts, {
      source: 'accesstrade',
      actor: ACCESSTRADE_SYNC_ACTOR,
      held: heldCurrencies,
      now: new Date(),
      // #5438 slice 3: marks each record reported once it is out.
      offers: this.offerModel as never,
    });
    await this.hideEndedProgrammes(ids);
    return { upserted: ids.length };
  }

  /**
   * #3111 — hide only programmes AccessTrade itself answers as gone.
   *
   * Candidates are customer-live AccessTrade rows missing from this run's
   * affiliated+unaffiliated union. Each one is looked up with
   * `GET /v1/campaigns/{id}` (`throwOnRequestError`): null (404) means ended
   * and may be hidden; any other failure is an outage and never hides; a
   * found campaign stays (it lives on a list we do not model). Off unless
   * `ACCESSTRADE_ENDED_PROGRAMME_HIDE_ENABLED=1`. An empty feed never checks
   * or hides (same safety as Optimise's empty `$nin`).
   */
  private async hideEndedProgrammes(feedIds: readonly number[]): Promise<void> {
    if (!isAccesstradeEndedProgrammeHideEnabled()) return;
    if (feedIds.length === 0) {
      this.logger.warn(
        'accesstrade_ended_check skipped=empty_feed (hid nothing)',
      );
      return;
    }
    const candidates = (await this.offerModel
      .find(
        {
          source: 'accesstrade',
          ...ACTIVE_OFFER_FILTER,
          tracking_liveness_skip_auto_hide: mongoose.trusted({ $ne: true }),
          offer_id: mongoose.trusted({ $nin: [...feedIds] }),
        },
        'offer_id',
      )
      .limit(ACCESSTRADE_ENDED_CHECK_MAX)
      .lean()) as Array<{ offer_id?: number }> | undefined;
    const rows = Array.isArray(candidates) ? candidates : [];
    const endedIds: number[] = [];
    let stillListed = 0;
    let lookupFailed = 0;
    for (const row of rows) {
      const offerId = Number(row.offer_id);
      if (!Number.isFinite(offerId) || offerId <= 0) continue;
      try {
        const found = await this.findOfferByOfferId(offerId, {
          throwOnRequestError: true,
        });
        if (found === null) {
          endedIds.push(offerId);
        } else {
          stillListed += 1;
        }
      } catch {
        lookupFailed += 1;
      }
    }
    if (endedIds.length === 0) {
      this.logger.log(
        `accesstrade_ended_check checked=${rows.length} ended=0 still_listed=${stillListed} lookup_failed=${lookupFailed}`,
      );
      return;
    }
    const now = new Date();
    const hidden = await hideProgrammesMissingFromFeed({
      offerModel: this.offerModel,
      filter: {
        source: 'accesstrade',
        offer_id: mongoose.trusted({ $in: endedIds }),
        tracking_liveness_skip_auto_hide: mongoose.trusted({ $ne: true }),
      },
      patch: unavailableAffiliateSyncPatch(now),
      actor: ACCESSTRADE_ENDED_ACTOR,
      now,
    });
    this.logger.log(
      `accesstrade_ended_check checked=${rows.length} ended=${endedIds.length} hidden=${hidden.length} still_listed=${stillListed} lookup_failed=${lookupFailed}`,
    );
  }

  async findOfferByOfferId(
    offerId: number,
    options: OfferLookupOptions = {},
  ): Promise<Record<string, unknown> | null> {
    if (!Number.isFinite(offerId)) return null;
    try {
      const data = await this.httpGet<AccesstradeItem>(
        `/v1/campaigns/${offerId}`,
        { siteId: this.siteId() },
      );
      if (!data || typeof data !== 'object') return null;
      return mapAccesstradeCampaignToOffer(data);
    } catch (error) {
      // #2881: a caller that must tell an outage from a delisting gets the
      // (already credential-free) request error; a 404 is an answered miss.
      if (options.throwOnRequestError && !isUpstreamNotFound(error)) {
        throw error;
      }
      return null;
    }
  }

  private destinationHash(destination: string): string {
    return createHash('sha256').update(destination, 'utf8').digest('hex');
  }

  /**
   * Mint (or reuse) a user-scoped tracking link.
   *
   * #3111 — every link is a custom creative carrying the member's uid in
   * `subIds`, the only AccessTrade link that tags the member. The creative
   * needs a landing page (live gurkha answers HTTP 400 to an empty one), so a
   * general click-out arrives with the shop's home page from the mint funnel.
   * There is no fallback: no landing page or no member id means no link. The
   * quicklink this used to fall back to carries no member tag, so an order
   * made through it could never reach the member.
   *
   * Reuse-first on the Deeplink identity to avoid re-creating creatives, but
   * only a row that stores the same landing page: a creative always records
   * it, while an old quicklink row has none and is never handed out again.
   */
  async createTrackingLink(req: {
    userId: string;
    offerId: number;
    merchantId: number;
    targetUrl: string;
  }): Promise<{ deeplink: string } | null> {
    const landingUrl = safeTrackingUrlOrNull(req.targetUrl);
    if (!landingUrl || !MEMBER_ID.test(String(req.userId ?? ''))) {
      throw memberTagUnavailable();
    }
    const identity = {
      source: 'accesstrade',
      user_id: new Types.ObjectId(req.userId),
      offer_id: req.offerId,
      merchant_id: req.merchantId,
      destination_hash: this.destinationHash(landingUrl),
    };

    const existing = await this.deeplinkModel.findOne(identity).lean().exec();
    if (existing?.deeplink) {
      if (existing.destination_url !== landingUrl) {
        // Same identity, different (or no) landing page: not a creative made
        // for this member and page, so it cannot be proven to carry the tag.
        throw memberTagUnavailable();
      }
      this.appendTapTime(existing._id);
      return { deeplink: existing.deeplink };
    }

    const affiliateLink = await this.createCustomCreative({
      userId: req.userId,
      offerId: req.offerId,
      targetUrl: landingUrl,
    });
    if (!affiliateLink) {
      throw new BadGatewayException({ code: 'ACCESSTRADE_EMPTY_DEEPLINK' });
    }

    const created = await this.deeplinkModel.create({
      ...identity,
      deeplink: affiliateLink,
      destination_url: landingUrl,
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
          `AccessTrade tap time not recorded: ${
            error instanceof Error ? error.message : 'unknown error'
          }`,
        );
      });
    } catch (error) {
      this.logger.warn(
        `AccessTrade tap time not recorded: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
    }
  }

  /**
   * #3054: the member's existing creative for this landing page, read only.
   * Nothing is created and no tap time is written. The Shop now page fallback
   * reads this before it asks for a full mint.
   */
  async readCachedDestinationLink(req: {
    userId: string;
    offerId: number;
    merchantId: number;
    targetUrl?: string;
  }): Promise<{ deeplink: string; recordTap?: () => void } | null> {
    const landingUrl = safeTrackingUrlOrNull(req.targetUrl ?? '');
    if (!landingUrl || !MEMBER_ID.test(String(req.userId ?? ''))) return null;
    const existing = await this.deeplinkModel
      .findOne({
        source: 'accesstrade',
        user_id: new Types.ObjectId(req.userId),
        offer_id: req.offerId,
        merchant_id: req.merchantId,
        destination_hash: this.destinationHash(landingUrl),
      })
      .lean()
      .exec();
    if (!existing?.deeplink || existing.destination_url !== landingUrl) {
      return null;
    }
    return {
      deeplink: existing.deeplink,
      // #3054 (R2-L3): best effort, and only a mint-path fallback calls it.
      recordTap: () => this.appendTapTime(existing._id),
    };
  }

  /** POST a custom creative carrying the userId in subIds; returns affiliateLink. */
  private async createCustomCreative(req: {
    userId: string;
    offerId: number;
    targetUrl: string;
  }): Promise<string> {
    try {
      const res = await axios.post<{ affiliateLink?: string }>(
        `${this.base()}/v1/publishers/me/sites/${this.siteId()}/campaigns/${req.offerId}/creatives/custom`,
        {
          landingUrl: req.targetUrl,
          imageUrl: '',
          anchorText: '',
          name: `gogocash-${req.userId}-${req.offerId}`,
          subIds: [{ label: 'uid', value: req.userId, name: 'uid' }],
        },
        { headers: await this.authHeaders(), timeout: ACCESSTRADE_TIMEOUT_MS },
      );
      return typeof res.data?.affiliateLink === 'string'
        ? res.data.affiliateLink
        : '';
    } catch (error) {
      const status =
        (error as { response?: { status?: number } })?.response?.status ?? 0;
      throw new BadGatewayException({
        code: 'ACCESSTRADE_CREATIVE_FAILED',
        upstreamStatusCode: status,
      });
    }
  }

  /** Fetch conversion report from GET /v1/publishers/me/reports/conversion. */
  /**
   * `options.maxPages` (#3110, the nightly re-read) caps the pages read: when
   * the partner still has more, this throws `ACCESSTRADE_CONVERSIONS_PAGE_CAP`
   * and returns nothing, so a capped month is a failed month, never a silent
   * partial one. Without it every page is read, as before.
   */
  async getConversions(
    startDate?: string,
    endDate?: string,
    options: { maxPages?: number } = {},
  ): Promise<Record<string, unknown>[]> {
    const all: Record<string, unknown>[] = [];
    let page = 1;
    const params: Record<string, unknown> = {
      limit: ACCESSTRADE_PAGE_LIMIT,
    };
    if (startDate) params.since = startDate;
    if (endDate) params.until = endDate;

    for (;;) {
      if (options.maxPages !== undefined && page > options.maxPages) {
        throw new Error('ACCESSTRADE_CONVERSIONS_PAGE_CAP');
      }
      const data = await this.httpGet<{ content?: Record<string, unknown>[] }>(
        `/v1/publishers/me/reports/conversion`,
        { ...params, page },
      );
      const content = Array.isArray(data?.content) ? data.content : [];
      for (const item of content) {
        const mapped = mapAccesstradeConversionToConversionPayload(item);
        if (mapped) all.push(mapped);
      }
      if (content.length < ACCESSTRADE_PAGE_LIMIT) break;
      page += 1;
    }
    return all;
  }
}
