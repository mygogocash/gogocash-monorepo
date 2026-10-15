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
 *
 * Rewards GoGoCash pays from its own pocket — admin rewards (Create Reward) and
 * quest prizes — have no partner to pay GGC. Their writers store `approved` and
 * nothing ever moves them to `paid`, so they are settled (Confirmed,
 * withdrawable) once approved. Without this they dropped out of the balance
 * when #3361 made withdrawable partner-paid only.
 *
 * Only the server-written `quest_synthetic_reward` marker settles a reward.
 * The reserved offer name alone does not: a partner row can carry that name and
 * reach `approved` through an ops quarantine release, and unmarked legacy rows
 * are settled only once the legacy reward reconciler validates and marks them.
 *
 * Referral bonuses are NOT settled here: a bonus hands on GGC's fee from a
 * friend's purchase, and it is minted while that purchase is only
 * partner-approved, so it stays out of the balance (GGC gets paid before the
 * member does). There is no settle step for bonuses yet.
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

/**
 * True for an approved reward GoGoCash pays from its own pocket: an admin reward
 * (Create Reward) or a quest prize. Every such writer sets the server-only
 * `quest_synthetic_reward` marker, and provider feeds cannot set it (ingest
 * strips it). Referral bonuses are excluded (see the module comment).
 */
export function isGoGoCashFundedPayout(row: {
  conversion_status?: unknown;
  quest_synthetic_reward?: unknown;
}): boolean {
  const status = normalizeNetworkConversionStatus(row.conversion_status);
  if (status !== 'approved' && status !== 'paid') return false;
  return row.quest_synthetic_reward === true;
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
 * that still lives on `raw.status`, and settling approved GoGoCash-funded
 * rewards (pass `quest_synthetic_reward` to enable that).
 */
export function mapMemberConversionStatusForRow(row: {
  conversion_status?: unknown;
  raw?: unknown;
  original_conversion_status?: unknown;
  quest_synthetic_reward?: unknown;
}): MemberConversionStatus {
  if (isPartnerPaidConversion(row) || isGoGoCashFundedPayout(row)) {
    return 'Confirmed';
  }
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
 * postback `raw.status` is still `paid`, and approved GoGoCash-funded rewards
 * ({@link isGoGoCashFundedPayout}). Fresh object per call (Mongoose mutates
 * filters).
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
      { conversion_status: 'approved', quest_synthetic_reward: true },
    ],
  };
}

/**
 * User-scoped withdrawable match — tolerant spelling on the indexed
 * `conversion_status` field, plus the legacy raw.status=paid escape hatch and
 * approved GoGoCash-funded rewards.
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
      { conversion_status: /^\s*approved\s*$/i, quest_synthetic_reward: true },
    ],
  };
}
