import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { decodeVault } from '@gogocash/solana-cashback';

import { encodeBase58 } from './solana-base58';
import { SolanaChainProbe } from './solana-chain-probe';
import type { SolanaCluster } from './solana-cluster-pins';
import { SOLANA_RAIL_ENV } from './solana-rail-status.service';
import type {
  SolanaAccountsRpc,
  SolanaRawAccount,
  SolanaRpc,
} from './solana-rpc.client';
import { SolanaRailState } from './schemas/solana-rail-state.schema';

/**
 * #2988 — the chain reads of the Solana challenge (contract v0 §7.1 steps 5
 * and 6), and the watcher observation `GET config` reads instead of the
 * chain (§7.1, D-R23).
 *
 * One `getMultipleAccounts` at `confirmed`, after the cached genesis check:
 * the vault, its token account, the recipient and the recipient's canonical
 * USDC ATA. Every failure fails closed: an RPC error, a genesis mismatch or a
 * vault that does not decode is `maintenance`, never a guess. Nothing here
 * logs an address or the RPC URL.
 */

/** Builds the RPC client from `SOLANA_RPC_URL` for the challenge reads. */
export const SOLANA_ACCOUNTS_RPC_FACTORY = 'SOLANA_ACCOUNTS_RPC_FACTORY';
export type SolanaAccountsRpcFactory = (
  url: string,
) => SolanaRpc & SolanaAccountsRpc;

const SYSTEM_PROGRAM = '11111111111111111111111111111111';
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
/** Classic SPL Token account (§2.2): 165 bytes. */
const TOKEN_ACCOUNT_SIZE = 165;
/** `AccountState::Initialized`; `Frozen` is 2 and is refused. */
const TOKEN_STATE_INITIALIZED = 1;
const USDC_DECIMALS = 6;

export interface SolanaTokenAccountView {
  readonly mint: string;
  readonly owner: string;
  readonly amount: bigint;
  readonly state: number;
}

/**
 * A classic SPL Token account at its fixed offsets (mint 0, owner 32, amount
 * 64, state 108), or null when the account is not one (wrong program, size).
 */
export function decodeSplTokenAccount(
  account: SolanaRawAccount | null,
): SolanaTokenAccountView | null {
  if (
    !account ||
    account.owner !== TOKEN_PROGRAM ||
    account.data.length !== TOKEN_ACCOUNT_SIZE
  ) {
    return null;
  }
  const { data } = account;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return {
    mint: encodeBase58(data.subarray(0, 32)),
    owner: encodeBase58(data.subarray(32, 64)),
    amount: view.getBigUint64(64, true),
    state: data[108],
  };
}

/** The validated values the challenge compares the chain with. */
export interface SolanaChallengeChainTarget {
  readonly cluster: SolanaCluster;
  readonly programId: string;
  readonly usdcMint: string;
  readonly vault: string;
  readonly vaultTokenAccount: string;
  readonly claimAuthority: string;
  readonly recipient: string;
  readonly recipientTokenAccount: string;
}

export type SolanaChallengeChainState =
  | {
      readonly ok: true;
      readonly maxPerClaimAtomic: bigint;
      readonly vaultBalanceAtomic: bigint;
      readonly recipientAtaExists: boolean;
    }
  | {
      readonly ok: false;
      readonly refusal: 'paused' | 'maintenance' | 'recipient_invalid';
      /** Logged only; a closed vocabulary with no address in it. */
      readonly cause: string;
    };

const refuse = (
  refusal: 'paused' | 'maintenance' | 'recipient_invalid',
  cause: string,
): SolanaChallengeChainState => ({ ok: false, refusal, cause });

/**
 * Steps 5 then 6 of §7.1 over the four accounts, in that order: program state
 * (the vault decodes, is not paused, and its claim authority, mint and token
 * account equal the config), then the recipient (absent or System-owned) and
 * its ATA (absent, or a live USDC account it owns). Exact base58 equality.
 */
