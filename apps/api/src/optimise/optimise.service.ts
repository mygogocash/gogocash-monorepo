import {
  BadGatewayException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash } from 'node:crypto';
import axios from 'axios';
import { type AnyBulkWriteOperation, Model, Types } from 'mongoose';
import { Offer } from 'src/offer/schemas/offer.schema';
import {
  buildManagedAffiliateSyncUpdate,
  resolveConfiguredSyncMarket,
  unavailableAffiliateSyncPatch,
} from 'src/affiliate/affiliate-commercial-sync';
import {
  isUpstreamNotFound,
  type OfferLookupOptions,
} from 'src/affiliate/affiliate-provider.interface';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import {
  appendOptimiseUid,
  mapOptimiseCampaignToOffer,
  mapOptimiseConversionToConversionPayload,
} from './optimise.mappers';
import {
  OptimiseGatewayThrottle,
  type OptimiseGatewayPriority,
} from './optimise-gateway-throttle';

const OPTIMISE_TIMEOUT_MS = 10_000;
const OPTIMISE_PAGE_LIMIT = 50;
const OPTIMISE_DEFAULT_BASE = 'https://public.api.optimisemedia.com/v1';
/** Deeplink identity hash sentinel for a general (no-destination) mint. */
const GENERAL_DESTINATION_SENTINEL = 'optimise-general-destination';

type OptimiseCampaign = Record<string, unknown>;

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
  /**
   * Account-wide 5 req/min budget shared by every replica and the worker
   * (Mongo `optimise:gateway`). See optimise-gateway-throttle.ts for the
   * interactive/background split and the per-process fallback.
   */
  private readonly gateway = new OptimiseGatewayThrottle();

  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Deeplink.name) private readonly deeplinkModel: Model<Deeplink>,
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

  /**
   * Authenticated GET. The key rides in the lowercase `apikey` header (verified
   * against the live Kong gateway — `x-api-key` / `Authorization` are rejected).
   * Never rethrow the raw axios error — its config echoes the apikey header.
   *
   * Every call first takes a slot from the shared gateway budget. An
   * `interactive` caller is a request (Shop Now mint, admin lookup) and gets
   * the retryable 502 at once when the bucket is empty; a `background` caller
   * (sync, conversions, rate refresh) may wait for a slot.
   */
  private async httpGet<T = unknown>(
    path: string,
    params: Record<string, unknown>,
    priority: OptimiseGatewayPriority,
  ): Promise<{ data: T; headers: Record<string, unknown> }> {
    await this.gateway.acquire(priority);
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
      const status =
        (error as { response?: { status?: number } })?.response?.status ?? 0;
      // Secret-leak-safe: build a fresh error carrying only the upstream code.
      throw new BadGatewayException({
        code: 'OPTIMISE_UPSTREAM_ERROR',
        upstreamStatusCode: status,
      });
    }
  }

  /** Page through GET /campaigns/ (publisher scope), respecting X-Total-Count. */
  async fetchAllCampaigns(): Promise<OptimiseCampaign[]> {
    const all: OptimiseCampaign[] = [];
    let offset = 0;
    for (;;) {
      const { data, headers } = await this.httpGet<OptimiseCampaign[]>(
        '/campaigns/',
        {
          contactId: this.contactId(),
          agencyId: this.agencyId(),
          limit: OPTIMISE_PAGE_LIMIT,
          offset,
        },
        'background',
      );
      const page = Array.isArray(data) ? data : [];
      all.push(...page);
      const total = Number(
        headers['x-total-count'] ?? headers['X-Total-Count'],
      );
      offset += OPTIMISE_PAGE_LIMIT;
      if (page.length < OPTIMISE_PAGE_LIMIT) break;
      if (Number.isFinite(total) && offset >= total) break;
    }
    return all;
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
   * approve/reject. `type`/`disabled` DO track upstream availability every pass,
   * matching Involve.
   */
  async syncOffers(): Promise<{ upserted: number }> {
    const campaigns = await this.fetchAllCampaigns();
    const ids: number[] = [];
    const upserts: AnyBulkWriteOperation<Offer>[] = [];
    for (const campaign of campaigns) {
      const mapped = mapOptimiseCampaignToOffer(campaign);
      const offerId = mapped.offer_id as number;
      if (!Number.isFinite(offerId) || offerId === 0) continue;
      const update = buildManagedAffiliateSyncUpdate(
        'optimise',
        mapped,
        new Date(),
        resolveConfiguredSyncMarket(process.env.OPTIMISE_MARKET),
      );
      if (!update) continue;
      ids.push(offerId);
      upserts.push({
        updateOne: {
          filter: { source: 'optimise', offer_id: offerId },
          update,
          upsert: true,
        },
      });
    }
    // One round trip instead of one per campaign. Same filters and updates as
    // the old per-row updateOne; `ordered` keeps pull order, so a campaign
    // listed twice still ends on its last version, and a re-run converges.
    if (upserts.length > 0) {
      await this.offerModel.bulkWrite(upserts, { ordered: true });
    }
    if (ids.length > 0) {
      await this.offerModel.updateMany(
        { source: 'optimise', offer_id: { $nin: ids } },
        { $set: unavailableAffiliateSyncPatch() },
      );
    }
    return { upserted: ids.length };
  }

  /**
   * Live single-campaign lookup: interactive by default (admin commission
   * refresh, brand integration sync), background for the daily rate refresh.
   * A busy gateway is a request error like any other: a non-fatal miss unless
   * the caller asked to see request errors.
   */
  async findOfferByOfferId(
    offerId: number,
    options: OfferLookupOptions = {},
  ): Promise<Record<string, unknown> | null> {
    if (!Number.isFinite(offerId)) return null;
    try {
      const { data } = await this.httpGet<OptimiseCampaign>(
        `/campaigns/${offerId}`,
        { contactId: this.contactId(), agencyId: this.agencyId() },
        options.background ? 'background' : 'interactive',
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
    return createHash('sha256')
      .update(destination || GENERAL_DESTINATION_SENTINEL, 'utf8')
      .digest('hex');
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
    // Shop Now request path: never wait for the gateway, fail fast instead.
    const { data } = await this.httpGet<{ deeplinkUrl?: string }>(
      '/campaigns/deeplink',
      params,
      'interactive',
    );
    return typeof data?.deeplinkUrl === 'string' ? data.deeplinkUrl : '';
  }

  /** Fetch conversion range from GET /conversions/ respecting 5 req/min throttle. */
  async getConversions(
    startDate?: string,
    endDate?: string,
  ): Promise<Record<string, unknown>[]> {
    const all: Record<string, unknown>[] = [];
    let offset = 0;
    const params: Record<string, unknown> = {
      contactId: this.contactId(),
      agencyId: this.agencyId(),
      limit: OPTIMISE_PAGE_LIMIT,
    };
    if (startDate) params.startDate = startDate;
    if (endDate) params.endDate = endDate;

    for (;;) {
      const { data, headers } = await this.httpGet<Record<string, unknown>[]>(
        '/conversions/',
        { ...params, offset },
        'background',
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
