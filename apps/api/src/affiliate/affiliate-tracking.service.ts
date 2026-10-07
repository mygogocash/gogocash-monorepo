import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { Offer } from 'src/offer/schemas/offer.schema';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';
import {
  TrackingTapContext,
  TrackingTapService,
} from 'src/tracking-tap/tracking-tap.service';
import type { TapClient } from 'src/tracking-tap/tap-client';

import { AffiliateNetworkProvider } from './affiliate-provider.interface';
import { AffiliateProviderRegistry } from './affiliate-provider.registry';
import { CreateTrackingLinkDto } from './dto/create-tracking-link.dto';
import {
  AFFILIATE_DESTINATION_UNVERIFIED_CODE,
  isUnverifiedProductDeeplinkRequest,
} from './product-deeplink-policy';
import { SHOP_NOW_PAGE_REFUSED_CODE } from './shop-now-url';
import {
  belongsToAuthoritativeHost,
  reviewedMerchantAuthorities,
} from './merchant-authorities';
import {
  BACKUP_MIN_REMAINING_MS,
  BACKUP_STATUS_WINDOW_MS,
  BackupMintRequest,
  BackupPartnerResolver,
  isBackupPartnerEnabled,
  qualifiesForBackup,
} from './backup-partner';

/** Cap on the backup lookup during a status poll (cache-only path). */
const BACKUP_STATUS_LOOKUP_MS = 500;

// Re-exported: this module was its home before #1835 moved it somewhere loadable without the
// service, and the mint's own suite still imports it from here.
export { reviewedMerchantAuthorities };

/** Wave A — refuse non-positive / non-finite mint triples before catalogue lookup. */
function isFinitePositiveMintId(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** A request validated against the catalogue, with its provider resolved. */
type ResolvedMintTarget = {
  provider: AffiliateNetworkProvider;
  offer: Pick<
    Offer,
    'offer_id' | 'merchant_id' | 'tracking_link' | 'preview_url'
  > &
    Partial<Pick<Offer, 'merchant_domains' | 'shop_now_url'>>;
  providerTargetUrl: string | undefined;
};

/**
 * Host for a diagnostic log line, never the full URL — a product link carries
 * query parameters that can identify the member.
 */
function hostOrUnparseable(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '(unparseable)';
  }
}

/**
 * #1331 — the answer to one mint attempt. `pending` means the provider mint is
 * still running server-side and the caller should poll `readMintStatus`; it is
 * NOT a failure and never means "no link".
 */
export type MintAttemptOutcome =
  { status: 'ready'; deeplink: string } | { status: 'pending' };

@Injectable()
export class AffiliateTrackingService {
  private readonly logger = new Logger(AffiliateTrackingService.name);

