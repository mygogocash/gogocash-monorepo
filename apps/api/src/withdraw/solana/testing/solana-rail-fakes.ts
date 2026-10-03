/**
 * Spec-only doubles for the Solana sender and reconciler (#2989): real keys,
 * a real consent signature and real PDAs over the vendored SDK, a scripted
 * chain, and an in-memory ledger whose compare-and-set rules mirror
 * `SolanaLedgerTransitions` (which `*.mongo.integration.spec.ts` proves
 * against a real replica set). Not used by any production path.
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  type KeyObject,
} from 'node:crypto';

import {
  findClassicAta,
  findReceiptPda,
  findVaultPda,
  generated,
  payoutIdFromHex,
  renderConsentMessage,
  USDC_MINT,
  V0_PLACEHOLDER_PROGRAM_ID,
  type DeploymentFields,
} from '@gogocash/solana-cashback';
import {
  address,
  createKeyPairFromBytes,
  getBase58Decoder,
  type Address,
} from '@solana/kit';
import { Types, type ClientSession } from 'mongoose';

import type { SolanaWithdrawAttempt } from '../../schemas/withdraw.schema';
import type {
  SolanaAttemptOutcomeChange,
  SolanaClaimLedger,
  SolanaClaimRow,
  SolanaFinalizedRow,
  SolanaFinalizeInput,
  SolanaFinalizeResult,
  SolanaRailTotals,
  SolanaRetryInput,
} from '../solana-ledger-transitions';
import { SOLANA_LEASE_MS } from '../solana-ledger-transitions';
import { SolanaRpcError, type SolanaRawAccount } from '../solana-rpc.client';
import type {
  SolanaSendRpc,
  SolanaSignatureStatus,
  SolanaSimulation,
} from '../solana-send-rpc.client';
import type { SolanaSigner } from '../solana-signer';

const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
export const PROGRAM: Address = V0_PLACEHOLDER_PROGRAM_ID;
export const MINT: Address = USDC_MINT.devnet;
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const SYSTEM_PROGRAM = '11111111111111111111111111111111';
const SYSVAR_CLOCK = 'SysvarC1ock11111111111111111111111111111111';
const BLOCKHASH = '4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM';

const base58 = getBase58Decoder();

export interface TestKey {
  readonly address: string;
  readonly publicKey: Uint8Array;
  readonly privateKey: KeyObject;
  keyPair(): Promise<CryptoKeyPair>;
}

/** A deterministic Ed25519 test key; never a real wallet. */
export function testKey(label: string): TestKey {
  const seed = createHash('sha256')
    .update(`gogocash a5 spec ${label}`)
    .digest();
  const privateKey = createPrivateKey({
    key: Buffer.concat([
      Buffer.from('302e020100300506032b657004220420', 'hex'),
      seed,
    ]),
    format: 'der',
    type: 'pkcs8',
  });
  const spki = createPublicKey(privateKey).export({
    format: 'der',
    type: 'spki',
  });
  const publicKey = Uint8Array.from(spki.subarray(-32));
  return {
    address: base58.decode(publicKey),
    publicKey,
    privateKey,
    keyPair: () =>
      createKeyPairFromBytes(Uint8Array.from([...seed, ...publicKey]), false),
  };
}

export interface RailFixture {
  readonly feePayer: TestKey;
  readonly claimAuthority: TestKey;
  readonly recipient: TestKey;
  readonly vault: string;
  readonly vaultBump: number;
  readonly vaultTokenAccount: string;
  readonly recipientTokenAccount: string;
  readonly running: DeploymentFields;
  signer(): Promise<SolanaSigner>;
}

export async function railFixture(): Promise<RailFixture> {
  const feePayer = testKey('fee payer');
  const claimAuthority = testKey('claim authority');
  const recipient = testKey('recipient');
  const vault = await findVaultPda({ programAddress: PROGRAM, mint: MINT });
  const vaultTokenAccount = await findClassicAta({
    owner: vault.address,
    mint: MINT,
  });
  const recipientTokenAccount = await findClassicAta({
    owner: address(recipient.address),
    mint: MINT,
  });
  return {
    feePayer,
    claimAuthority,
    recipient,
    vault: vault.address,
    vaultBump: vault.bump,
    vaultTokenAccount,
    recipientTokenAccount,
    running: {
      cluster: 'devnet',
      genesisHash: DEVNET_GENESIS,
      programId: PROGRAM,
      mint: MINT,
      vault: vault.address,
      vaultTokenAccount,
    },
    signer: async () => ({
      feePayer: feePayer.address,
      claimAuthority: claimAuthority.address,
      keyPairs: [await feePayer.keyPair(), await claimAuthority.keyPair()],
    }),
  };
}

