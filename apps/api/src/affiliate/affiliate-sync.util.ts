import { Logger } from '@nestjs/common';
import { AffiliateProviderRegistry } from './affiliate-provider.registry';

/** Structural type, so this util does not import the ops-alert module. */
interface PendingReviewAlerter {
  sweepAndAlert(): Promise<{ alerted: number; status: string }>;
}

/**
 * Runs `syncOffers()` for every enabled affiliate provider, sequentially and
 * ERROR-ISOLATED: a single provider throwing is caught, logged, and swallowed
 * so the remaining providers still sync. Shared by the offer sync cron and the
 * admin break-glass `update-offers` route so both dispatch identically.
 *
 * When `alerts` is supplied, one batched ops alert is sent AFTER every provider
 * has finished, covering whatever ended up in `pending_review`. Deliberately
 * after the loop rather than per provider, so a run that syncs three networks
 * produces one email instead of three. Optional so existing callers and specs
 * stay valid.
 */
export async function syncEnabledAffiliateProviders(
  registry: AffiliateProviderRegistry,
  logger: Logger,
  alerts?: PendingReviewAlerter,
): Promise<void> {
  for (const provider of registry.enabledProviders()) {
    try {
      const { upserted } = await provider.syncOffers();
      logger.log(`affiliate sync: ${provider.source} upserted ${upserted}`);
    } catch (error) {
      // Isolation: never let one network's failure skip the others.
      logger.error(
        `affiliate sync: ${provider.source} failed`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  if (!alerts) return;
  try {
    // Own try/catch: a mail failure must not surface as a sync failure, and must
    // not mask one either. The sweep already swallows its own errors; this is the
    // belt-and-braces boundary so an alerter that breaks its contract still
    // cannot fail the cron.
    const { alerted } = await alerts.sweepAndAlert();
    if (alerted > 0) {
      logger.log(
        `affiliate sync: alerted ops about ${alerted} pending offer(s)`,
      );
    }
  } catch (error) {
    logger.error(
      'affiliate sync: pending-review ops alert failed',
      error instanceof Error ? error.stack : String(error),
    );
  }
}
