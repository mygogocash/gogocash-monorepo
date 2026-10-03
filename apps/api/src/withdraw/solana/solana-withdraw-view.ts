import {
  SOLANA_CLAIM_STATE_DISPLAY,
  isSolanaClaimState,
  solanaClaimDisplayState,
  type SolanaClaimState,
  type SolanaDisplayState,
} from '@gogocash/contracts';

/**
 * #2988 — what a member may see of a Solana withdrawal (contract v0 §7.1,
 * §8.3). Pure.
 *
 * Never returned to a member: the consent message bytes, the consent
 * signature and nonce, the payout id, attempts (their wire bytes), the lease,
 * and the hold and review reasons (§7.1 "No hold or review reason is returned
 * to the member").
 */

/** `GET /withdraw/solana/withdrawals/:id` (§7.1). */
export interface SolanaWithdrawStatusView {
  readonly withdrawal_id: string;
  readonly status: string;
  readonly claim_state: string | null;
  readonly display_state: SolanaDisplayState | null;
  readonly cluster: string | null;
  readonly recipient: string | null;
  readonly payout_amount_atomic: string | null;
  readonly ledger_currency: string | null;
  readonly deducted_minor: string | null;
  readonly fee_minor: string | null;
  readonly receipt_address: string | null;
  readonly signature: string | null;
  readonly explorer_url: string | null;
  readonly created_at: string | null;
  readonly finalized_at: string | null;
  readonly next_poll_ms: number | null;
}

/** §7.1: `null` for terminal states. */
const NEXT_POLL_MS: Readonly<Record<SolanaClaimState, number | null>> = {
  reserved: 5000,
  sending: 5000,
  submitted: 3000,
  needs_review: 60000,
  finalized: null,
  released: null,
};

const EXPLORER = 'https://explorer.solana.com';

type RowLike = Record<string, unknown>;

const text = (value: unknown): string | null =>
  typeof value === 'string' ? value : null;

const iso = (value: unknown): string | null =>
  value instanceof Date && !Number.isNaN(value.getTime())
    ? value.toISOString()
    : null;

export function solanaWithdrawStatusView(
  row: RowLike,
): SolanaWithdrawStatusView {
  const claimState = text(row.solana_claim_state);
  const finalized = claimState === 'finalized';
  const cluster = text(row.solana_cluster);
  // §7.1: all three are null until the receipt is finalized.
  const receiptAddress = finalized ? text(row.solana_receipt_address) : null;
  const signature =
    finalized && row.solana_landed_by_foreign_tx !== true
      ? text(row.solana_signature)
      : null;
  let explorerUrl: string | null = null;
  if (finalized && (signature || receiptAddress)) {
    const path = signature
      ? `/tx/${signature}`
      : `/address/${receiptAddress as string}`;
    explorerUrl = `${EXPLORER}${path}${cluster === 'devnet' ? '?cluster=devnet' : ''}`;
  }
  return {
    withdrawal_id: String(row._id),
    status: String(row.status ?? ''),
    claim_state: claimState,
    display_state: solanaClaimDisplayState(claimState),
    cluster,
    recipient: text(row.solana_recipient),
    payout_amount_atomic: text(row.solana_amount_atomic),
    ledger_currency: text(row.currency),
    deducted_minor: text(row.solana_deducted_minor),
    fee_minor: text(row.solana_fee_minor),
    receipt_address: receiptAddress,
    signature,
    explorer_url: explorerUrl,
    created_at: iso(row.createdAt),
    finalized_at: iso(row.solana_finalized_at),
    next_poll_ms: isSolanaClaimState(claimState)
      ? NEXT_POLL_MS[claimState]
      : null,
  };
}

/**
 * The `solana_*` fields a legacy member list (`POST /withdraw/list-check`,
 * `GET /withdraw`, `GET /withdraw/detail/:id`) may keep: the claim state and
 * the cluster, as the admin list keeps them (§7.3), plus the computed
 * `solana_display_state` (§8.3). Everything else under `solana_` is dropped;
 * the full status view is `GET /withdraw/solana/withdrawals/:id`.
 */
const MEMBER_LIST_SOLANA_FIELDS: ReadonlySet<string> = new Set([
  'solana_claim_state',
  'solana_cluster',
]);

