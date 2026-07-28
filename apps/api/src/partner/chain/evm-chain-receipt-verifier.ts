import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import {
  Interface,
  JsonRpcProvider,
  isAddress,
  type TransactionReceipt,
} from 'ethers';
import { Model } from 'mongoose';

import type {
  CeloActionVerifier,
  CeloActionVerifierInput,
  CeloActionVerifierRejectedResult,
  CeloActionVerifierResult,
} from './celo-action-verifier';
import {
  PartnerChainClaim,
  PartnerChainClaimDocument,
} from '../schemas/partner-chain-claim.schema';

/**
 * DI token for the RPC provider factory. Kept as an injection seam so
 * tests can hand in a fake provider without spinning up an actual RPC
 * connection. The default factory reads `RPC_URL_CELO` at construction
 * time; a fake in tests just returns a stub JsonRpcProvider-shape.
 */
export const CELO_RPC_PROVIDER_FACTORY = Symbol.for(
  'CELO_RPC_PROVIDER_FACTORY',
);

export interface CeloRpcProvider {
  getBlockNumber(): Promise<number>;
  getTransactionReceipt(hash: string): Promise<TransactionReceipt | null>;
}

export interface CeloRpcProviderFactory {
  create(): CeloRpcProvider;
}

/**
 * Default factory: build a real `ethers.JsonRpcProvider` against
 * `RPC_URL_CELO`. The provider is constructed on every `create()` call
 * rather than kept as a singleton so a transient RPC hiccup is not
 * cached between verifications.
 */
export class DefaultCeloRpcProviderFactory implements CeloRpcProviderFactory {
  create(): CeloRpcProvider {
    const url = String(process.env.RPC_URL_CELO ?? '').trim();
    if (!url) {
      throw new Error(
        'RPC_URL_CELO is not configured; refusing to verify chain receipts against an unknown RPC.',
      );
    }
    return new JsonRpcProvider(url);
  }
}

/**
 * The canonical ERC-20 Transfer log interface, cached at module load so
 * every verification reuses one parsed ABI rather than re-constructing.
 * The topic-0 hash is derived once via `id('Transfer(address,address,uint256)')`
 * inside `Interface`; comparisons below use `getEventTopic` for stability.
 */
const ERC20_INTERFACE = new Interface([
  'event Transfer(address indexed from, address indexed to, uint256 value)',
]);
const TRANSFER_TOPIC = ERC20_INTERFACE.getEvent('Transfer')!.topicHash;

/**
 * Concrete implementation of `CeloActionVerifier` (#1060 Phase 7).
 *
 * Verification is a fail-closed pipeline of six independent checks; ANY
 * failure returns `{ ok: false, reason }` — the verifier never throws
 * for expected failure modes (unknown token, wash trade, low confirms,
 * RPC unreachable). Ingest wraps this in a per-event rejection.
 *
 * The checks (in order):
 *
 * 1. `chain_id` on the input MUST match the partner's `chain_config.chain_id`.
 *    A mismatched chain is a partner-config error, not something the RPC
 *    should be asked to arbitrate.
 * 2. Receipt exists at `tx_hash` (else RECEIPT_NOT_FOUND).
 * 3. Receipt `status === 1` (else RECEIPT_FAILED — reverted txs never
 *    settle).
 * 4. Confirmations >= partner's configured minimum (else
 *    CONFIRMATIONS_INSUFFICIENT).
 * 5. Log at `log_index` is an ERC-20 Transfer (topic-0 match); we IGNORE
 *    `tx.from` entirely — a tx sent from a partner's hot wallet is
 *    irrelevant, only the token-level ownership transfer is.
 * 6. Log's `token address` is in the partner's `token_allowlist`. An
 *    empty allowlist means "accept none" — fail closed so a
 *    misconfigured partner never mints from a stranger's ERC-20.
 * 7. Log's `to !== from` (wash / self-transfer rejected). A user
 *    self-transferring their own USDC is not a partner-attested action
 *    worth rewarding.
 * 8. Transferred amount >= any per-action minimum (currently 1 wei —
 *    Phase 8 will introduce the real per-action floor).
 *
 * Duplicate-log dedupe is NOT this verifier's responsibility — it lands
 * `partner_chain_claims` rows AFTER verification succeeds, and the
 * ingest service's caller-side receipt uniqueness sits above it. The
 * unique index on `(chain_id, tx_hash, log_index)` is the second line
 * of defense.
 */
