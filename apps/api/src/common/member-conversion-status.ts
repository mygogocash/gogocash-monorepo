/**
 * #3107 / #3127 D1·D3·C1 — member-facing conversion ladder.
 *
 * Members see only Pending / Confirmed / Rejected. Confirmed means the partner
 * has paid GGC (Involve `paid`). Partner-approved-not-paid stays Pending.
 * Quarantined holds the team is still checking also show as Pending (#3095:
 * never Failed for a partner-approved hold).
 *
 * Storage keeps the network spelling (`pending` / `approved` / `paid` /
 * `rejected` / `quarantined` / …). This module is the single place that maps
 * those spellings onto the member ladder, decides withdrawable, and enforces
 * forward-only status moves.
 */

export const MEMBER_CONVERSION_STATUSES = [
  'Pending',
  'Confirmed',
  'Rejected',
] as const;

export type MemberConversionStatus =
  (typeof MEMBER_CONVERSION_STATUSES)[number];

/** Machine form of {@link MemberConversionStatus} for API `conversion_status` rewrites. */
export type MemberConversionStatusKey = 'pending' | 'confirmed' | 'rejected';

const REJECTED_NETWORK_STATUSES = new Set([
  'rejected',
  'reversed',
  'cancelled',
  'canceled',
  'declined',
  'failed',
]);

/**
 * Trim + lowercase only. Deliberately does NOT fold `paid → approved` — that
 * fold is what made approved-not-paid withdrawable (#3107).
 */
export function normalizeNetworkConversionStatus(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase();
}

/**
 * True when the stored (or raw partner) status means the partner has paid GGC.
 *
 * Legacy ingest folded Involve `paid` into `approved` and left the original
 * spelling on `raw.status` / `raw.conversion_status`. Those folded rows must
 * still count as Confirmed / withdrawable until a re-read rewrites the stored
 * field, or every previously-paid balance would drop to zero on deploy.
 */
export function isPartnerPaidConversion(row: {
  conversion_status?: unknown;
  raw?: unknown;
}): boolean {
  const stored = normalizeNetworkConversionStatus(row.conversion_status);
  if (stored === 'paid') return true;
  if (stored !== 'approved' && stored !== '') return false;
  const raw =
    row.raw && typeof row.raw === 'object'
      ? (row.raw as Record<string, unknown>)
      : undefined;
  if (!raw) return false;
  const rawStatus = normalizeNetworkConversionStatus(
    raw.status ?? raw.conversion_status,
  );
  return rawStatus === 'paid';
}

export function isRejectedNetworkConversionStatus(value: unknown): boolean {
  return REJECTED_NETWORK_STATUSES.has(normalizeNetworkConversionStatus(value));
}

/**
 * D1 status ladder. Quarantined + partner-rejected original → Rejected;
 * quarantined otherwise → Pending (#3095 coordination: not Failed).
 */
export function mapMemberConversionStatus(
  conversionStatus: unknown,
  originalConversionStatus?: unknown,
): MemberConversionStatus {
  const status = normalizeNetworkConversionStatus(conversionStatus);

  if (status === 'quarantined') {
    return isRejectedNetworkConversionStatus(originalConversionStatus)
      ? 'Rejected'
      : 'Pending';
  }
  if (status === 'paid') return 'Confirmed';
  if (isRejectedNetworkConversionStatus(status)) return 'Rejected';

  // approved / pending / processing / yet_to_consume / unknown / empty → Pending
  return 'Pending';
}

/**
 * Member ladder for a stored conversion row, honouring legacy folded `paid`
 * that still lives on `raw.status`.
 */
export function mapMemberConversionStatusForRow(row: {
  conversion_status?: unknown;
  raw?: unknown;
  original_conversion_status?: unknown;
}): MemberConversionStatus {
  if (isPartnerPaidConversion(row)) return 'Confirmed';
  const original =
    row.original_conversion_status ??
    (row.raw && typeof row.raw === 'object'
      ? (row.raw as Record<string, unknown>).original_conversion_status
      : undefined);
  return mapMemberConversionStatus(row.conversion_status, original);
}

export function memberStatusKey(
  status: MemberConversionStatus,
): MemberConversionStatusKey {
  switch (status) {
    case 'Pending':
      return 'pending';
    case 'Confirmed':
      return 'confirmed';
    case 'Rejected':
      return 'rejected';
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

/** Rank for forward-only moves. Terminal ranks never decrease. */
export function memberStatusRank(status: MemberConversionStatus): number {
  switch (status) {
    case 'Pending':
      return 0;
    case 'Confirmed':
    case 'Rejected':
      return 1;
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

/**
 * Forward-only guard (#3107 / C1). A notice may create or keep Pending; it may
 * never move Confirmed/Rejected back to Pending, and may never flip one
 * terminal into the other (reversals after Confirmed become their own line).
 */
export function canAdvanceMemberConversionStatus(
  from: MemberConversionStatus | undefined,
  to: MemberConversionStatus,
): boolean {
  if (from === undefined) return true;
  if (from === to) return true;
  if (memberStatusRank(from) === 0 && memberStatusRank(to) === 1) return true;
  return false;
}

export function canAdvanceNetworkConversionStatus(
  fromStatus: unknown,
  toStatus: unknown,
  options: {
    fromOriginal?: unknown;
    toOriginal?: unknown;
    fromRaw?: unknown;
    toRaw?: unknown;
  } = {},
): boolean {
  const from = mapMemberConversionStatusForRow({
    conversion_status: fromStatus,
    original_conversion_status: options.fromOriginal,
    raw: options.fromRaw,
  });
  const to = mapMemberConversionStatusForRow({
    conversion_status: toStatus,
    original_conversion_status: options.toOriginal,
    raw: options.toRaw,
  });
  return canAdvanceMemberConversionStatus(from, to);
}

/**
 * Exact, indexable Mongo match for withdrawable (Confirmed / partner-paid).
 *
 * Also matches legacy folded rows whose stored status is `approved` but whose
 * postback `raw.status` is still `paid`. Fresh object per call (Mongoose
 * mutates filters).
 */
export function confirmedConversionStatusMongoMatch(): {
  $or: Array<Record<string, unknown>>;
} {
  return {
    $or: [
      { conversion_status: 'paid' },
      {
        conversion_status: 'approved',
        'raw.status': 'paid',
      },
      {
        conversion_status: 'approved',
        'raw.conversion_status': 'paid',
      },
    ],
  };
}

/**
 * User-scoped withdrawable match — tolerant spelling on the indexed
 * `conversion_status` field, plus the legacy raw.status=paid escape hatch.
 */
export function confirmedConversionStatusMongoMatchUserScoped(): {
  $or: Array<Record<string, unknown>>;
} {
  return {
    $or: [
      { conversion_status: /^\s*paid\s*$/i },
      {
        conversion_status: /^\s*approved\s*$/i,
        'raw.status': /^\s*paid\s*$/i,
      },
      {
        conversion_status: /^\s*approved\s*$/i,
        'raw.conversion_status': /^\s*paid\s*$/i,
      },
    ],
  };
}