  /**
   * #1835 — offers already warned about having no reviewed merchant domains.
   *
   * Warn-once per offer per process, NOT per mint. `resolveMintTarget` is
   * reached on every click-out and on every mint status poll, so a plain warn
   * here would bill Railway log volume in proportion to member traffic — the
   * same argument the partial-drop branch below already makes for staying at
   * debug. This set makes the emission proportional to the CATALOGUE instead:
   * bounded above by the active offers times the source enum, and populated
   * lazily as each offer is first clicked rather than in a burst at boot.
   *
   * An instance field rather than a module constant, so Nest's one-singleton-
   * per-process scope gives the production semantics while each `build()` in
   * the spec starts empty and tests stay order-independent.
   */
  private readonly unreviewedAuthorityWarned = new Set<string>();

  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    private readonly providers: AffiliateProviderRegistry,
    // #2873 — optional: an unwired recorder means "not recorded", never a
    // failed click-out.
    @Optional() private readonly trackingTaps?: TrackingTapService,
    // #2880 — optional: unwired (or BACKUP_PARTNER_ENABLED off) means no
    // backup partner, exactly the pre-#2880 behaviour.
    @Optional() private readonly backupPartners?: BackupPartnerResolver,
  ) {}

  /**
   * #2880 — backup mints in flight in this process, keyed by member + backup
   * link + destination. A duplicate tap joins the running mint instead of
   * starting a second one. Across instances the providers' own per-member
   * link reuse (Involve ledger, AccessTrade/Optimise deeplink rows) applies.
   */
  private readonly backupMints = new Map<string, Promise<string>>();

  /** Best-effort: the recorder can never throw into the mint path. */
  private recordTapFailure(tap: TrackingTapContext, error: unknown): void {
    try {
      this.trackingTaps?.recordFailure(tap, error);
    } catch {
      // Recording is telemetry; the member's answer is unaffected.
    }
  }

  /**
   * #3109 — stamp `aff_sub3=t_<id>` and record the tap at the moment we hand
   * the member a deeplink (ready mint or status poll). Failures stay on
   * {@link recordTapFailure}.
   */
  private deliverTap(tap: TrackingTapContext, deeplink: string): string {
    try {
      return this.trackingTaps
        ? this.trackingTaps.deliverDeeplink(tap, deeplink)
        : deeplink;
    } catch {
      return deeplink;
    }
  }

  async mintForUser(
    request: CreateTrackingLinkDto,
    userId: string,
    client?: TapClient,
  ): Promise<{ deeplink: string }> {
    const tap: TrackingTapContext = {
      flow: 'affiliate_tracking_link',
      partner: request.source,
      userId,
      offerId: request.offer_id,
      merchantId: request.merchant_id,
      startedAtMs: Date.now(),
      client,
    };
    try {
      const target = await this.resolveMintTarget(request);
      const deeplink = await this.mintWithResolvedTarget(target, userId);
      return { deeplink: this.deliverTap(tap, deeplink) };
    } catch (error) {
      this.recordTapFailure(tap, error);
      throw error;
    }
  }

  /**
   * #1331 — mint, but answer within `budgetMs` even when the provider is slow.
   *
   * The member's click-out used to block on the full Involve round trip
   * (auth + /deeplink/generate, seconds to tens of seconds) while the client
   * gave up at 2.5s and showed "Cashback tracking did not activate in time".
   * Here the mint keeps running server-side past the budget — it still persists
   * to the durable destination cache, and concurrent callers still coalesce onto
   * it — so the caller can answer 202 and poll {@link readMintStatus} instead of
   * walling the member.
   *
   * Resolution (offer lookup, host checks) runs BEFORE the race, so a real
   * rejection (400 unavailable offer / bad host, 503 disabled provider) still
   * surfaces as an error rather than masquerading as `pending`.
   *
   * A provider that cannot be polled (no `readCachedTrackingLink`) keeps the old
   * blocking contract: answering `pending` for it would strand the client
   * polling something it can never read.
   */
  async mintForUserWithinBudget(
    request: CreateTrackingLinkDto,
    userId: string,
    budgetMs: number,
    /** #3096 — the app build from `readTapClient(req)`; tap row only. */
    client?: TapClient,
  ): Promise<MintAttemptOutcome> {
    // #2873 — one tap row per attempt. A catalogue refusal is recorded here;
    // the mint's own outcome is recorded whenever it settles, including after
    // this request has already answered `pending`.
    const startedAtMs = Date.now();
    // #2880 — a backup attempt must answer by this instant, so the backup
    // never pushes the response past the budget the primary alone had.
    const backupDeadline = startedAtMs + budgetMs;
    const tap: TrackingTapContext = {
      flow: 'affiliate_tracking_link',
      partner: request.source,
      userId,
      offerId: request.offer_id,
      merchantId: request.merchant_id,
      startedAtMs,
      client,
    };
    let target: ResolvedMintTarget;
    try {
      target = await this.resolveMintTarget(request);
    } catch (error) {
      this.recordTapFailure(tap, error);
      return this.backupOrThrow(request, userId, error, backupDeadline, client);
    }
    const mint = this.mintWithResolvedTarget(target, userId);
    if (typeof target.provider.readCachedTrackingLink !== 'function') {
      try {
        return {
          status: 'ready',
          deeplink: this.deliverTap(tap, await mint),
        };
      } catch (error) {
        return this.backupOrThrow(
          request,
          userId,
          error,
          backupDeadline,
          client,
        );
      }
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      let outcome: MintAttemptOutcome;
      try {
        outcome = await Promise.race<MintAttemptOutcome>([
          mint.then((deeplink) => ({
            status: 'ready' as const,
            deeplink: this.deliverTap(tap, deeplink),
          })),
          new Promise<MintAttemptOutcome>((resolve) => {
            timer = setTimeout(() => resolve({ status: 'pending' }), budgetMs);
          }),
        ]);
      } catch (error) {
        // The primary failed while the member was still waiting. A pending
        // mint never reaches here, so a backup can never race a primary that
        // might still succeed.
        return await this.backupOrThrow(
          request,
          userId,
          error,
          backupDeadline,
          client,
        );
      }
      if (outcome.status === 'pending') {
        // #3109 — success is recorded when the poll hands out the link.
        // A later failure still needs a tap row (no deeplink to stamp).
        mint.catch((error: unknown) => {
          this.recordTapFailure(tap, error);
          this.logger.warn(
            `Background affiliate mint failed after the response budget (offer_id=${request.offer_id}, source=${request.source}): ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        });
      }
      return outcome;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * #1331 — cache-only status read for the mint poll. `pending` means "not
   * minted yet" (keep polling until the caller's deadline); it deliberately
   * cannot distinguish "still running" from "failed", because the failure path
   * leaves no cache row. The client bounds the poll and falls back to its own
   * retryable wall, which is why this stays a pure observation.
   */
  async readMintStatus(
    request: CreateTrackingLinkDto,
    userId: string,
    client?: TapClient,
  ): Promise<MintAttemptOutcome> {
    const deliver = (deeplink: string, partner: string): string =>
      this.deliverTap(
        {
          flow: 'affiliate_tracking_link',
          partner,
          userId,
          offerId: request.offer_id,
          merchantId: request.merchant_id,
          startedAtMs: Date.now(),
          client,
        },
        deeplink,
      );
    let primary: MintAttemptOutcome;
    try {
      primary = await this.readPrimaryMintStatus(request, userId);
    } catch (error) {
      // #2880 — the primary may be paused or unpollable while the backup this
      // tap started is still minting. Only a recent primary failure opens it.
      const backup = await this.readBackupMintStatus(request, userId);
      if (backup?.status === 'ready') {
        return {
          status: 'ready',
          deeplink: deliver(backup.deeplink, request.source),
        };
      }
      if (backup) return backup;
      throw error;
    }
    if (primary.status === 'ready') {
      return {
        status: 'ready',
        deeplink: deliver(primary.deeplink, request.source),
      };
    }
    const backup = await this.readBackupMintStatus(request, userId);
    if (backup?.status === 'ready') {
      return {
        status: 'ready',
        deeplink: deliver(backup.deeplink, request.source),
      };
    }
    return backup ?? { status: 'pending' };
  }

  private async readPrimaryMintStatus(
    request: CreateTrackingLinkDto,
    userId: string,
  ): Promise<MintAttemptOutcome> {
    const target = await this.resolveMintTarget(request);
    return this.readCachedStatus(target, userId);
  }

  private async readCachedStatus(
    target: ResolvedMintTarget,
    userId: string,
  ): Promise<MintAttemptOutcome> {
    const readCached = target.provider.readCachedTrackingLink;
    if (typeof readCached !== 'function') {
      throw new ServiceUnavailableException(
        'Affiliate tracking status is unavailable for this network',
      );
    }
    const cached = await readCached.call(target.provider, {
      userId,
      offerId: Number(target.offer.offer_id),
      merchantId: Number(target.offer.merchant_id),
      targetUrl: target.providerTargetUrl,
    });
    if (!cached) return { status: 'pending' };
    return {
      status: 'ready',
      deeplink: this.assertTrustedMintedLink(target, cached.deeplink),
    };
  }

  /**
   * #2880 — the backup's cached link for a status poll, or `null` to keep the
   * poll's pre-#2880 answer. Cache-only like the primary read: no provider
   * call, no mint. Gated on the member's latest primary tap on this link
   * having failed within {@link BACKUP_STATUS_WINDOW_MS}, so an older backup
   * link is never handed out while a primary mint is merely slow.
   */
  private async readBackupMintStatus(
    request: CreateTrackingLinkDto,
    userId: string,
  ): Promise<MintAttemptOutcome | null> {
    if (!isBackupPartnerEnabled() || !this.backupPartners) return null;
    try {
      const failedRecently = await this.trackingTaps?.hasRecentFailure(
        userId,
        request.source,
        request.offer_id,
        BACKUP_STATUS_WINDOW_MS,
      );
      if (!failedRecently) return null;
      const backup = await this.backupPartners.findBackup(
        request,
        BACKUP_STATUS_LOOKUP_MS,
      );
      if (!backup) return null;
      const target = await this.resolveMintTarget(backup);
      if (typeof target.provider.readCachedTrackingLink !== 'function') {
        return null;
      }
      const outcome = await this.readCachedStatus(target, userId);
      return outcome.status === 'ready' ? outcome : null;
    } catch {
      return null;
    }
  }

  /**
   * #2880 — the same tap, retried ONCE through the backup partner.
   *
   * Throws `primaryError` unchanged (the member's pre-#2880 answer) unless the
   * flag is on, the failure is the partner's (see `qualifiesForBackup`),
   * enough of the budget remains, a backup link exists and the backup mints in
   * time. A pollable backup that outlives the budget answers `pending`; the
   * status poll then finds its link through {@link readBackupMintStatus}.
   */
  private async backupOrThrow(
    request: CreateTrackingLinkDto,
    userId: string,
    primaryError: unknown,
    deadline: number,
    client?: TapClient,
  ): Promise<MintAttemptOutcome> {
    if (
      !isBackupPartnerEnabled() ||
      !this.backupPartners ||
      !qualifiesForBackup(primaryError)
    ) {
      throw primaryError;
    }
    const remaining = deadline - Date.now();
    if (remaining < BACKUP_MIN_REMAINING_MS) throw primaryError;
    const backup = await this.backupPartners.findBackup(request, remaining);
    if (!backup) throw primaryError;

    const tap: TrackingTapContext = {
      flow: 'affiliate_tracking_link_backup',
      partner: backup.source,
      userId,
      offerId: backup.offer_id,
      merchantId: backup.merchant_id,
      startedAtMs: Date.now(),
      client,
    };
    let pollable = false;
    const attempt = (async () => {
      const target = await this.resolveMintTarget(backup);
      pollable = typeof target.provider.readCachedTrackingLink === 'function';
      return this.singleFlightBackupMint(backup, userId, target);
    })();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const outcome = await Promise.race<'late' | { deeplink: string }>([
        attempt.then((deeplink) => ({
          deeplink: this.deliverTap(tap, deeplink),
        })),
        new Promise<'late'>((resolve) => {
          timer = setTimeout(
            () => resolve('late'),
            Math.max(0, deadline - Date.now()),
          );
        }),
      ]);
      if (outcome === 'late') {
        attempt.catch((error: unknown) => {
          this.recordTapFailure(tap, error);
          this.logger.warn(
            `Background backup mint failed after the response budget (offer_id=${backup.offer_id}, source=${backup.source}): ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        });
        if (pollable) return { status: 'pending' };
        throw primaryError;
      }
      this.logger.log(
        `Backup partner used (primary ${request.source}:${request.offer_id} -> ${backup.source}:${backup.offer_id}). #2880`,
      );
      return { status: 'ready', deeplink: outcome.deeplink };
    } catch (error) {
      if (error === primaryError) throw error;
      this.recordTapFailure(tap, error);
      this.logger.warn(
        `Backup partner mint failed (primary ${request.source}:${request.offer_id} -> ${backup.source}:${backup.offer_id}): ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
      throw primaryError;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private singleFlightBackupMint(
    backup: BackupMintRequest,
    userId: string,
    target: ResolvedMintTarget,
  ): Promise<string> {
    const key = [
      userId,
      backup.source,
      backup.offer_id,
      backup.merchant_id,
      target.providerTargetUrl ?? '',
    ].join('|');
    const running = this.backupMints.get(key);
    if (running) return running;
    const mint = this.mintWithResolvedTarget(target, userId).finally(() => {
      this.backupMints.delete(key);
    });
    this.backupMints.set(key, mint);
    return mint;
  }

  /** The provider call + trust check, once a target is resolved. */
  private async mintWithResolvedTarget(
    target: ResolvedMintTarget,
    userId: string,
  ): Promise<string> {
    const minted = await target.provider.mintTrackingLink({
      userId,
      offerId: Number(target.offer.offer_id),
      merchantId: Number(target.offer.merchant_id),
      targetUrl: target.providerTargetUrl,
    });
    return this.assertTrustedMintedLink(target, minted.deeplink);
  }

  private assertTrustedMintedLink(
    target: ResolvedMintTarget,
    deeplink: unknown,
  ): string {
    const safe = safeTrackingUrlOrNull(deeplink);
    if (
      !safe ||
      !target.provider.isTrustedTrackingLink(safe, target.offer.tracking_link)
    ) {
      throw new ServiceUnavailableException({
        message: 'Affiliate provider returned an invalid tracking link',
        // #2880: a stable code so the backup-partner switch can recognise it.
        code: 'PROVIDER_INVALID_LINK',
      });
    }
    return safe;
  }

  /**
   * Validate the request against the catalogue and pick the provider — shared by
   * the mint and the status read so both derive the SAME `providerTargetUrl`.
   * That value feeds the provider's destination identity (and therefore the
   * cache key), so a status read computing it differently would poll a row the
   * mint never writes.
   */
  private async resolveMintTarget(
    request: CreateTrackingLinkDto,
  ): Promise<ResolvedMintTarget> {
    if (
      !isFinitePositiveMintId(request.offer_id) ||
      !isFinitePositiveMintId(request.merchant_id)
    ) {
      throw new BadRequestException({
        message: 'Affiliate mint identity is invalid',
        code: 'MINT_IDENTITY_INVALID',
      });
    }
    const targetUrl = request.deeplink.trim()
      ? safeTrackingUrlOrNull(request.deeplink)
      : undefined;
    if (request.deeplink.trim() && !targetUrl) {
      throw new BadRequestException(
        'deeplink must be empty or a safe HTTP(S) URL',
      );
    }
    const sourceFilter: Record<string, unknown> =
      request.source === 'involve'
        ? {
            $or: [{ source: 'involve' }, { source: { $exists: false } }],
          }
        : { source: request.source };
    const offer = await this.offerModel
      .findOne({
        ...sourceFilter,
        offer_id: request.offer_id,
        merchant_id: request.merchant_id,
        ...ACTIVE_OFFER_FILTER,
      })
      .select(
        'source offer_id merchant_id preview_url tracking_link merchant_domains shop_now_url',
      )
      .lean();
    if (!offer) {
      // A brand created through admin's "Paste tracking URL" mode is stored as
      // `source: 'manual'` with `sync_mode: 'manual'` (brand.service.ts —
      // attachIntegrationInSession), and the registry has no provider for it.
      // Such a row is `status: 'approved'` and not disabled, so it renders to
      // customers and passes every curation gate — but the lookup above misses,
      // because the caller asks for the partner network the brand advertises.
      // The generic refusal conflated that with a genuinely absent offer, the
      // same conflation #1503 split for `missing_row`. Name it instead.
      //
      // Failure path only, so it costs nothing on a healthy mint. It cannot use
      // the unique `{source, offer_id}` index (source is the prefix and is
      // exactly what we must not constrain here), but the offer catalogue is
      // operator-curated and bounded in the low thousands, not user-scale.
      const unmanaged = await this.offerModel
        .findOne({
          offer_id: request.offer_id,
          merchant_id: request.merchant_id,
        })
        .select('source')
        .lean();
      if (
        unmanaged &&
        !this.providers.providerFor(String(unmanaged.source ?? ''))
      ) {
        throw new BadRequestException({
          message:
            'Affiliate offer is a manual integration with no partner network to mint from',
          code: 'OFFER_MANUAL_NO_PROVIDER',
        });
      }
      if (unmanaged) {
        throw new BadRequestException({
          message: 'Affiliate offer is not available',
          code: 'OFFER_NOT_ACTIVE',
        });
      }
      throw new BadRequestException({
        message: 'Affiliate offer is not available',
        code: 'OFFER_NOT_AVAILABLE',
      });
    }
    const storedTrackingLink = safeTrackingUrlOrNull(offer.tracking_link);
    // Current no-code coupons expose the catalog tracking link as their public
    // destination. Treat that exact server-owned value as a general mint, not
    // as a caller-selected merchant product URL (and never feed a provider
    // redirect back into the provider as its own target).
    const requestedTargetUrl =
      targetUrl && storedTrackingLink === targetUrl ? undefined : targetUrl;
    // #3054: a general mint (no product picked) opens the offer's Shop now
    // page when an admin set one, instead of the network's default link, which
    // opened TikTok's web page rather than a product on iPhone. The page passes
    // the same host and device checks below as a member's product URL.
    const storedShopNowUrl = requestedTargetUrl
      ? undefined
      : typeof offer.shop_now_url === 'string'
        ? offer.shop_now_url.trim()
        : undefined;
    const shopNowUrl = storedShopNowUrl
      ? safeTrackingUrlOrNull(storedShopNowUrl)
      : undefined;
    if (shopNowUrl === null) {
      // Saves are checked, so only a write outside the admin API lands here.
      // Refuse rather than fall back to the default link the page replaces.
      this.logger.warn(
        `Offer ${request.offer_id} has a Shop now page that is not a safe web link. Fix or clear shop_now_url. #3054`,
      );
      throw new BadRequestException({
        message: 'The Shop now page for this offer is not a valid link',
        code: SHOP_NOW_PAGE_REFUSED_CODE,
      });
    }
    const providerTargetUrl = requestedTargetUrl ?? shopNowUrl;
    const { authorities, discarded, fellBack } = reviewedMerchantAuthorities(
      request.source,
      offer,
    );
    if (discarded.length > 0) {
      const dropped = `Offer ${request.offer_id} merchant_domains dropped ${discarded.length} invalid entr${discarded.length === 1 ? 'y' : 'ies'}: ${discarded.join(', ')}`;
      // Two states now, not three. This used to carry a middle branch for
      // "fell back to preview_url", which existed because `authorities` was
      // empty ONLY for accesstrade. #1516 made every source fail closed, so
      // `fellBack` always implies an empty authority list and that branch
      // became unreachable — removed rather than left to read as live.
      //
      // The remaining split still matters: a total drop means the operator must
      // fix merchant_domains before any product link works, while a partial one
      // leaves the offer minting.
      if (authorities.length === 0) {
        this.logger.warn(
          `${dropped} — no merchant authority remains, so EVERY product URL will be rejected. Fix merchant_domains; preview_url is deliberately not consulted for any source (#1516).`,
        );
      } else {
        // Partial drop: the offer still mints, so this is not a failure — and a
        // member-triggerable warn on a healthy path would bill Railway log
        // volume on every click-out AND every status poll (both reach here via
        // resolveMintTarget). Keep it at debug; the surviving entries can still
        // be masking a typo, but nothing is broken yet.
        this.logger.debug(
          `${dropped} — ${authorities.length} entr${authorities.length === 1 ? 'y' : 'ies'} still valid, so the offer keeps minting.`,
        );
      }
    } else if (fellBack) {
      // #1835 — the state this whole block could not report. Nothing was
      // DISCARDED because nothing was CONFIGURED, so `discarded` is empty and
      // every branch above is skipped. Measured 2026-08-15, that is not an edge
      // case: `merchant_domains` is absent from all 262 offer documents, so
      // this is the path all 187 mintable offers take, and it has been silent
      // since the field shipped.
      //
      // Counted, not narrated — see `unreviewedAuthorityWarned` for why this
      // fires once per offer instead of once per mint.
      const key = `${request.source}:${request.offer_id}`;
      if (!this.unreviewedAuthorityWarned.has(key)) {
        this.unreviewedAuthorityWarned.add(key);
        // One message, not two. This used to split on whether a preview_url
        // fallback survived, because a non-accesstrade offer got
        // `[offer.preview_url]` here. #1516 made the fallback fail closed for
        // every source, so there is exactly one outcome left to report.
        this.logger.warn(
          `Offer ${request.offer_id} (${request.source}) has no reviewed merchant_domains, so it authorizes no product URL at all and EVERY product link will be rejected. Set merchant_domains; preview_url is deliberately not consulted (#1516). General click-outs still mint. #1835 (once per offer per process)`,
        );
      }
    }
    if (
      providerTargetUrl &&
      !belongsToAuthoritativeHost(providerTargetUrl, authorities)
    ) {
      // Host only, never the full URL: a product link carries query parameters
      // that can identify the member. The host is the whole diagnostic anyway.
      //
      // The authority list goes through the same helper so both sides of the
      // comparison are hosts. `safeTrackingUrlOrNull` returns its input
      // verbatim, so the raw list would print a full preview_url — provider
      // catalog data rather than member data, so not a privacy issue, but it
      // turns the line into an apples-to-oranges comparison.
      this.logger.warn(
        `Offer ${request.offer_id} rejected ${shopNowUrl ? 'its Shop now page' : 'a product URL'}: host ${hostOrUnparseable(providerTargetUrl)} is not among [${authorities.map(hostOrUnparseable).join(', ')}]. Add the real host to merchant_domains${shopNowUrl ? ', or change the Shop now page' : ''}.`,
      );
      if (shopNowUrl) {
        // Coded so Error Tracking can tell a catalogue fault from a member's
        // bad paste. Not a backup-partner code: a sibling's default link is
        // what the Shop now page replaces.
        throw new BadRequestException({
          message:
            'The Shop now page for this offer is not on its merchant domains',
          code: SHOP_NOW_PAGE_REFUSED_CODE,
        });
      }
      throw new BadRequestException(
        'deeplink host does not match the selected merchant',
      );
    }

    if (
      isUnverifiedProductDeeplinkRequest({
        source: request.source,
        offerId: Number(offer.offer_id),
        merchantId: Number(offer.merchant_id),
        targetUrl: providerTargetUrl,
      })
    ) {
      // #2254 — countable server-side, not only via client analytics. The client
      // reports this 422 as `destination_mismatch` (#2269), but old builds or
      // blocked telemetry would otherwise leave the volume unanswerable again —
      // which is exactly how this block stayed invisible. Host only, never the
      // full URL: query params can identify the member (see hostOrUnparseable).
      this.logger.warn(
        `Offer ${request.offer_id} (${request.source}:${offer.offer_id}:${offer.merchant_id}) refused an unverified product destination: host ${providerTargetUrl ? hostOrUnparseable(providerTargetUrl) : '(missing)'}. #2254`,
      );
      throw new UnprocessableEntityException({
        message:
          'Cashback tracking cannot preserve this product destination yet.',
        code: AFFILIATE_DESTINATION_UNVERIFIED_CODE,
      });
    }

    const provider = this.providers.providerFor(request.source);
    if (!provider || !provider.isEnabled()) {
      throw new ServiceUnavailableException({
        message: 'Affiliate tracking is temporarily unavailable',
        // #2880: a stable code so the backup-partner switch can recognise it.
        code: 'AFFILIATE_PROVIDER_DISABLED',
      });
    }

    return { provider, offer, providerTargetUrl };
  }
}