/**
 * Removes every unsafe `solana_*` field from one withdraw row. A row with no
 * `solana_*` field is returned as the same object, so the other lanes'
 * responses are byte-for-byte unchanged.
 */
export function projectWithdrawRowForMember<T>(row: T): T {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
  const source = row as unknown as RowLike;
  const keys = Object.keys(source);
  if (!keys.some((key) => key.startsWith('solana_'))) return row;
  const out: RowLike = {};
  for (const key of keys) {
    if (!key.startsWith('solana_') || MEMBER_LIST_SOLANA_FIELDS.has(key)) {
      out[key] = source[key];
    }
  }
  if (source.method === 'solana_usdc') {
    const state = source.solana_claim_state;
    out.solana_display_state = isSolanaClaimState(state)
      ? SOLANA_CLAIM_STATE_DISPLAY[state].displayState
      : null;
  }
  return out as T;
}

export function projectWithdrawRowsForMember<T>(rows: readonly T[]): T[] {
  return rows.map((row) => projectWithdrawRowForMember(row));
}

/**
 * The `solana_*` fields a member's PDPA access export keeps (s.30): their own
 * withdrawal, consent evidence, quote, recipient and receipt. Allowlisted so a
 * new field stays out until someone decides it belongs to the member.
 *
 * Withheld (operational internals or staff evidence, never the member's own
 * data): the active-slot flag, the sender lease and schedule, the hold and
 * review reasons (§7.1 "No hold or review reason is returned to the member"),
 * the attempt budget and retry counter, the receipt-seen stamp and the admin
 * release proof. Attempts keep their public signature and outcome only, never
 * the signed wire bytes.
 */
const DATA_EXPORT_SOLANA_FIELDS: ReadonlySet<string> = new Set([
  'solana_cluster',
  'solana_genesis_hash',
  'solana_program_id',
  'solana_mint',
  'solana_vault',
  'solana_vault_token_account',
  'solana_recipient',
  'solana_recipient_token_account',
  'solana_receipt_address',
  'solana_payout_id',
  'solana_amount_atomic',
  'solana_requested_minor',
  'solana_fee_minor',
  'solana_fee_policy_minor',
  'solana_fee_floor_minor',
  'solana_net_minor',
  'solana_value_minor',
  'solana_deducted_minor',
  'solana_remainder_minor',
  'solana_dust_policy',
  'solana_fx_source',
  'solana_fx_raw',
  'solana_fx_thb_per_usd_e8',
  'solana_fx_spread_bps',
  'solana_fx_as_of',
  'solana_fx_fetched_at',
  'solana_challenge_id',
  'solana_consent_message',
  'solana_consent_signature',
  'solana_consent_nonce',
  'solana_consent_domain',
  'solana_consent_uri',
  'solana_consent_issued_at_ms',
  'solana_consent_expiration_ms',
  'solana_consented_at',
  'solana_ata_sponsored',
  'solana_claim_state',
  'solana_attempts',
  'solana_signature',
  'solana_landed_slot',
  'solana_finalized_at',
  'solana_landed_by_foreign_tx',
  'solana_released_at',
]);

const DATA_EXPORT_ATTEMPT_FIELDS = [
  'n',
  'signature',
  'created_at',
  'broadcast_at',
  'outcome',
] as const;

function exportAttempts(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((attempt) => {
    if (!attempt || typeof attempt !== 'object') return attempt;
    const source = attempt as RowLike;
    const out: RowLike = {};
    for (const key of DATA_EXPORT_ATTEMPT_FIELDS) {
      if (key in source) out[key] = source[key];
    }
    return out;
  });
}

/**
 * One withdraw row for the PDPA access export. A row with no `solana_*` field
 * is returned as the same object, so the other lanes' export is unchanged.
 */
export function projectWithdrawRowForDataExport<T>(row: T): T {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
  const source = row as unknown as RowLike;
  const keys = Object.keys(source);
  if (!keys.some((key) => key.startsWith('solana_'))) return row;
  const out: RowLike = {};
  for (const key of keys) {
    if (!key.startsWith('solana_')) {
      out[key] = source[key];
    } else if (key === 'solana_attempts') {
      out[key] = exportAttempts(source[key]);
    } else if (DATA_EXPORT_SOLANA_FIELDS.has(key)) {
      out[key] = source[key];
    }
  }
  return out as T;
}
