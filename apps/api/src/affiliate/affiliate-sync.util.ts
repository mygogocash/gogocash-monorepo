import { HttpException, Logger } from '@nestjs/common';
import { AffiliateProviderRegistry } from './affiliate-provider.registry';

/** Structural type, so this util does not import the ops-alert module. */
interface PendingReviewAlerter {
  sweepAndAlert(): Promise<{ alerted: number; status: string }>;
}

/**
 * Runs `syncOffers()` for every registered affiliate provider, sequentially and
 * ERROR-ISOLATED: a disabled network logs `skipped (disabled)`; a throw is
 * caught, logged, and swallowed so the remaining providers still sync. Shared
 * by the offer sync cron, the leftover `update-offers` break-glass, and
 * POST /admin/affiliate/sync-offers.
 *
 * When `alerts` is supplied, one batched ops alert is sent AFTER every provider
 * has finished, covering whatever ended up in `pending_review`. Deliberately
 * after the loop rather than per provider, so a run that syncs three networks
 * produces one email instead of three. Optional so existing callers and specs
 * stay valid.
 */
export type AffiliateSyncProviderResult =
  | { source: string; status: 'upserted'; upserted: number }
  | { source: string; status: 'skipped'; reason: 'disabled' }
  | { source: string; status: 'failed'; error: string };

export type AffiliateSyncReport = {
  providers: AffiliateSyncProviderResult[];
  pendingReviewAlerted: number;
};

const FAILURE_LABEL_MAX = 160;
const UPSTREAM_CODE = /^[A-Z][A-Z0-9_]{1,63}$/;

/**
 * " (upstream 403 ACCESS_DENIED)" from the adapter's leak-safe exception body.
 * Every adapter reports partner failures as 502, so without this a revoked
 * account, a timeout, and a real partner outage all log as "Bad Gateway".
 */
function upstreamDetail(res: object): string {
  const { upstreamStatusCode: status, upstreamError } = res as {
    upstreamStatusCode?: unknown;
    upstreamError?: unknown;
  };
  if (typeof status !== 'number' || !Number.isInteger(status)) return '';
  const code =
    typeof upstreamError === 'string' && UPSTREAM_CODE.test(upstreamError)
      ? ` ${upstreamError}`
      : '';
  return ` (upstream ${status === 0 ? 'no response' : status}${code})`;
}

/** Leak-safe label for logs and admin receipts — codes, never stacks or headers. */
export function affiliateSyncFailureLabel(error: unknown): string {
  if (error instanceof HttpException) {
    const res = error.getResponse();
    if (typeof res === 'object' && res !== null) {
      const code = (res as { code?: unknown }).code;
      if (typeof code === 'string' && code.trim()) {
        return `${code.trim()}${upstreamDetail(res)}`;
      }
      const message = (res as { message?: unknown }).message;
      if (typeof message === 'string' && message.trim()) {
        return message.trim().slice(0, FAILURE_LABEL_MAX);
      }
    }
    if (typeof res === 'string' && res.trim()) {
      return res.trim().slice(0, FAILURE_LABEL_MAX);
    }
    const wrapped = error.message?.trim();
    if (wrapped) return wrapped.slice(0, FAILURE_LABEL_MAX);
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim().slice(0, FAILURE_LABEL_MAX);
  }
  return 'AFFILIATE_SYNC_FAILED';
}

export async function syncEnabledAffiliateProviders(
  registry: AffiliateProviderRegistry,
  logger: Logger,
  alerts?: PendingReviewAlerter,
): Promise<AffiliateSyncReport> {
  const providers: AffiliateSyncProviderResult[] = [];
  const registered =
    typeof registry.registeredProviders === 'function'
      ? registry.registeredProviders()
      : registry.enabledProviders();

  for (const provider of registered) {
    if (!provider.isEnabled()) {
      logger.log(`affiliate sync: ${provider.source} skipped (disabled)`);
      providers.push({
        source: provider.source,
        status: 'skipped',
        reason: 'disabled',
      });
      continue;
    }
    try {
      const { upserted } = await provider.syncOffers();
      logger.log(`affiliate sync: ${provider.source} upserted ${upserted}`);
      providers.push({
        source: provider.source,
        status: 'upserted',
        upserted,
      });
    } catch (error) {
      // Isolation: never let one network's failure skip the others.
      const label = affiliateSyncFailureLabel(error);
      logger.error(
        `affiliate sync: ${provider.source} failed: ${label}`,
        error instanceof Error ? error.stack : String(error),
      );
      providers.push({
        source: provider.source,
        status: 'failed',
        error: label,
      });
    }
  }

  let pendingReviewAlerted = 0;
  if (alerts) {
    try {
      // Own try/catch: a mail failure must not surface as a sync failure, and must
      // not mask one either. The sweep already swallows its own errors; this is the
      // belt-and-braces boundary so an alerter that breaks its contract still
      // cannot fail the cron.
      const { alerted } = await alerts.sweepAndAlert();
      pendingReviewAlerted = alerted;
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

  return { providers, pendingReviewAlerted };
}