const AMOUNT_ATOMIC = 3_972_030n;

/** A `reserved` row as the A4 intake would write it, with a valid consent. */
export async function reservedRow(
  fixture: RailFixture,
  overrides: Partial<SolanaClaimRow> = {},
): Promise<SolanaClaimRow> {
  const _id = new Types.ObjectId();
  const payoutIdHex = createHash('sha256').update(String(_id)).digest('hex');
  const receipt = await findReceiptPda({
    programAddress: PROGRAM,
    vault: address(fixture.vault),
    payoutId: payoutIdFromHex(payoutIdHex),
  });
  const issuedAtMs = Date.parse('2026-10-03T00:00:00.000Z');
  const message = renderConsentMessage({
    cluster: 'devnet',
    recipient: fixture.recipient.address,
    amountAtomic: AMOUNT_ATOMIC,
    deductedMinor: 15000n,
    feeMinor: 1500n,
    nonce: '75443685f715416cc93848184b356559',
    issuedAtMs,
    withdrawalId: _id.toHexString(),
    payoutIdHex,
    programId: PROGRAM,
  });
  const signature = sign(null, message, fixture.recipient.privateKey);
  return {
    _id,
    user_id: new Types.ObjectId(),
    status: 'pending',
    method: 'solana_usdc',
    amount_net: 135,
    currency: 'THB',
    createdAt: new Date(issuedAtMs),
    solana_cluster: 'devnet',
    solana_genesis_hash: DEVNET_GENESIS,
    solana_program_id: PROGRAM,
    solana_mint: MINT,
    solana_vault: fixture.vault,
    solana_vault_token_account: fixture.vaultTokenAccount,
    solana_recipient: fixture.recipient.address,
    solana_recipient_token_account: fixture.recipientTokenAccount,
    solana_receipt_address: receipt.address,
    solana_payout_id: payoutIdHex,
    solana_amount_atomic: AMOUNT_ATOMIC.toString(),
    solana_deducted_minor: '15000',
    solana_fee_minor: '1500',
    solana_consent_message: Buffer.from(message),
    solana_consent_signature: base58.decode(signature),
    solana_consent_nonce: '75443685f715416cc93848184b356559',
    solana_consent_domain: 'app-staging.gogocash.co',
    solana_consent_uri: 'https://app-staging.gogocash.co',
    solana_consent_issued_at_ms: issuedAtMs,
    solana_consent_expiration_ms: issuedAtMs + 300_000,
    solana_claim_state: 'reserved',
    solana_next_attempt_at: new Date(issuedAtMs),
    solana_attempt_limit: 5,
    solana_sim_retries: 0,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Account bytes
// ---------------------------------------------------------------------------

export function vaultAccount(
  fixture: RailFixture,
  overrides: { paused?: boolean; claimAuthority?: string } = {},
): SolanaRawAccount {
  const data = generated.getVaultEncoder().encode({
    version: 1,
    bump: fixture.vaultBump,
    paused: overrides.paused ?? false,
    decimals: 6,
    mint: MINT,
    vaultTokenAccount: address(fixture.vaultTokenAccount),
    admin: address(testKey('admin').address),
    pendingAdmin: address(SYSTEM_PROGRAM),
    guardian: address(testKey('guardian').address),
    claimAuthority: address(
      overrides.claimAuthority ?? fixture.claimAuthority.address,
    ),
    maxPerClaim: 5_000_000n,
    maxPerDay: 20_000_000n,
    currentDay: 20729n,
    claimedToday: 0n,
    totalClaimed: 0n,
    claimCount: 0n,
    totalWithdrawn: 0n,
    reserved: new Uint8Array(64),
  });
  return {
    owner: PROGRAM,
    lamports: 2_296_160n,
    executable: false,
    data: Uint8Array.from(data),
  };
}

export function tokenAccount(amount: bigint): SolanaRawAccount {
  const data = new Uint8Array(165);
  new DataView(data.buffer).setBigUint64(64, amount, true);
  data[108] = 1;
  return {
    owner: TOKEN_PROGRAM,
    lamports: 2_039_280n,
    executable: false,
    data,
  };
}

export function systemAccount(lamports: bigint): SolanaRawAccount {
  return {
    owner: SYSTEM_PROGRAM,
    lamports,
    executable: false,
    data: new Uint8Array(0),
  };
}

function clockAccount(unixTimestamp: bigint): SolanaRawAccount {
  const data = new Uint8Array(40);
  new DataView(data.buffer).setBigInt64(32, unixTimestamp, true);
  return {
    owner: 'Sysvar1111111111111111111111111111111111111',
    lamports: 1n,
    executable: false,
    data,
  };
}

export async function receiptAccount(
  row: SolanaClaimRow,
  overrides: { amount?: bigint; recipient?: string } = {},
): Promise<SolanaRawAccount> {
  const pda = await findReceiptPda({
    programAddress: address(row.solana_program_id!),
    vault: address(row.solana_vault!),
    payoutId: payoutIdFromHex(row.solana_payout_id!),
  });
  const data = new Uint8Array(89);
  data.set([39, 154, 73, 106, 80, 102, 145, 153], 0);
  data[8] = pda.bump;
  data.set(payoutIdFromHex(row.solana_payout_id!), 9);
  const recipient = overrides.recipient ?? row.solana_recipient!;
  data.set(createPublicKeyBytes(recipient), 41);
  const view = new DataView(data.buffer);
  view.setBigUint64(
    73,
    overrides.amount ?? BigInt(row.solana_amount_atomic!),
    true,
  );
  view.setBigInt64(81, 1_790_910_270n, true);
  return {
    owner: row.solana_program_id!,
    lamports: 1_102_360n,
    executable: false,
    data,
  };
}

function createPublicKeyBytes(base58Address: string): Uint8Array {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let value = 0n;
  for (const char of base58Address)
    value = value * 58n + BigInt(alphabet.indexOf(char));
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i -= 1) {
    out[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  return out;
}

/** The fee payer's signature: the first signature of a base64 wire. */
export function firstSignatureOf(wireBase64: string): string {
  const bytes = Buffer.from(wireBase64, 'base64');
  return base58.decode(bytes.subarray(1, 65));
}

// ---------------------------------------------------------------------------
// The chain
// ---------------------------------------------------------------------------

type Method = keyof SolanaSendRpc;

/** A scripted Solana RPC. Every call is logged into the shared `events`. */
export class FakeSolanaChain implements SolanaSendRpc {
  genesis = DEVNET_GENESIS;
  /** The `confirmed` view. */
  readonly confirmed = new Map<string, SolanaRawAccount>();
  /** The `finalized` view (receipts read by the reconciler). */
  readonly finalized = new Map<string, SolanaRawAccount>();
  confirmedSlot = 1_000n;
  finalizedHeight = 500n;
  finalizedSlot = 990n;
  /** Context slot the finalized account read answers from. */
  finalizedReadSlot: bigint | null = null;
  /** Context slot of the status read; defaults to the confirmed slot. */
  statusContextSlot: bigint | null = null;
  latest = {
    blockhash: BLOCKHASH,
    lastValidBlockHeight: 650n,
    contextSlot: 1_000n,
  };
  clockUnix = 1_790_910_000n;
  fees: { prioritizationFee: bigint }[] = [{ prioritizationFee: 7n }];
  simulation: SolanaSimulation = {
    err: null,
    unitsConsumed: 40_000n,
    logs: [],
  };
  readonly statuses = new Map<string, SolanaSignatureStatus>();
  readonly failing = new Set<Method>();
  readonly sent: {
    wire: string;
    skipPreflight: boolean;
    minContextSlot?: bigint;
  }[] = [];
  sendError: Error | null = null;
  onSend: ((wire: string) => void) | null = null;

  constructor(readonly events: string[] = []) {}

  private enter(method: Method): void {
    this.events.push(`rpc:${method}`);
    if (this.failing.has(method)) {
      throw new SolanaRpcError('timeout', `Solana RPC ${method} timed out`);
    }
  }

  async getGenesisHash() {
    this.enter('getGenesisHash');
    return this.genesis;
  }
  async getParsedAccountInfo(): Promise<never> {
    throw new Error('not used by the loops');
  }
  async getProgramAccounts(): Promise<never> {
    throw new Error('not used by the loops');
  }
  async getLatestBlockhash() {
    this.enter('getLatestBlockhash');
    return { ...this.latest };
  }
  async getMultipleAccounts(
    addresses: readonly string[],
    options: { commitment: 'confirmed' | 'finalized'; minContextSlot?: bigint },
  ) {
    this.enter('getMultipleAccounts');
    const view =
      options.commitment === 'finalized' ? this.finalized : this.confirmed;
    const contextSlot =
      options.commitment === 'finalized'
        ? (this.finalizedReadSlot ??
          options.minContextSlot ??
          this.finalizedSlot)
        : (options.minContextSlot ?? this.confirmedSlot);
    return {
      contextSlot,
      accounts: addresses.map((key) =>
        key === SYSVAR_CLOCK && options.commitment === 'confirmed'
          ? clockAccount(this.clockUnix)
          : (view.get(key) ?? null),
      ),
    };
  }
  async getRecentPrioritizationFees() {
    this.enter('getRecentPrioritizationFees');
    return this.fees;
  }
  async simulateUnsignedTransaction(wireBase64: string) {
    this.enter('simulateUnsignedTransaction');
    // Review SEC-13: only an unsigned transaction is ever simulated.
    const bytes = Buffer.from(wireBase64, 'base64');
    const signatures = bytes[0];
    const signed = bytes
      .subarray(1, 1 + 64 * signatures)
      .some((byte) => byte !== 0);
    if (signed) throw new Error('a signed transaction was simulated');
    return this.simulation;
  }
  async sendTransaction(
    wireBase64: string,
    options: { skipPreflight: boolean; minContextSlot?: bigint },
  ) {
    this.enter('sendTransaction');
    this.sent.push({ wire: wireBase64, ...options });
    this.onSend?.(wireBase64);
    if (this.sendError) throw this.sendError;
    return firstSignatureOf(wireBase64);
  }
  async getEpochInfo() {
    this.enter('getEpochInfo');
    return {
      blockHeight: this.finalizedHeight,
      absoluteSlot: this.finalizedSlot,
    };
  }
  async getSignatureStatuses(signatures: readonly string[]) {
    this.enter('getSignatureStatuses');
    return {
      contextSlot: this.statusContextSlot ?? this.confirmedSlot,
      statuses: signatures.map(
        (signature) => this.statuses.get(signature) ?? null,
      ),
    };
  }
}

// ---------------------------------------------------------------------------
// The ledger
// ---------------------------------------------------------------------------

const TERMINAL: readonly string[] = ['dead', 'landed', 'failed'];

function clone(row: SolanaClaimRow): SolanaClaimRow {
  return {
    ...row,
    solana_attempts: row.solana_attempts?.map((a) => ({ ...a })),
  };
}

function leaseLive(row: SolanaClaimRow, now: Date): boolean {
  return row.solana_lease_until !== undefined && row.solana_lease_until > now;
}

/**
 * CAS semantics of `SolanaLedgerTransitions`, in memory. `runTransaction`
 * keeps the transaction's all-or-nothing rule: when `work` throws, every row
 * and audit is put back as it was.
 */
export class InMemorySolanaLedger implements SolanaClaimLedger {
  readonly rows = new Map<string, SolanaClaimRow>();
  readonly audits: { id: string; transition: string; actor: string }[] = [];
  /** Next `persistAttempt` outcomes, consumed in order. */
  readonly persistScript: ('lost' | 'throw')[] = [];
  /** The session each write that took one ran in, in order. */
  readonly writeSessions: unknown[] = [];
  private transactions = 0;

  constructor(readonly events: string[] = []) {}

  async runTransaction<T>(
    work: (session: ClientSession) => Promise<T>,
  ): Promise<T> {
    this.transactions += 1;
    const session = {
      fakeTransaction: this.transactions,
    } as unknown as ClientSession;
    const rows = new Map(
      [...this.rows.entries()].map(([id, row]) => [id, clone(row)]),
    );
    const audits = this.audits.map((audit) => ({ ...audit }));
    const writeSessions = [...this.writeSessions];
    try {
      return await work(session);
    } catch (error) {
      this.rows.clear();
      for (const [id, row] of rows) this.rows.set(id, row);
      this.audits.splice(0, this.audits.length, ...audits);
      this.writeSessions.splice(0, this.writeSessions.length, ...writeSessions);
      this.events.push('ledger:rollback');
      throw error;
    }
  }

  private noteSession(session: ClientSession | undefined): void {
    if (session) this.writeSessions.push(session);
  }

  put(row: SolanaClaimRow): void {
    this.rows.set(String(row._id), clone(row));
  }
  get(id: Types.ObjectId | string): SolanaClaimRow {
    const row = this.rows.get(String(id));
    if (!row) throw new Error('no such row');
    return clone(row);
  }

  private row(id: Types.ObjectId): SolanaClaimRow | undefined {
    return this.rows.get(String(id));
  }

  private clearLease(row: SolanaClaimRow): void {
    delete row.solana_lease_owner;
    delete row.solana_lease_until;
  }

  private applyOutcomes(
    row: SolanaClaimRow,
    outcomes: readonly SolanaAttemptOutcomeChange[],
  ): void {
    for (const change of outcomes) {
      const attempt = row.solana_attempts?.find((a) => a.n === change.n);
      if (!attempt || TERMINAL.includes(attempt.outcome)) continue;
      attempt.outcome = change.outcome;
      if (change.errorCode !== undefined) attempt.error_code = change.errorCode;
      if (change.errorName !== undefined) attempt.error_name = change.errorName;
    }
  }

  async findDueReserved(input: {
    cluster: string;
    vault: string;
    now: Date;
    limit: number;
  }) {
    return [...this.rows.values()]
      .filter(
        (row) =>
          row.status === 'pending' &&
          row.solana_claim_state === 'reserved' &&
          !(
            row.solana_next_attempt_at && row.solana_next_attempt_at > input.now
          ) &&
          row.solana_cluster === input.cluster &&
          row.solana_vault === input.vault,
      )
      .slice(0, input.limit)
      .map(clone);
  }

  async findReconcilable(input: { now: Date; limit: number }) {
    return [...this.rows.values()]
      .filter(
        (row) =>
          row.solana_claim_state === 'submitted' ||
          (row.solana_claim_state === 'sending' && !leaseLive(row, input.now)),
      )
      .slice(0, input.limit)
      .map(clone);
  }

  async findClaim(id: Types.ObjectId) {
    const row = this.row(id);
    return row && row.method === 'solana_usdc' ? clone(row) : null;
  }

  async lease(input: { id: Types.ObjectId; owner: string; now: Date }) {
    const row = this.row(input.id);
    if (
      !row ||
      row.status !== 'pending' ||
      row.solana_claim_state !== 'reserved' ||
      (row.solana_next_attempt_at && row.solana_next_attempt_at > input.now) ||
      leaseLive(row, input.now)
    ) {
      return null;
    }
    row.solana_claim_state = 'sending';
    row.solana_lease_owner = input.owner;
    row.solana_lease_until = new Date(input.now.getTime() + SOLANA_LEASE_MS);
    this.events.push('ledger:lease');
    return clone(row);
  }

  private owned(id: Types.ObjectId, owner: string): SolanaClaimRow | undefined {
    const row = this.row(id);
    return row?.solana_claim_state === 'sending' &&
      row.solana_lease_owner === owner
      ? row
      : undefined;
  }

  async hold(input: {
    id: Types.ObjectId;
    owner: string;
    holdReason: SolanaClaimRow['solana_hold_reason'] | null;
    nextAttemptAt: Date;
    incrementSimRetries?: boolean;
  }) {
    const row = this.owned(input.id, input.owner);
    if (!row) return false;
    row.solana_claim_state = 'reserved';
    row.solana_next_attempt_at = input.nextAttemptAt;
    if (input.holdReason === null) delete row.solana_hold_reason;
    else row.solana_hold_reason = input.holdReason;
    if (input.incrementSimRetries)
      row.solana_sim_retries = (row.solana_sim_retries ?? 0) + 1;
    this.clearLease(row);
    this.events.push(`ledger:hold:${input.holdReason ?? 'none'}`);
    return true;
  }

  async persistAttempt(input: {
    id: Types.ObjectId;
    owner: string;
    now: Date;
    attempt: SolanaWithdrawAttempt;
  }) {
    const scripted = this.persistScript.shift();
    if (scripted === 'throw') {
      this.events.push('ledger:persist:throw');
      throw new Error('simulated crash before the write was acknowledged');
    }
    const row = this.owned(input.id, input.owner);
    if (
      scripted === 'lost' ||
      !row ||
      row.status !== 'pending' ||
      !leaseLive(row, input.now) ||
      row.solana_attempts?.some((a) => a.n === input.attempt.n)
    ) {
      this.events.push('ledger:persist:lost');
      return false;
    }
    row.solana_attempts = [
      ...(row.solana_attempts ?? []),
      { ...input.attempt },
    ];
    row.solana_claim_state = 'submitted';
    row.solana_sim_retries = 0;
    this.clearLease(row);
    this.events.push('ledger:persist');
    return true;
  }

  async receiptSeen(input: { id: Types.ObjectId; owner: string; now: Date }) {
    const row = this.owned(input.id, input.owner);
    if (!row) return false;
    row.solana_claim_state = 'submitted';
    row.solana_receipt_seen_at = input.now;
    this.clearLease(row);
    this.events.push('ledger:receipt_seen');
    return true;
  }

  async sendReview(input: {
    id: Types.ObjectId;
    owner: string;
    reviewReason: string;
  }) {
    const row = this.owned(input.id, input.owner);
    if (!row) return false;
    row.solana_claim_state = 'needs_review';
    row.solana_review_reason = input.reviewReason;
    this.clearLease(row);
    this.events.push(`ledger:review:${input.reviewReason}`);
    return true;
  }

  async recordSendOutcome(input: {
    id: Types.ObjectId;
    n: number;
    outcome: 'broadcast' | 'send_unknown' | 'preflight_rejected';
    at: Date;
    errorCode?: number | null;
    errorName?: string | null;
  }) {
    const attempt = this.row(input.id)?.solana_attempts?.find(
      (a) => a.n === input.n && a.outcome === 'persisted',
    );
    if (!attempt) return false;
    attempt.outcome = input.outcome;
    attempt.broadcast_at = input.outcome === 'broadcast' ? input.at : null;
    if (input.errorCode !== undefined) attempt.error_code = input.errorCode;
    if (input.errorName !== undefined) attempt.error_name = input.errorName;
    this.events.push(`ledger:outcome:${input.outcome}`);
    return true;
  }

  async leaseExpired(input: {
    id: Types.ObjectId;
    now: Date;
    attemptCount: number;
    to: 'submitted' | 'reserved';
    session?: ClientSession;
  }) {
    this.noteSession(input.session);
    const row = this.row(input.id);
    if (
      !row ||
      row.solana_claim_state !== 'sending' ||
      leaseLive(row, input.now) ||
      (row.solana_attempts?.length ?? 0) !== input.attemptCount
    ) {
      return false;
    }
    row.solana_claim_state = input.to;
    this.clearLease(row);
    if (input.to === 'reserved') delete row.solana_hold_reason;
    this.events.push(`ledger:lease_expired:${input.to}`);
    return true;
  }

  async attemptsDead(input: {
    id: Types.ObjectId;
    attemptCount: number;
    outcomes: readonly SolanaAttemptOutcomeChange[];
    to: 'reserved' | 'needs_review';
    holdReason: SolanaClaimRow['solana_hold_reason'] | null;
    reviewReason: string | null;
    nextAttemptAt: Date;
    session?: ClientSession;
  }) {
    this.noteSession(input.session);
    const row = this.row(input.id);
    if (
      !row ||
      row.solana_claim_state !== 'submitted' ||
      row.solana_receipt_seen_at ||
      (row.solana_attempts?.length ?? 0) !== input.attemptCount
    ) {
      return false;
    }
    this.applyOutcomes(row, input.outcomes);
    row.solana_claim_state = input.to;
    if (input.to === 'reserved') {
      row.solana_next_attempt_at = input.nextAttemptAt;
      if (input.holdReason === null) delete row.solana_hold_reason;
      else row.solana_hold_reason = input.holdReason;
    } else {
      row.solana_review_reason = input.reviewReason ?? undefined;
    }
    this.events.push(`ledger:attempts_dead:${input.to}`);
    return true;
  }

  async reconcileReview(input: {
    id: Types.ObjectId;
    attemptCount: number;
    outcomes: readonly SolanaAttemptOutcomeChange[];
    reviewReason: string;
    session?: ClientSession;
  }) {
    this.noteSession(input.session);
    const row = this.row(input.id);
    if (
      !row ||
      row.solana_claim_state !== 'submitted' ||
      (row.solana_attempts?.length ?? 0) !== input.attemptCount
    ) {
      return false;
    }
    this.applyOutcomes(row, input.outcomes);
    row.solana_claim_state = 'needs_review';
    row.solana_review_reason = input.reviewReason;
    this.events.push(`ledger:review:${input.reviewReason}`);
    return true;
  }

  async updateAttemptOutcomes(input: {
    id: Types.ObjectId;
    outcomes: readonly SolanaAttemptOutcomeChange[];
  }) {
    const row = this.row(input.id);
    if (row) this.applyOutcomes(row, input.outcomes);
  }

  async finalize(input: SolanaFinalizeInput): Promise<SolanaFinalizeResult> {
    const row = this.finalizeRow(input);
    return row ? { applied: true, row } : { applied: false };
  }

  async finalizeInSession(
    input: SolanaFinalizeInput,
    session: ClientSession,
  ): Promise<SolanaFinalizedRow | null> {
    this.noteSession(session);
    return this.finalizeRow(input);
  }

  async retry(input: SolanaRetryInput): Promise<boolean> {
    this.noteSession(input.session);
    const row = this.row(input.id);
    const attempts = row?.solana_attempts ?? [];
    if (
      !row ||
      row.method !== 'solana_usdc' ||
      row.status !== 'pending' ||
      row.solana_claim_state !== 'needs_review' ||
      row.solana_review_reason !== input.reviewReason ||
      row.solana_payout_id !== input.payoutId ||
      leaseLive(row, input.now) ||
      attempts.length > input.attemptCount ||
      attempts.some((a) => a.outcome !== 'dead' && a.outcome !== 'failed')
    ) {
      return false;
    }
    row.solana_claim_state = 'reserved';
    row.solana_next_attempt_at = input.now;
    row.solana_sim_retries = 0;
    row.solana_attempt_limit = (row.solana_attempt_limit ?? 0) + 5;
    delete row.solana_review_reason;
    delete row.solana_hold_reason;
    this.clearLease(row);
    this.events.push('ledger:retry');
    return true;
  }

  async railTotals(): Promise<SolanaRailTotals> {
    const open = [...this.rows.values()].filter((row) =>
      ['reserved', 'sending', 'submitted', 'needs_review'].includes(
        row.solana_claim_state ?? '',
      ),
    );
    return {
      outstandingAtomic: open.reduce(
        (sum, row) => sum + BigInt(row.solana_amount_atomic ?? '0'),
        0n,
      ),
      needsReviewCount: open.filter(
        (row) => row.solana_claim_state === 'needs_review',
      ).length,
    };
  }

  private finalizeRow(input: SolanaFinalizeInput): SolanaClaimRow | null {
    const row = this.row(input.id);
    if (
      !row ||
      row.status !== 'pending' ||
      row.solana_claim_state !== input.from
    ) {
      return null;
    }
    this.applyOutcomes(row, input.outcomes);
    row.solana_claim_state = 'finalized';
    row.status = 'paid';
    Object.assign(row, {
      paid_at: input.finalizedAt,
      paid_by: 'system:solana_reconciler',
      solana_finalized_at: input.finalizedAt,
      solana_landed_slot: input.landedSlot.toString(),
      ...(input.signature ? { solana_signature: input.signature } : {}),
      ...(input.foreign ? { solana_landed_by_foreign_tx: true } : {}),
    });
    this.clearLease(row);
    delete row.solana_hold_reason;
    if (input.from === 'needs_review') delete row.solana_review_reason;
    this.audits.push({
      id: String(row._id),
      transition: input.from === 'submitted' ? 'T9' : 'T12',
      actor: input.actor,
    });
    this.events.push('ledger:finalize');
    return clone(row);
  }
}