export function evaluateSolanaChallengeAccounts(
  target: SolanaChallengeChainTarget,
  accounts: readonly (SolanaRawAccount | null)[],
): SolanaChallengeChainState {
  const [vaultAccount, vaultTokenAccount, recipient, recipientAta] = accounts;

  if (!vaultAccount || vaultAccount.owner !== target.programId) {
    return refuse('maintenance', 'vault_missing');
  }
  let vault: ReturnType<typeof decodeVault>;
  try {
    vault = decodeVault(vaultAccount.data);
  } catch {
    return refuse('maintenance', 'vault_layout_invalid');
  }
  if (vault.paused) return refuse('paused', 'program_paused');
  if (
    vault.claimAuthority !== target.claimAuthority ||
    vault.mint !== target.usdcMint ||
    vault.vaultTokenAccount !== target.vaultTokenAccount ||
    vault.decimals !== USDC_DECIMALS
  ) {
    return refuse('maintenance', 'vault_config_mismatch');
  }
  const vaultToken = decodeSplTokenAccount(vaultTokenAccount ?? null);
  if (
    !vaultToken ||
    vaultToken.mint !== target.usdcMint ||
    vaultToken.owner !== target.vault ||
    vaultToken.state !== TOKEN_STATE_INITIALIZED
  ) {
    return refuse('maintenance', 'vault_token_account_invalid');
  }

  if (
    recipient &&
    (recipient.owner !== SYSTEM_PROGRAM || recipient.executable)
  ) {
    return refuse('recipient_invalid', 'recipient_not_system_owned');
  }
  let recipientAtaExists = false;
  if (recipientAta) {
    const ata = decodeSplTokenAccount(recipientAta);
    if (
      !ata ||
      ata.mint !== target.usdcMint ||
      ata.owner !== target.recipient ||
      ata.state !== TOKEN_STATE_INITIALIZED
    ) {
      return refuse('recipient_invalid', 'recipient_ata_unusable');
    }
    recipientAtaExists = true;
  }

  return {
    ok: true,
    maxPerClaimAtomic: vault.maxPerClaim,
    vaultBalanceAtomic: vaultToken.amount,
    recipientAtaExists,
  };
}

/** The watcher's last observation (§6.8, §9.3), as `GET config` needs it. */
export interface SolanaWatcherObservation {
  readonly observedAt: Date | null;
  readonly paused: boolean | null;
  readonly maxPerClaimAtomic: bigint | null;
}

const U64_DECIMAL = /^(0|[1-9][0-9]{0,19})$/;
const U64_MAX = 2n ** 64n - 1n;

@Injectable()
export class SolanaChallengeChainReader {
  private readonly logger = new Logger(SolanaChallengeChainReader.name);
  private rpc: (SolanaRpc & SolanaAccountsRpc) | null = null;
  private probe: SolanaChainProbe | null = null;

  constructor(
    @Inject(SOLANA_ACCOUNTS_RPC_FACTORY)
    private readonly rpcFactory: SolanaAccountsRpcFactory,
    @Inject(SOLANA_RAIL_ENV)
    private readonly env: NodeJS.ProcessEnv,
    @InjectModel(SolanaRailState.name)
    private readonly railState: Model<SolanaRailState>,
  ) {}

  /** §7.1 steps 5 and 6. Never rejects. */
  async readChallengeState(
    target: SolanaChallengeChainTarget,
  ): Promise<SolanaChallengeChainState> {
    const url = this.env.SOLANA_RPC_URL;
    if (!url) return refuse('maintenance', 'rpc_url_missing');
    try {
      this.rpc ??= this.rpcFactory(url);
      this.probe ??= new SolanaChainProbe(this.rpc);
      const genesis = await this.probe.checkGenesis(target.cluster);
      if (genesis !== 'ok') return refuse('maintenance', genesis);
      const { accounts } = await this.rpc.getMultipleAccounts(
        [
          target.vault,
          target.vaultTokenAccount,
          target.recipient,
          target.recipientTokenAccount,
        ],
        { commitment: 'confirmed' },
      );
      return evaluateSolanaChallengeAccounts(target, accounts);
    } catch (error) {
      // The error class only: a transport error may echo the RPC URL.
      this.logger.warn(
        `solana_challenge_chain_read_failed error=${
          error instanceof Error ? error.name : 'unknown'
        }`,
      );
      return refuse('maintenance', 'rpc_unavailable');
    }
  }

  /**
   * The watcher document's last observation. Absent, unreadable or malformed
   * fields read as null, which `GET config` reports as `maintenance`.
   */
  async readWatcherObservation(): Promise<SolanaWatcherObservation> {
    try {
      const doc = (await this.railState
        .findOne({ _id: 'watcher' })
        .lean()
        .exec()) as unknown as Record<string, unknown> | null;
      const observedAt =
        doc?.observed_at instanceof Date &&
        !Number.isNaN(doc.observed_at.getTime())
          ? doc.observed_at
          : null;
      const paused = typeof doc?.paused === 'boolean' ? doc.paused : null;
      const rawMax = doc?.max_per_claim;
      const maxPerClaimAtomic =
        typeof rawMax === 'string' &&
        U64_DECIMAL.test(rawMax) &&
        BigInt(rawMax) <= U64_MAX
          ? BigInt(rawMax)
          : null;
      return { observedAt, paused, maxPerClaimAtomic };
    } catch (error) {
      this.logger.warn(
        `solana_watcher_observation_read_failed error=${
          error instanceof Error ? error.name : 'unknown'
        }`,
      );
      return { observedAt: null, paused: null, maxPerClaimAtomic: null };
    }
  }
}
