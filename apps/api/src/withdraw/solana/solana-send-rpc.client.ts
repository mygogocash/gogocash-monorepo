import { isStrictBase58 } from './solana-base58';
import {
  createSolanaJsonRpcCall,
  SOLANA_RPC_TIMEOUT_MS,
  slotParam,
  solanaReadRpcFromCall,
  SolanaRpcError,
  type SolanaAccountsRpc,
  type SolanaRpc,
  type SolanaRpcClientOptions,
} from './solana-rpc.client';

/**
 * The RPC surface of the Solana sender and reconciler (contract v0 §9.1,
 * §9.2), over the same transport as the read-only config client: one attempt
 * per call, 5 s timeout, no retry, no redirect, and no error that carries the
 * URL (a secret) or the provider's message text.
 *
 * u64 values (slots, block heights, lamports, fees) arrive as JSON numbers;
 * each must be a safe non-negative integer and is returned as bigint. Anything
 * off-shape is a `malformed` error, never a best-effort parse: every caller
 * treats an error as "nothing changes".
 *
 * Specs inject fakes of `SolanaSendRpc`; nothing here is reached while the
 * rail is off, because the loops build the client only after their gates.
 */

export const SOLANA_SEND_RPC_TIMEOUT_MS = SOLANA_RPC_TIMEOUT_MS;

/** JSON-RPC `SendTransactionPreflightFailure`. */
const PREFLIGHT_FAILURE_CODE = -32002;

export interface SolanaSignatureStatus {
  readonly slot: bigint;
  readonly confirmationStatus: 'processed' | 'confirmed' | 'finalized' | null;
  /** `null` on success; otherwise the JSON-RPC `TransactionError`. */
  readonly err: unknown;
}

export interface SolanaSimulation {
  readonly err: unknown;
  readonly unitsConsumed: bigint | null;
  readonly logs: readonly string[];
}

/**
 * The read surface (`SolanaRpc`, and `getMultipleAccounts` from
 * `SolanaAccountsRpc`, shared with the challenge and the watcher) plus the
 * send path.
 */
export interface SolanaSendRpc extends SolanaRpc, SolanaAccountsRpc {
  /** `getLatestBlockhash({commitment: 'confirmed'})` with its context slot. */
  getLatestBlockhash(): Promise<{
    readonly blockhash: string;
    readonly lastValidBlockHeight: bigint;
    readonly contextSlot: bigint;
  }>;
  getRecentPrioritizationFees(
    addresses: readonly string[],
  ): Promise<readonly { readonly prioritizationFee: bigint }[]>;
  /**
   * Simulates an UNSIGNED wire (all-zero signatures) with `sigVerify: false`
   * and `replaceRecentBlockhash: true` (§9.1 step 5; review SEC-13: a signed
   * transaction is never simulated).
   */
  simulateUnsignedTransaction(wireBase64: string): Promise<SolanaSimulation>;
  /**
   * `sendTransaction(wire, {encoding: 'base64', preflightCommitment:
   * 'confirmed', maxRetries: 0, ...})`. A new attempt passes
   * `skipPreflight: false` and `minContextSlot` (§9.1 step 7); a rebroadcast
   * passes `skipPreflight: true` (§9.2).
   */
  sendTransaction(
    wireBase64: string,
    options: {
      readonly skipPreflight: boolean;
      readonly minContextSlot?: bigint;
    },
  ): Promise<string>;
  /** `getEpochInfo({commitment: 'finalized'})`: height H and slot S (§9.2). */
  getEpochInfo(): Promise<{
    readonly blockHeight: bigint;
    readonly absoluteSlot: bigint;
  }>;
  /**
   * `getSignatureStatuses(signatures, {searchTransactionHistory: true})`,
   * with the context slot the node answered from (its processed bank), so
   * the reconciler can refuse statuses older than its receipt read.
   */
  getSignatureStatuses(signatures: readonly string[]): Promise<{
    readonly contextSlot: bigint;
    readonly statuses: readonly (SolanaSignatureStatus | null)[];
  }>;
}

export type SolanaSendRpcFactory = (url: string) => SolanaSendRpc;

/** A definitive preflight rejection of a send (§9.1 step 7). */
export function isPreflightFailure(error: unknown): error is SolanaRpcError {
  return (
    error instanceof SolanaRpcError &&
    error.kind === 'rpc' &&
    error.detail.code === PREFLIGHT_FAILURE_CODE &&
    error.detail.transactionError !== undefined
  );
}

