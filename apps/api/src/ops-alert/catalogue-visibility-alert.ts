import { Logger } from '@nestjs/common';

import { digestOf } from './occurrence-digest';
import type { OpsAlertService } from './ops-alert.service';

const logger = new Logger('CatalogueVisibilityAlert');
const MAX_NAMED = 25;

/**
 * #3112 S2 kill switch for the "brand hidden" and "brand returned" emails.
 *
 * OPT-IN and fail-closed, like `OPS_DAILY_REPORT_ENABLED`: only the literal
 * `1` turns them on; unset, `0`, `true` and `' 1 '` keep them off, so a
 * missing variable never starts a new email. Read on every send. The emails go
 * to the internal ops mailbox and admins only (`OpsAlertService` cannot
 * address a member). The short-list guard's alert (S1) is not behind this
 * switch: it is the "alert instead" of a refused hide, and the only sign that
 * the partner's list looked broken.
 */
const CATALOGUE_VISIBILITY_EMAILS_ENABLED_ENV =
  'CATALOGUE_VISIBILITY_EMAILS_ENABLED';

export function isCatalogueVisibilityEmailEnabled(
  raw: string | undefined = process.env[
    CATALOGUE_VISIBILITY_EMAILS_ENABLED_ENV
  ],
): boolean {
  return raw === '1';
}

function partnerName(source: string): string {
  switch (source) {
    case 'optimise':
      return 'Optimise';
    case 'accesstrade':
      return 'AccessTrade';
    default:
      return 'Involve';
  }
}

function namedItems(names: readonly string[]): string {
  // The catalog splits `items` on commas, so a comma inside a name would split
  // one brand into two bullets.
  const cleaned = names
    .map((name) => name.replace(/,/g, ' ').trim())
    .filter(Boolean);
  const named = cleaned.slice(0, MAX_NAMED);
  const extra = cleaned.length - named.length;
  return extra > 0
    ? `${named.join(', ')}, and ${extra} more`
    : named.join(', ');
}

/**
 * One email per run listing the brands that run hid (`hidden`) or brought
 * back (`returned`). At most once per occurrence: the id is the run's day, the
 * partner and the exact set of programmes, so a retried run that changes the
 * same programmes the same day is a `skipped_duplicate`, and a brand that
 * hides again on a later day is a new email. A circuit hide passes `occurredAt`
 * (its hide time) instead of the day, so each hide is one email even on the same
 * day (#4108 N3). Never throws.
 */
export async function dispatchCatalogueVisibilityAlert(
  opsAlerts: OpsAlertService | undefined,
  input: {
    kind: 'hidden' | 'returned';
    source: string;
    programmeIds: readonly string[];
    names: readonly string[];
    reason?: string;
    now: Date;
    occurredAt?: Date;
  },
): Promise<void> {
  if (!opsAlerts || input.programmeIds.length === 0) return;
  if (!isCatalogueVisibilityEmailEnabled()) return;
  try {
    const stamp = input.occurredAt
      ? input.occurredAt.toISOString()
      : input.now.toISOString().slice(0, 10);
    const reference = digestOf([
      `${input.kind}:${input.source}:${stamp}`,
      ...input.programmeIds,
    ]);
    await opsAlerts.dispatch({
      event:
        input.kind === 'hidden'
          ? 'ops.affiliate.catalogue_brands_hidden'
          : 'ops.affiliate.catalogue_brands_returned',
      occurrenceId: reference,
      vars: {
        count: String(input.programmeIds.length),
        items: namedItems(input.names),
        partner: partnerName(input.source),
        ...(input.reason ? { reason: input.reason } : {}),
        reference,
      },
      batchSize: input.programmeIds.length,
    });
  } catch (error) {
    logger.warn(
      `catalogue ${input.kind} ops alert failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

/**
 * #3112 S1: "refuse to hide anything when the list is under ~80% of the last
 * good run; alert instead." One email per partner, refusal kind and day.
 * Never throws.
 */
export async function dispatchCatalogueShortListAlert(
  opsAlerts: OpsAlertService | undefined,
  input: {
    source: string;
    why: 'feed_incomplete' | 'short_list' | 'baseline_unavailable';
    feedCount: number;
    baselineCount: number | null;
    minimumCount: number | null;
    now: Date;
  },
): Promise<void> {
  if (!opsAlerts) return;
  try {
    const day = input.now.toISOString().slice(0, 10);
    const reference = digestOf([
      `short-list:${input.source}:${input.why}:${day}`,
    ]);
    await opsAlerts.dispatch({
      event: 'ops.affiliate.catalogue_short_list',
      occurrenceId: reference,
      vars: {
        partner: partnerName(input.source),
        reason: input.why,
        count: String(input.feedCount),
        ...(input.baselineCount === null
          ? {}
          : { lastGoodCount: String(input.baselineCount) }),
        ...(input.minimumCount === null
          ? {}
          : { threshold: String(input.minimumCount) }),
        reference,
      },
    });
  } catch (error) {
    logger.warn(
      `catalogue short-list ops alert failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}
