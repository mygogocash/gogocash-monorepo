import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  AffiliateNetworkProvider,
  NetworkSource,
} from 'src/affiliate/affiliate-provider.interface';

/**
 * Impact.com affiliate network adapter (skeleton).
 *
 * PRODUCTION GATE (founder lock — Impact full-catalog dual-rail):
 * Do NOT enable production mint or postback until ≥1 Impact contract is
 * Active in the Impact portal for GOGO HOLDING. Credentials alone are not
 * enough. Set `IMPACT_ACTIVE_CONTRACT_GATE=1` only after portal proof of an
 * Active contract. Catalogue sync that writes real rates, live Partner API
 * calls, and Event Notification postback ingest ship in a later phase —
 * this skeleton never invents commission rates and never calls Impact APIs.
 *
 * Until that gate opens, `isEnabled()` is false so the shared affiliate sync
 * cron logs `skipped (disabled)` and other networks keep running.
 *
 * Callers: AffiliateModule AFFILIATE_PROVIDERS factory → AffiliateProviderRegistry
 * → syncEnabledAffiliateProviders / AffiliateTrackingService.
 *
 * @see knowledge/cashback/impact-source.md
 */

/** Account SID + auth token present (Impact Partner API Basic auth pair). */
export function isImpactCredentialsPresent(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return Boolean(
    env.IMPACT_ACCOUNT_SID?.trim() && env.IMPACT_AUTH_TOKEN?.trim(),
  );
}

/**
 * Explicit founder/ops gate after ≥1 Active Impact contract exists in portal.
 * Value must be exactly `1` — unset / any other value keeps production paths
 * closed.
 */
export function isImpactActiveContractGateOpen(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.IMPACT_ACTIVE_CONTRACT_GATE?.trim() === '1';
}

/**
 * Sync/mint dispatch gate: credentials AND Active-contract gate.
 * Without both, the registry reports the provider as disabled.
 */
export function isImpactEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    isImpactCredentialsPresent(env) && isImpactActiveContractGateOpen(env)
  );
}

function assertImpactProductionReady(
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!isImpactCredentialsPresent(env)) {
    throw new ServiceUnavailableException(
      'Impact is not configured (IMPACT_ACCOUNT_SID / IMPACT_AUTH_TOKEN).',
    );
  }
  if (!isImpactActiveContractGateOpen(env)) {
    throw new ServiceUnavailableException(
      'Impact production mint/sync/postback is gated until ≥1 Active Impact contract (set IMPACT_ACTIVE_CONTRACT_GATE=1 after portal proof).',
    );
  }
}

@Injectable()
export class ImpactAffiliateProvider implements AffiliateNetworkProvider {
  readonly source: NetworkSource = 'impact';
  private readonly logger = new Logger(ImpactAffiliateProvider.name);

  isEnabled(): boolean {
    return isImpactEnabled();
  }

  /**
   * Skeleton: never invents rates and never calls the Impact Partner API.
   * When somehow invoked while gated closed, throws a clear skip reason.
   * When the Active-contract gate is open, still no-ops with upserted 0 until
   * Phase 2 catalogue sync is implemented.
   */
  async syncOffers(): Promise<{ upserted: number }> {
    assertImpactProductionReady();
    this.logger.warn(
      'affiliate sync: impact skeleton — catalogue sync not implemented; returning upserted 0 (no live API, no invented rates)',
    );
    return { upserted: 0 };
  }

  /**
   * Skeleton: production deeplink mint stays closed until Active contracts
   * exist and a real Impact mint path is implemented. Always throws — do not
   * mint placeholder links.
   */
  async mintTrackingLink(_req: {
    userId: string;
    offerId: number;
    merchantId: number;
    targetUrl?: string;
  }): Promise<{ deeplink: string }> {
    assertImpactProductionReady();
    throw new ServiceUnavailableException(
      'Impact tracking-link mint is not implemented yet (skeleton only; no live API).',
    );
  }

  isTrustedTrackingLink(
    _deeplink: string,
    _offerTrackingLink: unknown,
  ): boolean {
    // No Impact redirect authorities allowlisted until Phase 2 mint ships.
    return false;
  }

  async refreshOffer(
    _offer: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> {
    assertImpactProductionReady();
    // No live refresh / invented commissions in the skeleton.
    return null;
  }
}