/** The rebroadcast's ignorable answer (§9.2). */
export function isAlreadyProcessedError(error: unknown): boolean {
  return (
    isPreflightFailure(error) &&
    error.detail.transactionError === 'AlreadyProcessed'
  );
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const malformed = (what: string) =>
  new SolanaRpcError('malformed', `Solana RPC returned a malformed ${what}`);

function u64(value: unknown, what: string): bigint {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw malformed(what);
  }
  return BigInt(value);
}

function contextSlot(result: Record<string, unknown>, what: string): bigint {
  if (!isRecord(result.context)) throw malformed(what);
  return u64(result.context.slot, what);
}

const CONFIRMATION_STATUSES = new Set(['processed', 'confirmed', 'finalized']);

function parseStatus(value: unknown): SolanaSignatureStatus | null {
  if (value === null) return null;
  if (!isRecord(value) || !('err' in value))
    throw malformed('signature status');
  const status = value.confirmationStatus ?? null;
  if (status !== null && !CONFIRMATION_STATUSES.has(status as string)) {
    throw malformed('signature status');
  }
  return {
    slot: u64(value.slot, 'signature status'),
    confirmationStatus: status as SolanaSignatureStatus['confirmationStatus'],
    err: value.err ?? null,
  };
}

export function createSolanaSendRpcClient(
  url: string,
  options: SolanaRpcClientOptions = {},
): SolanaSendRpc {
  const call = createSolanaJsonRpcCall(url, options);
  return {
    ...solanaReadRpcFromCall(call),

    async getLatestBlockhash() {
      const result = await call('getLatestBlockhash', [
        { commitment: 'confirmed' },
      ]);
      if (!isRecord(result) || !isRecord(result.value)) {
        throw malformed('blockhash');
      }
      const { blockhash, lastValidBlockHeight } = result.value;
      if (!isStrictBase58(blockhash, 32)) throw malformed('blockhash');
      return {
        blockhash,
        lastValidBlockHeight: u64(lastValidBlockHeight, 'blockhash'),
        contextSlot: contextSlot(result, 'blockhash'),
      };
    },

    async getRecentPrioritizationFees(addresses) {
      const result = await call('getRecentPrioritizationFees', [
        [...addresses],
      ]);
      if (!Array.isArray(result)) throw malformed('prioritization fees');
      return result.map((entry: unknown) => {
        if (!isRecord(entry)) throw malformed('prioritization fees');
        return {
          prioritizationFee: u64(
            entry.prioritizationFee,
            'prioritization fees',
          ),
        };
      });
    },

    async simulateUnsignedTransaction(wireBase64) {
      const result = await call('simulateTransaction', [
        wireBase64,
        {
          encoding: 'base64',
          sigVerify: false,
          replaceRecentBlockhash: true,
          commitment: 'confirmed',
        },
      ]);
      if (!isRecord(result) || !isRecord(result.value)) {
        throw malformed('simulation');
      }
      const { err, logs, unitsConsumed } = result.value;
      return {
        err: err ?? null,
        logs:
          Array.isArray(logs) && logs.every((line) => typeof line === 'string')
            ? (logs as string[])
            : [],
        unitsConsumed:
          unitsConsumed === undefined || unitsConsumed === null
            ? null
            : u64(unitsConsumed, 'simulation'),
      };
    },

    async sendTransaction(wireBase64, { skipPreflight, minContextSlot }) {
      const result = await call('sendTransaction', [
        wireBase64,
        {
          encoding: 'base64',
          skipPreflight,
          preflightCommitment: 'confirmed',
          maxRetries: 0,
          ...(minContextSlot === undefined
            ? {}
            : { minContextSlot: slotParam(minContextSlot) }),
        },
      ]);
      if (!isStrictBase58(result, 64)) throw malformed('signature');
      return result;
    },

    async getEpochInfo() {
      const result = await call('getEpochInfo', [{ commitment: 'finalized' }]);
      if (!isRecord(result)) throw malformed('epoch info');
      return {
        blockHeight: u64(result.blockHeight, 'epoch info'),
        absoluteSlot: u64(result.absoluteSlot, 'epoch info'),
      };
    },

    async getSignatureStatuses(signatures) {
      const result = await call('getSignatureStatuses', [
        [...signatures],
        { searchTransactionHistory: true },
      ]);
      if (
        !isRecord(result) ||
        !Array.isArray(result.value) ||
        result.value.length !== signatures.length
      ) {
        throw malformed('signature statuses');
      }
      return {
        contextSlot: contextSlot(result, 'signature statuses'),
        statuses: result.value.map(parseStatus),
      };
    },
  };
}
