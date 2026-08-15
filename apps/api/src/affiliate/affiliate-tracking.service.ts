import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { getDomain } from 'tldts';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { Offer } from 'src/offer/schemas/offer.schema';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';

import { AffiliateNetworkProvider } from './affiliate-provider.interface';
import { AffiliateProviderRegistry } from './affiliate-provider.registry';
import { CreateTrackingLinkDto } from './dto/create-tracking-link.dto';

/** A request validated against the catalogue, with its provider resolved. */
type ResolvedMintTarget = {
  provider: AffiliateNetworkProvider;
  offer: Pick<
    Offer,
    'offer_id' | 'merchant_id' | 'tracking_link' | 'preview_url'
  > &
    Partial<Pick<Offer, 'merchant_domains'>>;
  providerTargetUrl: string | undefined;
};

function normalizedHostname(value: string): string {
  return new URL(value).hostname.toLowerCase().replace(/^www\./, '');
}

/**
 * Short domains a merchant owns alongside its storefront, keyed by the
 * storefront's registrable domain.
 *
 * A share sheet hands the member a link on one of these rather than on the
 * storefront host, and a short domain is by construction not a suffix of the
 * storefront it points at — so the host test below can never accept one no
 * matter what the catalog stores in `preview_url`.
 *
 * This is a lookup, not a relaxation. An entry only adds hosts to an authority
 * the catalog already named for this offer, so it cannot make a merchant
 * reachable that the offer did not select, and it leaves the subdomain rules
 * below untouched. Extend it only for a domain confirmed to be merchant-owned.
 */
const MERCHANT_OWNED_ALIASES: ReadonlyMap<string, readonly string[]> = new Map([
  ['shopee.co.th', ['shp.ee']],
]);

function isMerchantOwnedAlias(
  candidateHost: string,
  authorityHost: string,
): boolean {
  const registrable = getDomain(authorityHost, { allowPrivateDomains: true });
  if (!registrable) return false;
  return MERCHANT_OWNED_ALIASES.get(registrable)?.includes(candidateHost)
    ? true
    : false;
}

/** A product host may equal or be a subdomain of the catalog-owned host. */
function belongsToAuthoritativeHost(
  candidate: string,
  authorities: readonly unknown[],
): boolean {
  const candidateHost = normalizedHostname(candidate);
  return authorities.some((authoritative) => {
    const safeAuthority = safeTrackingUrlOrNull(authoritative);
    if (!safeAuthority) return false;
    const authorityHost = normalizedHostname(safeAuthority);
    return (
      candidateHost === authorityHost ||
      candidateHost.endsWith(`.${authorityHost}`) ||
      isMerchantOwnedAlias(candidateHost, authorityHost)
    );
  });
}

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
 * The hosts a caller-supplied product URL may belong to, AND which configured
 * entries were thrown away getting there.
 *
 * `discarded` exists because the drop used to be silent. A TikTok Shop click-out
 * failed in production on 2026-08-07 with "deeplink host does not match the
 * selected merchant", and answering "which field is wrong?" took a code
 * excavation: an entry that fails the character class below vanishes, so an offer
 * listing several hosts can behave as if it lists none, and fall through to
 * `preview_url` alone. The operator sees a configured offer; the member sees a
 * Shop Now button that never works.
 *
 * The validation itself is unchanged — only its outcome is now reportable.
 */
