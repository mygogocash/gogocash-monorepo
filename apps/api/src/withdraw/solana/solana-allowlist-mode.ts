import { isStrictBase58 } from './solana-base58';

/**
 * #3123 — the Solana pilot allowlist mode (contract v0 §7.6, review GRAPH-3).
 *
 * The mode is derived from the cluster and from nothing else, never from a
 * variable:
 * - devnet is user-only: the entry is `{user_id}`, any wallet works the first
 *   time, and the first verified submit binds the member to that wallet.
 * - mainnet is pinned: the entry is `{user_id, wallet}` and the recipient must
 *   equal the pinned wallet.
 *
 * `evaluateSolanaAllowlist` is pure. It answers one question for one stage
 * (config, challenge, submit, send) and returns the exact refusal each §7.1,
 * §7.6 and §9.1 cell requires. Callers load the entry and both bindings first
 * (the submit inside its serialized transaction, so the answer cannot go stale
 * before the insert).
 *
 * Base58 is compared as exact strings: no trimming and no case folding.
 */

export type SolanaAllowlistCluster = 'devnet' | 'mainnet';

export type SolanaAllowlistMode = 'user_only' | 'pinned';

export type SolanaAllowlistStage = 'config' | 'challenge' | 'submit' | 'send';

export function solanaAllowlistMode(
  cluster: SolanaAllowlistCluster,
): SolanaAllowlistMode {
  return cluster === 'mainnet' ? 'pinned' : 'user_only';
}

/** The member's `solana_allowlist` row, as far as the evaluator needs it. */
export interface SolanaAllowlistEntryView {
  readonly wallet?: string | null;
}

/** A `solana_wallet_bindings` row; `user_id` as 24-char hex. */
export interface SolanaWalletBindingView {
  readonly user_id: string;
  readonly recipient: string;
}

export interface SolanaAllowlistCheck {
  readonly cluster: SolanaAllowlistCluster;
  readonly stage: SolanaAllowlistStage;
  /** The member asking, as 24-char hex. */
  readonly userId: string;
  readonly entry: SolanaAllowlistEntryView | null;
  /** The binding whose `user_id` is this member, if any. */
  readonly memberBinding: SolanaWalletBindingView | null;
  /** The binding whose `recipient` is the requested wallet, if any. */
  readonly recipientBinding: SolanaWalletBindingView | null;
  /**
   * The wallet the member asked for (challenge), signed for (submit) or the
   * row's `solana_recipient` (send). `null` only at config, which has none.
   */
  readonly recipient: string | null;
}

/** `GET config`: `enabled: false` with this reason (§7.1). */
type ConfigDisabled = {
  readonly ok: false;
  readonly unavailable_reason: 'disabled';
};

/** Challenge and submit membership gate: identical to a rail that is off. */
type RailDisabled = {
  readonly ok: false;
  readonly status: 503;
  readonly code: 'SOLANA_RAIL_UNAVAILABLE';
  readonly unavailable_reason: 'disabled';
};

type RecipientRefused = {
  readonly ok: false;
  readonly status: 409;
  readonly code: 'SOLANA_RECIPIENT_IN_USE' | 'SOLANA_RECIPIENT_NOT_ALLOWED';
};

/** Sender: T6 to `needs_review` (§8.2, §9.1). Never sent. */
type SendReview = {
  readonly ok: false;
  readonly review_reason: 'allowlist_removed';
};

export type SolanaAllowlistResult =
  | {
      readonly ok: true;
      /**
       * Submit only: the binding to insert inside the submit transaction,
       * `consent` on devnet and `pinned` on mainnet (§6.8). `null` when the
       * member is already bound to this wallet, and at every other stage.
       */
      readonly bind: 'consent' | 'pinned' | null;
    }
  | ConfigDisabled
  | RailDisabled
  | RecipientRefused
  | SendReview;

const CONFIG_DISABLED: ConfigDisabled = {
  ok: false,
  unavailable_reason: 'disabled',
};

