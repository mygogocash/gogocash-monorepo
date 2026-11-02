import {
  ADMIN_V2_ORDER_STEP_BY_STATUS,
  type AdminV2CommerceOrderStatus,
  type AdminV2OrderActor,
  type AdminV2OrderActorKind,
  type AdminV2OrderHistoryEntry,
  type AdminV2OrderHistoryStep,
} from '@gogocash/contracts';

/** One stored history row on `commerce_orders.history`. */
export type StoredOrderHistoryEntry = {
  step: AdminV2OrderHistoryStep;
  at: Date;
  actor: {
    kind: AdminV2OrderActorKind;
    admin_id: string | null;
    label: string | null;
  };
  note: string | null;
};

export type OrderHistoryActorInput = {
  kind: AdminV2OrderActorKind;
  admin_id?: string | null;
  label?: string | null;
};

/**
 * Build the history step for a stored status. Oldest-first callers append;
 * this only shapes one row.
 */
export function orderHistoryEntryForStatus(
  status: AdminV2CommerceOrderStatus,
  actor: OrderHistoryActorInput,
  note: string | null | undefined,
  at: Date = new Date(),
): StoredOrderHistoryEntry {
  const step = ADMIN_V2_ORDER_STEP_BY_STATUS[status];
  const trimmed =
    typeof note === 'string' && note.trim() ? note.trim().slice(0, 1000) : null;
  return {
    step,
    at,
    actor: {
      kind: actor.kind,
      admin_id:
        actor.kind === 'admin'
          ? typeof actor.admin_id === 'string' && actor.admin_id.trim()
            ? actor.admin_id.trim()
            : null
          : null,
      label:
        actor.kind === 'admin'
          ? typeof actor.label === 'string' && actor.label.trim()
            ? actor.label.trim()
            : null
          : null,
    },
    note: trimmed,
  };
}

function presentActor(raw: unknown): AdminV2OrderActor {
  if (!raw || typeof raw !== 'object') {
    return { kind: 'system', admin_id: null, label: null };
  }
  const row = raw as Record<string, unknown>;
  const kind: AdminV2OrderActorKind =
    row.kind === 'member' || row.kind === 'admin' || row.kind === 'system'
      ? row.kind
      : 'system';
  if (kind !== 'admin') {
    return { kind, admin_id: null, label: null };
  }
  return {
    kind,
    admin_id:
      typeof row.admin_id === 'string' && row.admin_id.trim()
        ? row.admin_id.trim()
        : null,
    label:
      typeof row.label === 'string' && row.label.trim()
        ? row.label.trim()
        : null,
  };
}

function presentAt(raw: unknown): string | null {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return raw.toISOString();
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return null;
}

/**
 * Present stored history oldest-first. Pre-#4255 orders (no field) answer [].
 */
export function presentOrderHistory(raw: unknown): AdminV2OrderHistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: AdminV2OrderHistoryEntry[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const row = entry as Record<string, unknown>;
    const step = row.step;
    if (
      step !== 'made' &&
      step !== 'paid' &&
      step !== 'packing' &&
      step !== 'sent' &&
      step !== 'cancelled' &&
      step !== 'refunded'
    ) {
      continue;
    }
    const at = presentAt(row.at);
    if (!at) continue;
    out.push({
      step,
      at,
      actor: presentActor(row.actor),
      note:
        typeof row.note === 'string' && row.note.trim()
          ? row.note.trim()
          : null,
    });
  }
  return out;
}

/** Clear words when a product save repeats a size SKU (#4255). */
export const DUPLICATE_VARIANT_SKU_MESSAGE =
  'Two sizes share the same SKU. Give each size its own SKU before saving.';

/** First duplicate variant SKU (case-insensitive, trimmed), or null. */
export function findDuplicateVariantSku(
  variants: ReadonlyArray<{ sku?: unknown }> | null | undefined,
): string | null {
  if (!Array.isArray(variants)) return null;
  const seen = new Set<string>();
  for (const variant of variants) {
    const raw = typeof variant?.sku === 'string' ? variant.sku.trim() : '';
    if (!raw) continue;
    const key = raw.toLowerCase();
    if (seen.has(key)) return raw;
    seen.add(key);
  }
  return null;
}