@Injectable()
export class EvmChainReceiptVerifier implements CeloActionVerifier {
  private readonly logger = new Logger(EvmChainReceiptVerifier.name);
  private readonly factory: CeloRpcProviderFactory;

  constructor(
    @InjectModel(PartnerChainClaim.name)
    private readonly claimModel: Model<PartnerChainClaimDocument>,
    @Optional()
    @Inject(CELO_RPC_PROVIDER_FACTORY)
    factory?: CeloRpcProviderFactory | null,
  ) {
    this.factory = factory ?? new DefaultCeloRpcProviderFactory();
  }

  async verify(
    input: CeloActionVerifierInput,
  ): Promise<CeloActionVerifierResult> {
    // Guard-clause the trivially-invalid inputs BEFORE spending an RPC
    // round-trip.
    if (input.chain_id !== input.chain_config.chain_id) {
      return reject('CHAIN_ID_MISMATCH', {
        detail: `event chain_id=${input.chain_id} != partner chain_id=${input.chain_config.chain_id}`,
      });
    }

    const allowlist = normalizeAllowlist(input.chain_config.token_allowlist);
    if (allowlist.size === 0) {
      // Fail-closed: a partner with no token allowlist cannot mint from
      // any ERC-20. This is deliberate — the "empty allowlist means
      // allow-all" foot-gun is precisely how a mis-provisioned partner
      // would end up crediting arbitrary spam tokens.
      return reject('TOKEN_NOT_ALLOWLISTED', {
        detail: 'Partner token allowlist is empty; refusing all tokens.',
      });
    }

    let receipt: TransactionReceipt | null;
    let currentBlock: number;
    try {
      const provider = this.factory.create();
      [receipt, currentBlock] = await Promise.all([
        provider.getTransactionReceipt(input.tx_hash),
        provider.getBlockNumber(),
      ]);
    } catch (error) {
      // Fail-closed on any RPC failure. A timed-out RPC MUST NOT be
      // silently reinterpreted as "receipt not found" — that would
      // credit a partner for a tx the chain never confirmed.
      this.logger.warn(
        `Celo RPC unavailable during verification for partner=${input.partner_key} tx=${input.tx_hash}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return reject('RPC_UNAVAILABLE', {
        detail: error instanceof Error ? error.message : 'RPC error',
      });
    }

    if (!receipt) {
      return reject('RECEIPT_NOT_FOUND');
    }
    if (Number(receipt.status ?? 0) !== 1) {
      return reject('RECEIPT_FAILED');
    }

    // Confirmations: ethers v6's TransactionReceipt does not expose a
    // sync `confirmations` accessor as reliably as v5 did in TypeScript;
    // derive from the current head vs. the receipt's blockNumber. A
    // negative delta means the RPC is lying about the block number, so
    // fail-closed.
    const receiptBlock = Number(receipt.blockNumber ?? Number.NaN);
    if (!Number.isSafeInteger(receiptBlock) || receiptBlock < 0) {
      return reject('RPC_UNAVAILABLE', {
        detail: 'Receipt block number missing or invalid.',
      });
    }
    const confirmations = Math.max(0, currentBlock - receiptBlock + 1);
    if (confirmations < input.chain_config.confirmations) {
      return reject('CONFIRMATIONS_INSUFFICIENT', {
        detail: `have=${confirmations} need=${input.chain_config.confirmations}`,
      });
    }

    const logs = Array.isArray(receipt.logs) ? receipt.logs : [];
    const targetLog = logs.find((l) => Number(l.index) === input.log_index);
    if (!targetLog) {
      return reject('TRANSFER_LOG_MISSING', {
        detail: `log_index=${input.log_index} not found in receipt`,
      });
    }
    // Verify this log is a Transfer event, not (say) an Approval or a
    // custom protocol log we happen to be pointing at. Comparing topic-0
    // against the canonical Transfer topic is O(1) and unambiguous.
    if (targetLog.topics?.[0] !== TRANSFER_TOPIC) {
      return reject('TRANSFER_LOG_MISSING', {
        detail: 'Log at index is not an ERC-20 Transfer.',
      });
    }

    // Decode the Transfer args. Any decode failure means the log doesn't
    // match our ABI, which is treated the same as "not a Transfer log".
    let decoded: { from: string; to: string; value: bigint };
    try {
      const parsed = ERC20_INTERFACE.decodeEventLog(
        'Transfer',
        targetLog.data,
        targetLog.topics,
      );
      decoded = {
        from: String(parsed[0]).toLowerCase(),
        to: String(parsed[1]).toLowerCase(),
        value: BigInt(parsed[2]),
      };
    } catch (error) {
      this.logger.warn(
        `Transfer log decode failed for partner=${input.partner_key} tx=${input.tx_hash}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return reject('TRANSFER_LOG_MISSING', { detail: 'Decode failed.' });
    }

    const tokenAddress = normalizeAddress(targetLog.address);
    if (!tokenAddress || !allowlist.has(tokenAddress)) {
      return reject('TOKEN_NOT_ALLOWLISTED', {
        detail: `token=${tokenAddress ?? '(none)'} not in allowlist`,
      });
    }

    // Wash / self-transfer: from === to. A user shuttling their own
    // tokens between their own addresses is not a partner-attested
    // ecosystem action; rejecting here prevents mint-farming via a
    // partner's chain integration.
    if (decoded.from === decoded.to) {
      return reject('WASH_TRANSFER', {
        detail: 'Transfer from === to; self-transfer is not a valid claim.',
      });
    }

    if (decoded.value <= 0n) {
      return reject('AMOUNT_BELOW_MINIMUM', {
        detail: `value=${decoded.value.toString()}`,
      });
    }

    // The claimed recipient MUST match the Transfer `to`. Otherwise a
    // partner could claim someone else's transfer as belonging to their
    // user — cross-user credit is a money-path bug.
    if (decoded.to !== input.claimed_recipient.toLowerCase()) {
      return reject('WASH_TRANSFER', {
        detail: `claimed_recipient=${input.claimed_recipient.toLowerCase()} != log.to=${decoded.to}`,
      });
    }

    // ---------- Claim pin ----------
    // Land the (chain_id, tx_hash, log_index) row in `partner_chain_claims`.
    // A duplicate insert here means SOMEONE ELSE (another partner, or
    // this partner via a different event_id) has already claimed this
    // log — the second caller loses to the DB, which is exactly right.
    try {
      await this.claimModel.create({
        partner_key: input.partner_key,
        chain_id: input.chain_id,
        tx_hash: input.tx_hash.toLowerCase(),
        log_index: input.log_index,
        event_id: '', // populated by the ingest service caller if it wants — verifier only needs the pin.
        token_address: tokenAddress,
        recipient: decoded.to,
        amount_minor: decoded.value.toString(),
        confirmations,
      });
    } catch (error) {
      if ((error as { code?: number })?.code === 11000) {
        // Someone got here first. Treat the duplicate as a failed
        // verification — the first claim wins.
        return reject('WASH_TRANSFER', {
          detail:
            'Chain log already claimed by an earlier partner receipt (duplicate claim).',
        });
      }
      // Other Mongo failures shouldn't happen here, but fail-closed
      // rather than accept a claim we can't durably record.
      this.logger.error(
        `partner_chain_claims write failed for partner=${input.partner_key} tx=${input.tx_hash} log_index=${input.log_index}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return reject('RPC_UNAVAILABLE', {
        detail: 'Chain claim persistence failed.',
      });
    }

    return {
      ok: true,
      amount_minor:
        decoded.value <= Number.MAX_SAFE_INTEGER
          ? Number(decoded.value)
          : Number.MAX_SAFE_INTEGER,
      token_address: tokenAddress,
      recipient: decoded.to,
      confirmations,
    };
  }
}

function reject(
  reason: CeloActionVerifierRejectedResult['reason'],
  extras: { detail?: string } = {},
): CeloActionVerifierRejectedResult {
  return {
    ok: false,
    reason,
    ...(extras.detail ? { detail: extras.detail } : {}),
  };
}

/**
 * Lowercase + validate each allowlisted address, dropping anything that
 * isn't an EVM address. The verifier's `has()` lookup is what actually
 * gates minting, so silently discarding a garbage entry is safer than
 * allowlisting it as-is.
 */
function normalizeAllowlist(raw: readonly string[]): Set<string> {
  const set = new Set<string>();
  for (const entry of raw ?? []) {
    const normalized = normalizeAddress(entry);
    if (normalized) set.add(normalized);
  }
  return set;
}

function normalizeAddress(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || !isAddress(trimmed)) return null;
  return trimmed.toLowerCase();
}
