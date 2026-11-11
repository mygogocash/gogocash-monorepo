import {
  BadRequestException,
  HttpException,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { Offer } from 'src/offer/schemas/offer.schema';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';
import {
  TrackingTapContext,
  TrackingTapService,
} from 'src/tracking-tap/tracking-tap.service';
import type { TapClient } from 'src/tracking-tap/tap-client';
import { bangkokDayKey } from 'src/utils/bangkok-day';

import { AffiliateNetworkProvider } from './affiliate-provider.interface';
import { AffiliateProviderRegistry } from './affiliate-provider.registry';
import { CreateTrackingLinkDto } from './dto/create-tracking-link.dto';
import {
  AFFILIATE_DESTINATION_UNVERIFIED_CODE,
  isUnverifiedProductDeeplinkRequest,
} from './product-deeplink-policy';
import {
  belongsToAuthoritativeHost,
  reviewedMerchantAuthorities,
} from './merchant-authorities';
import { checkShopNowUrl, isShopNowPageMintEnabled } from './shop-now-url';
import { memberTagUnavailable, shopHomeLandingUrl } from './member-tag';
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

/**
 * #2880 — `work`'s value, or `late` once `deadline` (epoch ms) passes. The
 * work keeps running; only the wait for it ends.
 */
async function untilDeadline<T>(
  work: Promise<T>,
  deadline: number,
  late: T,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>((resolve) => {
        timer = setTimeout(
          () => resolve(late),
          Math.max(0, deadline - Date.now()),
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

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
    Partial<Pick<Offer, 'merchant_domains'>>;
  providerTargetUrl: string | undefined;
  /** #3054: true when `providerTargetUrl` is the offer's Shop now page. */
  shopNowPage?: boolean;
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

/**
 * #3054: a 4xx from a Shop now page mint that the backup partner does not handle,
 * such as Involve's quota rationing. The cached default link can avoid it, so the
 * page mint is retried once with the default destination. On a definitive refusal,
 * the backup decision sees the default's error when the default was tried, and the
 * page's error otherwise (a non-definitive failure, or a retry that was held back).
 */
function isShopNowPageRetryable(error: unknown): boolean {
  if (!(error instanceof HttpException)) return false;
  const status = error.getStatus();
  return status >= 400 && status < 500 && !qualifiesForBackup(error);
}

/** The body of an HTTP refusal, when it is an object. */
function refusalBody(error: HttpException): {
  code?: unknown;
  upstreamStatusCode?: unknown;
} {
  const body = error.getResponse();
  return typeof body === 'object' && body !== null
    ? (body as { code?: unknown; upstreamStatusCode?: unknown })
    : {};
}

/**
 * Codes that mean the partner refused the destination itself. They skip the page for
 * the rest of the Bangkok day. PROVIDER_PROGRAM_UNAVAILABLE is not here: GoGoCash
 * raises it too, while the brand circuit is open, so it only earns the retry.
 */
const PARTNER_PAGE_REFUSAL_CODES: ReadonlySet<string> = new Set([
  // Involve: a permanent refusal of the destination.
  'PROVIDER_REJECTED',
  // Involve: the cooldown that follows a permanent refusal of this destination.
  'GOGOSENSE_DEEPLINK_UNAVAILABLE',
]);

/**
 * Upstream statuses that say nothing about the destination: credentials (401, 403)
 * and the partner's rate limit (429). They never count as a page refusal.
 */
const NON_PAGE_UPSTREAM_STATUSES: ReadonlySet<number> = new Set([
  401, 403, 429,
]);

/**
 * AccessTrade's and Optimise's 502 that carries a 4xx upstream status: the partner
 * refused the request, and the status is not one of the non-page statuses.
 */
function isUpstreamPageRefusal(error: unknown): boolean {
  if (!(error instanceof HttpException) || error.getStatus() !== 502) {
    return false;
  }
  const upstream = refusalBody(error).upstreamStatusCode;
  return (
    typeof upstream === 'number' &&
    upstream >= 400 &&
    upstream < 500 &&
    !NON_PAGE_UPSTREAM_STATUSES.has(upstream)
  );
}

/**
 * #3054: the partner refused the page itself: one of the codes above, or an upstream
 * refusal. A partner refusal skips the page for the rest of the Bangkok day. Quota
 * and other GoGoCash-side refusals do not.
 */
function isPartnerPageRefusal(error: unknown): boolean {
  if (!(error instanceof HttpException)) return false;
  const code = refusalBody(error).code;
  return (
    (typeof code === 'string' && PARTNER_PAGE_REFUSAL_CODES.has(code)) ||
    isUpstreamPageRefusal(error)
  );
}

/** A page mint refusal that a full default mint may fix. */
function isDefinitivePageRefusal(error: unknown): boolean {
  if (!(error instanceof HttpException)) return false;
  return (
    isPartnerPageRefusal(error) ||
    refusalBody(error).code === 'PROVIDER_PROGRAM_UNAVAILABLE' ||
    isShopNowPageRetryable(error)
  );
}

/**
 * The stable code of an HTTP refusal, or its status when it carries none. An upstream
 * status is named too, so an operator can tell a 400 from a 403 behind one code.
 */
function refusalReason(error: unknown): string {
  if (!(error instanceof HttpException)) return 'an unexpected error';
  const body = refusalBody(error);
  const code =
    typeof body.code === 'string' ? body.code : `HTTP ${error.getStatus()}`;
  return typeof body.upstreamStatusCode === 'number'
    ? `${code} (upstream ${body.upstreamStatusCode})`
    : code;
}

/**
 * #3054: the response budget a mint still answers within. `deadline` is cleared once
 * the request has answered `pending`: nobody is waiting after that, so a late retry is
 * no longer held to it. `pollable` is true for a provider the request answers 202 for,
 * which never holds a retry back before that 202.
 */
type MintBudget = { deadline?: number; pollable: boolean };

/**
 * #3054 (R2-L1): a full default retry is held back only when a backup can actually run
 * for this error and the request still waits on a blocking mint. Then it starts only
 * if the budget left covers the page attempt's own duration plus the backup's minimum
 * window, so the backup keeps that window.
 */
function fitsDefaultRetry(
  budget: MintBudget,
  pageAttemptMs: number,
  backupCanRun: boolean,
): boolean {
  if (!backupCanRun || budget.pollable || budget.deadline === undefined) {
    return true;
  }
  return (
    budget.deadline - Date.now() >= pageAttemptMs + BACKUP_MIN_REMAINING_MS
  );
}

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

  /**
   * #3054: the Bangkok day each programme's Shop now page last failed the mint
   * check, keyed `source:offer_id`, so its fallback line is written once a day.
   */
  private readonly shopNowPageFallbackDay = new Map<string, string>();

  /**
   * #3054: the Bangkok day a partner last refused a programme's Shop now page, keyed
   * `source:offer_id`. The page is skipped for the rest of that day.
   */
  private readonly shopNowPageRefusedDay = new Map<string, string>();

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

  private observeTap(tap: TrackingTapContext, work: Promise<unknown>): void {
    try {
      this.trackingTaps?.observe(tap, work).catch(() => undefined);
    } catch {
      // Recording is telemetry; the member's answer is unaffected.
    }
  }

  /** #3109 — the tap ID on the member's link when the slot is on (tap-id.ts). */
  private stampTap(tap: TrackingTapContext, deeplink: string): string {
    try {
      return this.trackingTaps
        ? this.trackingTaps.stampLink(tap, deeplink)
        : deeplink;
    } catch {
      return deeplink;
    }
  }

  async mintForUser(
    request: CreateTrackingLinkDto,
    userId: string,
  ): Promise<{ deeplink: string }> {
    const target = await this.resolveMintTarget(request, {
      openShopNowPage: true,
    });
    return { deeplink: await this.mintPrimary(request, userId, target) };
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
      // #3109 — the row's id, chosen now so a ready link can carry it.
      tapId: new Types.ObjectId(),
    };
    let target: ResolvedMintTarget;
    try {
      target = await this.resolveMintTarget(request, {
        openShopNowPage: true,
      });
    } catch (error) {
      this.recordTapFailure(tap, error);
      return this.backupOrThrow(request, userId, error, backupDeadline, client);
    }
    // Whether the provider can be polled decides whether the request waits on the mint
    // or answers 202 at the budget (R2-L1).
    const pollable =
      typeof target.provider.readCachedTrackingLink === 'function';
    const budget: MintBudget = { deadline: backupDeadline, pollable };
    const mint = this.mintPrimary(request, userId, target, budget);
    this.observeTap(tap, mint);
    if (!pollable) {
      try {
        return { status: 'ready', deeplink: this.stampTap(tap, await mint) };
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
            deeplink: this.stampTap(tap, deeplink),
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
        // Nobody is waiting on this mint any more, so a retry is not held to the budget.
        budget.deadline = undefined;
        // We stop awaiting here, so a LATER failure has no request to surface
        // on. Log it: without this a background mint failure is invisible, and
        // the poll would only ever see the member's deadline elapse.
        mint.catch((error: unknown) => {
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
  ): Promise<MintAttemptOutcome> {
    let primary: MintAttemptOutcome;
    try {
      primary = await this.readPrimaryMintStatus(request, userId);
    } catch (error) {
      // #2880 — the primary may be paused or unpollable while the backup this
      // tap started is still minting. Only a recent primary failure opens it.
      const backup = await this.readBackupMintStatus(request, userId);
      if (backup) return backup;
      throw error;
    }
    if (primary.status === 'ready') return primary;
    return (
      (await this.readBackupMintStatus(request, userId)) ?? {
        status: 'pending',
      }
    );
  }

  private async readPrimaryMintStatus(
    request: CreateTrackingLinkDto,
    userId: string,
  ): Promise<MintAttemptOutcome> {
    const target = await this.resolveMintTarget(request, {
      openShopNowPage: true,
    });
    const primary = await this.readCachedStatus(target, userId, {
      flow: 'affiliate_tracking_link',
      partner: request.source,
    });
    if (primary.status === 'ready') return primary;
    // #3054 (M2, R2-M1): while the page is in use, or was refused today (the day skip
    // makes the target the default), a pending read falls back to the member's cached
    // default, through the destination read. A page mint that failed after the budget
    // leaves no row for the page. Switch off: never.
    if (!isShopNowPageMintEnabled()) return primary;
    if (!target.shopNowPage && !this.isShopNowPageRefusedToday(request)) {
      return primary;
    }
    return (await this.readCachedDefaultStatus(request, userId)) ?? primary;
  }

  /**
   * `tap` names the tap a ready link belongs to (#3109): the cached link is
   * stamped with the ID of the member's tap that started this mint.
   */
  private async readCachedStatus(
    target: ResolvedMintTarget,
    userId: string,
    tap: Pick<TrackingTapContext, 'flow' | 'partner'>,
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
    const deeplink = this.assertTrustedMintedLink(target, cached.deeplink);
    if (typeof this.trackingTaps?.stampCachedLink !== 'function') {
      return { status: 'ready', deeplink };
    }
    return {
      status: 'ready',
      deeplink: await this.trackingTaps.stampCachedLink(
        { ...tap, userId, offerId: Number(target.offer.offer_id) },
        deeplink,
      ),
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
      const target = await this.resolveMintTarget(backup, {
        openShopNowPage: false,
      });
      if (typeof target.provider.readCachedTrackingLink !== 'function') {
        return null;
      }
      const outcome = await this.readCachedStatus(target, userId, {
        flow: 'affiliate_tracking_link_backup',
        partner: backup.source,
      });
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
    /** #3096 — the app build, recorded on the backup's tap row too. */
    client?: TapClient,
  ): Promise<MintAttemptOutcome> {
    if (
      !isBackupPartnerEnabled() ||
      !this.backupPartners ||
      !qualifiesForBackup(primaryError) ||
      // The member id is what tags the link to the member; without it a
      // backup link could never be credited, so it is never minted.
      typeof userId !== 'string' ||
      !userId.trim()
    ) {
      throw primaryError;
    }
    const remaining = deadline - Date.now();
    if (remaining < BACKUP_MIN_REMAINING_MS) throw primaryError;
    // The lookup is bounded by the same deadline as the mint: `maxTimeMS`
    // caps each query on the server, not the wait for a connection.
    const backup = await untilDeadline(
      this.backupPartners.findBackup(request, remaining),
      deadline,
      null,
    );
    if (!backup) throw primaryError;

    const tap: TrackingTapContext = {
      flow: 'affiliate_tracking_link_backup',
      partner: backup.source,
      userId,
      offerId: backup.offer_id,
      merchantId: backup.merchant_id,
      startedAtMs: Date.now(),
      client,
      tapId: new Types.ObjectId(),
    };
    let pollable = false;
    const attempt = (async () => {
      const target = await this.resolveMintTarget(backup, {
        openShopNowPage: false,
      });
      pollable = typeof target.provider.readCachedTrackingLink === 'function';
      return this.singleFlightBackupMint(backup, userId, target);
    })();
    this.observeTap(tap, attempt);

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const outcome = await Promise.race<'late' | { deeplink: string }>([
        attempt.then((deeplink) => ({ deeplink })),
        new Promise<'late'>((resolve) => {
          timer = setTimeout(
            () => resolve('late'),
            Math.max(0, deadline - Date.now()),
          );
        }),
      ]);
      if (outcome === 'late') {
        attempt.catch((error: unknown) => {
          this.logger.warn(
            `Background backup mint failed after the response budget (offer_id=${backup.offer_id}, source=${backup.source}): ${
              error instanceof Error ? error.message : 'unknown error'
            }`,
          );
        });
        if (pollable) return { status: 'pending' };
        throw primaryError;
      }
      this.logger.log(
        `Backup partner used (primary ${request.source}:${request.offer_id} -> ${backup.source}:${backup.offer_id}). #2880`,
      );
      return {
        status: 'ready',
        deeplink: this.stampTap(tap, outcome.deeplink),
      };
    } catch (error) {
      if (error === primaryError) throw error;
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

  /**
   * #3054: the primary's mint for a target that may be the Shop now page. The page is
   * tried first. If it fails for any reason, the member's cached default link is read
   * (observe only) and served when there is one, and its tap time is recorded on the
   * served row. Otherwise a definitive refusal gets one full mint of the default
   * destination, held back only as fitsDefaultRetry allows. The default's own failure
   * is thrown as an ordinary default mint's failure is. A partner refusal of the page
   * also skips the page for the rest of the Bangkok day.
   */
  private async mintPrimary(
    request: CreateTrackingLinkDto,
    userId: string,
    target: ResolvedMintTarget,
    budget: MintBudget = { pollable: false },
  ): Promise<string> {
    if (!target.shopNowPage) return this.mintWithResolvedTarget(target, userId);
    const pageStartedAt = Date.now();
    let pageError: unknown;
    try {
      return await this.mintWithResolvedTarget(target, userId);
    } catch (error) {
      pageError = error;
    }
    const pageAttemptMs = Date.now() - pageStartedAt;
    const reason = refusalReason(pageError);
    const partnerRefused = isPartnerPageRefusal(pageError);
    if (partnerRefused) this.markShopNowPageRefused(request, reason);
    const cached = await this.readCachedDefault(request, userId);
    if (cached) {
      // The member's tap is served from this row, so the tap time goes on it (R2-L3).
      cached.recordTap?.();
      // A partner refusal is already logged as the refusal line, which says the page
      // is skipped for the day, so the fallback line is not written for it too.
      if (!partnerRefused) {
        this.warnShopNowPageFallbackOncePerDay(
          request.source,
          request.offer_id,
          `the page mint failed with ${reason}`,
        );
      }
      return cached.deeplink;
    }
    // The gate protects a backup window only when a backup can actually run for this
    // error (R2-L1).
    const backupCanRun =
      isBackupPartnerEnabled() &&
      this.backupPartners !== undefined &&
      qualifiesForBackup(pageError);
    if (
      !isDefinitivePageRefusal(pageError) ||
      !fitsDefaultRetry(budget, pageAttemptMs, backupCanRun)
    ) {
      throw pageError;
    }
    const fallback = await this.resolveMintTarget(request, {
      openShopNowPage: false,
    });
    const deeplink = await this.mintWithResolvedTarget(fallback, userId);
    if (!partnerRefused) {
      this.warnShopNowPageFallbackOncePerDay(
        request.source,
        request.offer_id,
        `the page mint was refused with ${reason}`,
      );
    }
    return deeplink;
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
      // #3054: only a page mint is marked, so every other mint's input is unchanged.
      ...(target.shopNowPage ? { shopNowPage: true } : {}),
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
    /**
     * #3054: only the primary partner's mint and status read may open the offer's
     * Shop now page. A backup always resolves its own default link.
     */
    options: { openShopNowPage: boolean },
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
            $or: [
              { source: 'involve' },
              { source: mongoose.trusted({ $exists: false }) },
            ],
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
    const providerTargetUrl =
      targetUrl && storedTrackingLink === targetUrl ? undefined : targetUrl;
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
          `Offer ${request.offer_id} (${request.source}) has no reviewed merchant_domains, so it authorizes no product URL at all and EVERY product link will be rejected. Set merchant_domains; preview_url is deliberately not consulted (#1516). General click-outs still mint, except on a network that tags the member only through a landing page (AccessTrade), where they are refused (#3111). #1835 (once per offer per process)`,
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
        `Offer ${request.offer_id} rejected a product URL: host ${hostOrUnparseable(providerTargetUrl)} is not among [${authorities.map(hostOrUnparseable).join(', ')}]. Add the real host to merchant_domains.`,
      );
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

    // #3054: a general mint opens the offer's Shop now page when the switch is on
    // and the page passes the check made now. It is resolved before the #3111
    // landing page below, so a page that passes replaces that landing page.
    if (
      !providerTargetUrl &&
      options.openShopNowPage &&
      isShopNowPageMintEnabled() &&
      !this.isShopNowPageRefusedToday(request)
    ) {
      const shopNowPage = this.checkedShopNowPage(request, offer);
      if (shopNowPage) {
        return {
          provider,
          offer,
          providerTargetUrl: shopNowPage,
          shopNowPage: true,
        };
      }
    }

    if (!providerTargetUrl && provider.memberTagNeedsLandingUrl) {
      // #3111 — this network tags the member only through a landing page, so
      // a general click-out lands on the shop's home page, built from its
      // reviewed merchant domains (never from the request). No reviewed
      // domain means no tagged link is possible, so there is no link at all.
      // The refusal is recorded on the member's tap row like any failed mint.
      const landing = shopHomeLandingUrl(authorities);
      if (!landing || !belongsToAuthoritativeHost(landing, authorities)) {
        throw memberTagUnavailable();
      }
      return { provider, offer, providerTargetUrl: landing };
    }

    return { provider, offer, providerTargetUrl };
  }

  /**
   * #3054: the offer's Shop now page, checked again now. A page is never trusted
   * because it was saved: its domains, the tracking link, the source and the #2254
   * list can all have changed since. Returns `undefined` when there is no page or
   * it fails, so the mint takes the default link. It never throws and never
   * refuses the member's Shop now.
   */
  private checkedShopNowPage(
    request: CreateTrackingLinkDto,
    offer: Pick<
      Offer,
      | 'source'
      | 'offer_id'
      | 'merchant_id'
      | 'tracking_link'
      | 'merchant_domains'
      | 'shop_now_url'
    >,
  ): string | undefined {
    const stored =
      typeof offer.shop_now_url === 'string' ? offer.shop_now_url.trim() : '';
    if (!stored) return undefined;
    const checked = checkShopNowUrl(stored, offer);
    if (checked.ok) return checked.url;
    this.warnShopNowPageFallbackOncePerDay(
      request.source,
      request.offer_id,
      checked.reason,
    );
    return undefined;
  }

  /**
   * #3054 (M1): the member's cached link for the programme's default destination,
   * read only: no mint and no tap written. A read that fails is "no cached default",
   * never a member-facing error.
   */
  private async readCachedDefault(
    request: CreateTrackingLinkDto,
    userId: string,
  ): Promise<{
    target: ResolvedMintTarget;
    deeplink: string;
    recordTap?: () => void;
  } | null> {
    try {
      const target = await this.resolveMintTarget(request, {
        openShopNowPage: false,
      });
      const readCached =
        target.provider.readCachedDestinationLink ??
        target.provider.readCachedTrackingLink;
      if (typeof readCached !== 'function') return null;
      const cached = await readCached.call(target.provider, {
        userId,
        offerId: Number(target.offer.offer_id),
        merchantId: Number(target.offer.merchant_id),
        targetUrl: target.providerTargetUrl,
      });
      if (!cached) return null;
      return {
        target,
        deeplink: this.assertTrustedMintedLink(target, cached.deeplink),
        recordTap: cached.recordTap,
      };
    } catch {
      return null;
    }
  }

  /** #3054 (M2): the poll's answer from the default link's cache, when the page is pending. */
  private async readCachedDefaultStatus(
    request: CreateTrackingLinkDto,
    userId: string,
  ): Promise<MintAttemptOutcome | null> {
    const cached = await this.readCachedDefault(request, userId);
    if (!cached) return null;
    if (typeof this.trackingTaps?.stampCachedLink !== 'function') {
      return { status: 'ready', deeplink: cached.deeplink };
    }
    return {
      status: 'ready',
      deeplink: await this.trackingTaps.stampCachedLink(
        {
          flow: 'affiliate_tracking_link',
          partner: request.source,
          userId,
          offerId: Number(cached.target.offer.offer_id),
        },
        cached.deeplink,
      ),
    };
  }

  /** #3054: whether a partner refused this programme's page earlier today (Bangkok). */
  private isShopNowPageRefusedToday(request: CreateTrackingLinkDto): boolean {
    return (
      this.shopNowPageRefusedDay.get(
        `${request.source}:${request.offer_id}`,
      ) === bangkokDayKey(new Date())
    );
  }

  /**
   * #3054: a partner refused the programme's page. The page is skipped for the rest of
   * the Bangkok day, and the refusal is logged once that day, with its code.
   */
  private markShopNowPageRefused(
    request: CreateTrackingLinkDto,
    reason: string,
  ): void {
    const key = `${request.source}:${request.offer_id}`;
    const day = bangkokDayKey(new Date());
    if (this.shopNowPageRefusedDay.get(key) === day) return;
    this.shopNowPageRefusedDay.set(key, day);
    this.logger.warn(
      `Offer ${request.offer_id} (${request.source}) Shop now page refused by the partner (${reason}), so the page is skipped for the rest of the Bangkok day. #3054`,
    );
  }

  /** #3054: one fallback line per programme per Bangkok day, per process. */
  private warnShopNowPageFallbackOncePerDay(
    source: string,
    offerId: number,
    reason: string,
  ): void {
    const key = `${source}:${offerId}`;
    const day = bangkokDayKey(new Date());
    if (this.shopNowPageFallbackDay.get(key) === day) return;
    this.shopNowPageFallbackDay.set(key, day);
    this.logger.warn(
      `Offer ${offerId} (${source}) Shop now page not used for this mint, so the default link was used: ${reason} #3054`,
    );
  }
}