export function reviewedMerchantAuthorities(
  source: CreateTrackingLinkDto['source'],
  offer: Pick<Offer, 'merchant_domains' | 'preview_url'>,
): { authorities: string[]; discarded: string[]; fellBack: boolean } {
  const discarded: string[] = [];
  // `unknown`, not `string[]`, on purpose: offers are read with `.lean()`, which
  // does no schema casting, so this is raw BSON and the declared type is a
  // promise the database does not keep. The per-element `typeof` check below
  // already assumed that; this makes the container itself honest too.
  const raw: unknown = offer.merchant_domains;
  // A present-but-not-an-array value was the one shape this function could not
  // report: `Array.isArray` was false, the parsing branch was skipped whole, and
  // the offer fell through to preview_url with `discarded` empty — the silent
  // drop this function exists to end. Absent stays silent, because most offers
  // legitimately configure no domains and warning on those would fire on every
  // mint of every one of them and bury the signal.
  //
  // No in-app path writes a scalar here: the admin DTO takes a comma/newline
  // string and the controller splits it before the service sees it, and
  // `@Prop({ type: [String] })` makes Mongoose cast one on any model write. It
  // arrives from outside — a raw-driver write, a manual edit, a legacy document,
  // or the other stack sharing this database. That is the argument for naming it
  // rather than against: nothing in this service can explain the shape, so an
  // operator staring at a 400 has no other way to find it.
  if (raw != null && !Array.isArray(raw)) {
    discarded.push(`(not an array: ${typeof raw})`);
  }
  const configured = Array.isArray(raw)
    ? raw.flatMap((value: unknown) => {
        if (typeof value !== 'string') {
          discarded.push(String(value));
          return [];
        }
        const domain = value
          .trim()
          .toLowerCase()
          .replace(/^www\./, '');
        if (!/^[a-z0-9.-]+$/.test(domain) || domain.includes('..')) {
          discarded.push(value);
          return [];
        }
        const authority = safeTrackingUrlOrNull(`https://${domain}`);
        if (!authority) {
          discarded.push(value);
          return [];
        }
        return [authority];
      })
    : [];
  if (configured.length > 0) {
    return { authorities: configured, discarded, fellBack: false };
  }
  // `fellBack` is reported rather than left for the caller to re-derive. It used
  // to compare `discarded.length` against `offer.merchant_domains?.length`,
  // which is the STRING length for a scalar ('tiktok.com' → 10, never 1) — so a
  // malformed container scored as a harmless partial drop and was logged at
  // debug, invisible in production, which is the opposite of what it needs.
  //
  // Accesstrade preview_url historically held its run_tracking endpoint, not
  // the advertiser. Never trust that provider host as a merchant authority.
  return {
    authorities: source === 'accesstrade' ? [] : [offer.preview_url],
    discarded,
    fellBack: true,
  };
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
  ) {}

  async mintForUser(
    request: CreateTrackingLinkDto,
    userId: string,
  ): Promise<{ deeplink: string }> {
    const target = await this.resolveMintTarget(request);
    return { deeplink: await this.mintWithResolvedTarget(target, userId) };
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
  ): Promise<MintAttemptOutcome> {
    const target = await this.resolveMintTarget(request);
    const mint = this.mintWithResolvedTarget(target, userId);
    if (typeof target.provider.readCachedTrackingLink !== 'function') {
      return { status: 'ready', deeplink: await mint };
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const outcome = await Promise.race<MintAttemptOutcome>([
        mint.then((deeplink) => ({ status: 'ready' as const, deeplink })),
        new Promise<MintAttemptOutcome>((resolve) => {
          timer = setTimeout(() => resolve({ status: 'pending' }), budgetMs);
        }),
      ]);
      if (outcome.status === 'pending') {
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
    const target = await this.resolveMintTarget(request);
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
      throw new ServiceUnavailableException(
        'Affiliate provider returned an invalid tracking link',
      );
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
        'source offer_id merchant_id preview_url tracking_link merchant_domains',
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
        throw new BadRequestException(
          'Affiliate offer is a manual integration with no partner network to mint from',
        );
      }
      throw new BadRequestException('Affiliate offer is not available');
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
      // Name the outcome, and name it correctly. These are three different
      // states and the operator has to fix a different field in each, so they
      // must not collapse into one sentence: `authorities` is EMPTY only for
      // accesstrade, whose fallback is deliberately `[]` and never preview_url
      // (see reviewedMerchantAuthorities) — telling that operator to look at
      // preview_url points them at the one field the code refuses to use.
      if (authorities.length === 0) {
        this.logger.warn(
          `${dropped} — no merchant authority remains, so EVERY product URL will be rejected. Fix merchant_domains; preview_url is not consulted for this source.`,
        );
      } else if (fellBack) {
        this.logger.warn(
          `${dropped} — falling back to preview_url, so most product URLs will be rejected.`,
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
        // `authorities` can hold a single `undefined` when a non-accesstrade
        // offer has no preview_url either, so length alone would call that a
        // working fallback. Count the real ones for the MESSAGE only; the array
        // itself is left exactly as returned, because what the mint does with
        // it is out of scope for a visibility change.
        const usable = authorities.filter(Boolean).length;
        this.logger.warn(
          usable === 0
            ? `Offer ${request.offer_id} (${request.source}) has no reviewed merchant_domains and no usable fallback authority, so EVERY product URL will be rejected. Set merchant_domains; preview_url is not consulted for this source. #1835 (once per offer per process)`
            : `Offer ${request.offer_id} (${request.source}) has no reviewed merchant_domains, so preview_url is its only merchant authority and product URLs on any other host will be rejected. #1835 (once per offer per process)`,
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

    const provider = this.providers.providerFor(request.source);
    if (!provider || !provider.isEnabled()) {
      throw new ServiceUnavailableException(
        'Affiliate tracking is temporarily unavailable',
      );
    }

    return { provider, offer, providerTargetUrl };
  }
}
