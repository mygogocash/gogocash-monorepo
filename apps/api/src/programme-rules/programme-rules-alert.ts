import { partnerLabel } from 'src/admin/brand-pages/brand-page.util';
import type { OpsAlertVars } from 'src/ops-alert/ops-alert-event.catalog';

import {
  promotionMethodLabels,
  type CashbackRule,
} from './programme-rules.terms';

/**
 * #3130 slice D: opt-in switch for the "programme rules changed" ops alert.
 * Fail-closed like the other new alerts: only the literal `1` turns it on;
 * unset, `0`, `true` and `' 1 '` keep it off. Read on every change, so
 * flipping it needs no code deploy (a restart with the new value).
 */
export const PROGRAMME_RULES_ALERT_ENABLED_ENV =
  'PROGRAMME_RULES_ALERT_ENABLED';

export function isProgrammeRulesAlertEnabled(
  raw: string | undefined = process.env[PROGRAMME_RULES_ALERT_ENABLED_ENV],
): boolean {
  return raw === '1';
}

/** At most this many alerts per sync run; the rest are logged and listed in admin. */
export const PROGRAMME_RULES_MAX_ALERTS_PER_RUN = 25;

export type ProgrammeRulesChange = {
  reason: 'partner_terms_changed' | 'rules_record_changed';
  source: string;
  programme_id: string;
  programme_name: string | null;
  sequence: number;
  cashback: CashbackRule;
  allowed_methods: readonly string[];
  prohibited_methods: readonly string[];
  recorded_at: Date;
};

const CASHBACK_WORDS: Record<CashbackRule, string> = {
  prohibited: 'Prohibited',
  allowed: 'Allowed',
  unknown: 'Not clear from the text',
};

/** One alert per programme per change: the record's own sequence. */
export function programmeRulesOccurrenceId(
  change: ProgrammeRulesChange,
): string {
  const kind =
    change.reason === 'rules_record_changed' ? 'operator' : 'partner_terms';
  return `${change.source}:${change.programme_id}:${kind}:${change.sequence}`;
}

/** Programme data only: names, ids, methods. Never a member. */
export function programmeRulesAlertVars(
  change: ProgrammeRulesChange,
): OpsAlertVars {
  const prohibited = promotionMethodLabels(change.prohibited_methods);
  const allowed = promotionMethodLabels(change.allowed_methods);
  return {
    reason: change.reason,
    shop: change.programme_name ?? undefined,
    partner: partnerLabel(change.source),
    offerId: change.programme_id,
    cashbackRule: CASHBACK_WORDS[change.cashback],
    occurredAt: change.recorded_at.toISOString(),
    reference: `#${change.sequence}`,
    items: [
      prohibited ? `Prohibited: ${prohibited}` : '',
      allowed ? `Allowed: ${allowed}` : '',
    ]
      .filter(Boolean)
      .join(' | '),
  };
}