const RAIL_DISABLED: RailDisabled = {
  ok: false,
  status: 503,
  code: 'SOLANA_RAIL_UNAVAILABLE',
  unavailable_reason: 'disabled',
};

const IN_USE: RecipientRefused = {
  ok: false,
  status: 409,
  code: 'SOLANA_RECIPIENT_IN_USE',
};

const NOT_ALLOWED: RecipientRefused = {
  ok: false,
  status: 409,
  code: 'SOLANA_RECIPIENT_NOT_ALLOWED',
};

const SEND_REVIEW: SendReview = {
  ok: false,
  review_reason: 'allowlist_removed',
};

const OK = { ok: true, bind: null } as const;

/**
 * An entry counts only in the shape its cluster's mode requires. A devnet
 * entry that carries a wallet, or a mainnet entry without a strict-base58 pin,
 * is treated as no entry: the allowlist fails closed (e.g. after a cluster
 * switch, every devnet entry stops admitting anyone on mainnet).
 */
function admittedEntry(
  cluster: SolanaAllowlistCluster,
  entry: SolanaAllowlistEntryView | null,
): SolanaAllowlistEntryView | null {
  if (!entry) return null;
  const wallet = entry.wallet;
  if (solanaAllowlistMode(cluster) === 'pinned') {
    return isStrictBase58(wallet, 32) ? entry : null;
  }
  return wallet === undefined || wallet === null ? entry : null;
}

export function evaluateSolanaAllowlist(
  check: SolanaAllowlistCheck,
): SolanaAllowlistResult {
  const { cluster, stage, userId, memberBinding, recipientBinding } = check;
  const entry = admittedEntry(cluster, check.entry);
  const pinned = solanaAllowlistMode(cluster) === 'pinned';

  if (stage === 'config') {
    // Membership only: config has no recipient, and a non-member must see a
    // response identical to a rail that is off (SEC-12).
    return entry ? OK : CONFIG_DISABLED;
  }

  const recipient = check.recipient;
  if (typeof recipient !== 'string') {
    throw new TypeError(`A recipient is required at the ${stage} stage.`);
  }
  const heldByAnother =
    recipientBinding !== null && recipientBinding.user_id !== userId;
  const boundElsewhere =
    memberBinding !== null && memberBinding.recipient !== recipient;
  const pinMismatch = pinned && entry !== null && entry.wallet !== recipient;

  if (stage === 'send') {
    // §9.1: the allowlist still holds the member and, on mainnet, the pin
    // equals the row's recipient; otherwise T6 `allowlist_removed`. The submit
    // wrote this member's binding to exactly this wallet in the same
    // transaction as the row, so any other binding state is the same backstop.
    const bound = memberBinding !== null && !boundElsewhere && !heldByAnother;
    return entry && !pinMismatch && bound ? OK : SEND_REVIEW;
  }

  // §7.1 challenge step 1 and submit steps 8 and 9.2: a non-member gets the
  // response of a rail that is off, before any recipient state is observable.
  if (!entry) return RAIL_DISABLED;

  if (stage === 'challenge') {
    // §7.1 challenge step 6, in its order: held by another account first,
    // then bound or pinned to a different wallet.
    if (heldByAnother) return IN_USE;
    if (boundElsewhere || pinMismatch) return NOT_ALLOWED;
    return OK;
  }

  // Submit. §7.1 step 9.2 checks the mainnet pin before step 9.3 touches the
  // binding; a binding to another wallet is the unique `user_id` duplicate,
  // which §6.8 maps to SOLANA_RECIPIENT_NOT_ALLOWED.
  if (pinMismatch) return NOT_ALLOWED;
  if (heldByAnother) return IN_USE;
  if (boundElsewhere) return NOT_ALLOWED;
  if (memberBinding !== null) return OK;
  return { ok: true, bind: pinned ? 'pinned' : 'consent' };
}
