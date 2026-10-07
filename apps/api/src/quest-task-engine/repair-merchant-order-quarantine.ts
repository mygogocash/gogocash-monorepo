/**
 * #3093 — re-process quest_conversion_quarantine rows parked as
 * merchant_order_identity_conflict after the order-identity fix.
 *
 * Dry-run by default. Apply re-ingests the quarantined payload through the
 * conversion lifecycle and marks the quarantine row resolved on applied /
 * duplicate. Idempotent: already-resolved rows are skipped; a second apply on
 * a still-pending row that already credited returns duplicate and resolves.
 *
 * Never run against production from an agent. Founder/ops only, after dry-run
 * receipt review — see docs/runbooks/3093-merchant-order-identity-repair.md.
 */

export const MERCHANT_ORDER_IDENTITY_CONFLICT =
  'merchant_order_identity_conflict';

export type MerchantOrderQuarantineRow = {
  _id?: unknown;
  status?: unknown;
  reason?: unknown;
  source?: unknown;
  provider_account?: unknown;
  provider_conversion_id?: unknown;
  payload?: Record<string, unknown> | null;
  authoritative_payload?: Record<string, unknown> | null;
  authoritative_verified_at?: Date | null;
};

export type MerchantOrderQuarantineRepairPlan = {
  quarantineId: string;
  source: string;
  providerAccountHash: string;
  providerConversionIdHash: string;
  strategy: string;
  merchantId: number | null;
  hasAuthoritativePayload: boolean;
};

export type MerchantOrderQuarantineRepairReport = {
  mode: 'dry-run' | 'apply';
  scanned: number;
  planned: number;
  applied: number;
  duplicates: number;
  failed: number;
  skipped: number;
  plans: MerchantOrderQuarantineRepairPlan[];
};

type HashFn = (value: string) => string;

export type MerchantOrderQuarantineRepairDeps = {
  hash: HashFn;
  resolveStrategy: (payload: Record<string, unknown>) => string;
  resolveMerchantId: (payload: Record<string, unknown>) => number | null;
  ingest: (
    payload: Record<string, unknown>,
    options: {
      adapter: 'reconciliation';
      authoritative: boolean;
      occurred_at?: Date;
    },
  ) => Promise<{ outcome: string; source_event_id?: string }>;
  markResolved: (
    quarantineId: string,
    sourceEventId?: string,
  ) => Promise<boolean>;
};

function shaPrefix(hash: HashFn, value: unknown): string {
  return hash(String(value ?? '')).slice(0, 12);
}

export function pickRepairPayload(
  row: MerchantOrderQuarantineRow,
): Record<string, unknown> | null {
  const authoritative =
    row.authoritative_payload &&
    typeof row.authoritative_payload === 'object' &&
    !Array.isArray(row.authoritative_payload)
      ? row.authoritative_payload
      : null;
  if (authoritative) return { ...authoritative };
  const payload =
    row.payload &&
    typeof row.payload === 'object' &&
    !Array.isArray(row.payload)
      ? row.payload
      : null;
  return payload ? { ...payload } : null;
}

export function planMerchantOrderQuarantineRepair(
  rows: readonly MerchantOrderQuarantineRow[],
  deps: Pick<
    MerchantOrderQuarantineRepairDeps,
    'hash' | 'resolveStrategy' | 'resolveMerchantId'
  >,
): MerchantOrderQuarantineRepairPlan[] {
  const plans: MerchantOrderQuarantineRepairPlan[] = [];
  for (const row of rows) {
    if (row.status !== 'pending') continue;
    if (row.reason !== MERCHANT_ORDER_IDENTITY_CONFLICT) continue;
    const payload = pickRepairPayload(row);
    if (!payload) continue;
    plans.push({
      quarantineId: String(row._id ?? ''),
      source: String(row.source ?? payload.source ?? 'unknown'),
      providerAccountHash: shaPrefix(deps.hash, row.provider_account),
      providerConversionIdHash: shaPrefix(
        deps.hash,
        row.provider_conversion_id,
      ),
      strategy: deps.resolveStrategy(payload),
      merchantId: deps.resolveMerchantId(payload),
      hasAuthoritativePayload: Boolean(row.authoritative_payload),
    });
  }
  return plans.filter((plan) => plan.quarantineId);
}

export async function runMerchantOrderQuarantineRepair(
  rows: readonly MerchantOrderQuarantineRow[],
  options: { apply: boolean },
  deps: MerchantOrderQuarantineRepairDeps,
): Promise<MerchantOrderQuarantineRepairReport> {
  const plans = planMerchantOrderQuarantineRepair(rows, deps);
  const report: MerchantOrderQuarantineRepairReport = {
    mode: options.apply ? 'apply' : 'dry-run',
    scanned: rows.length,
    planned: plans.length,
    applied: 0,
    duplicates: 0,
    failed: 0,
    skipped: Math.max(0, rows.length - plans.length),
    plans: options.apply ? [] : plans,
  };

  if (!options.apply) return report;

  const byId = new Map(
    rows.map((row) => [String(row._id ?? ''), row] as const),
  );
  for (const plan of plans) {
    const row = byId.get(plan.quarantineId);
    const payload = row ? pickRepairPayload(row) : null;
    if (!payload) {
      report.failed += 1;
      continue;
    }
    try {
      const outcome = await deps.ingest(payload, {
        adapter: 'reconciliation',
        authoritative: true,
        ...(row?.authoritative_verified_at instanceof Date
          ? { occurred_at: row.authoritative_verified_at }
          : {}),
      });
      if (outcome.outcome === 'applied') {
        const marked = await deps.markResolved(
          plan.quarantineId,
          outcome.source_event_id,
        );
        if (marked) report.applied += 1;
        else report.failed += 1;
        continue;
      }
      if (outcome.outcome === 'duplicate') {
        const marked = await deps.markResolved(
          plan.quarantineId,
          outcome.source_event_id,
        );
        if (marked) report.duplicates += 1;
        else report.failed += 1;
        continue;
      }
      report.failed += 1;
    } catch {
      report.failed += 1;
    }
  }
  return report;
}
