import {
  decodeStrictBase58,
  encodeBase58,
  isStrictBase58,
} from './solana-base58';
import {
  BPF_LOADER_UPGRADEABLE_ID,
  SOLANA_CLUSTER_PINS,
  type SolanaCluster,
} from './solana-cluster-pins';
import { findProgramAddress } from './solana-keys';
import type { SolanaRpc } from './solana-rpc.client';
import {
  decodeVaultRoles,
  VAULT_ACCOUNT_SIZE,
  VAULT_CLAIM_AUTHORITY_OFFSET,
  type VaultRoles,
} from './solana-vault-layout';

/**
 * Read-only chain checks that decide whether the rail config is complete
 * (contract v0 §2.1, §2.4, §7.7). Runs against an injected `SolanaRpc`, so
 * specs use fakes and never touch the network.
 *
 * Two kinds of output, kept apart on purpose:
 * - `reasons`: why the config is incomplete right now. An RPC failure is one
 *   of them ("incomplete until the next successful check") and never more.
 * - `haltCauses`: conditions §7.7 says also set the halt latch (ProgramData
 *   pins, key separation, one claim key per vault). Each carries a stable key
 *   and evidence made of ids, slots and observed onchain values only.
 */

/** "Cached for at most 60 s" (§7.7). */
export const GENESIS_CACHE_MS = 60_000;

export type SolanaProbeReason =
  | 'rpc_unavailable'
  | 'genesis_mismatch'
  | 'program_not_executable'
  | 'program_data_unreadable'
  | 'program_upgrade_authority_mismatch'
  | 'program_deploy_slot_mismatch'
  | 'claim_key_not_single_vault'
  | 'vault_layout_invalid'
  | 'key_separation';

export type SolanaHaltEvidence = Readonly<
  Record<string, string | readonly string[] | null>
>;

/** A latch cause before the setter stamps `at` and `set_by` (§7.8). */
export interface SolanaHaltCauseInput {
  readonly reason: string;
  /** `reason` + `:` + a stable identifier of the event. */
  readonly key: string;
  readonly evidence: SolanaHaltEvidence;
}

export interface SolanaChainProbeResult {
  readonly reasons: readonly SolanaProbeReason[];
  readonly haltCauses: readonly SolanaHaltCauseInput[];
}

/** The validated config values the probe compares the chain with. */
export interface SolanaChainProbeTarget {
  readonly cluster: SolanaCluster;
  readonly programId: string;
  readonly vault: string;
  readonly claimAuthority: string;
  readonly feePayer: string;
  readonly upgradeAuthority: string;
  readonly deploySlot: bigint;
}

type ProgramDataRead =
  | { readonly kind: 'ok'; readonly authority: string | null }
  | { readonly kind: 'failed' };

export class SolanaChainProbe {
  private genesis: { readonly hash: string; readonly at: number } | null = null;

  constructor(
    private readonly rpc: SolanaRpc,
    private readonly now: () => number = Date.now,
  ) {}

  /** The cluster identity check, reusing a good genesis for under 60 s. */
  async checkGenesis(
    cluster: SolanaCluster,
  ): Promise<'ok' | 'genesis_mismatch' | 'rpc_unavailable'> {
    const now = this.now();
    if (!this.genesis || now - this.genesis.at >= GENESIS_CACHE_MS) {
      try {
        this.genesis = { hash: await this.rpc.getGenesisHash(), at: now };
      } catch {
        this.genesis = null;
        return 'rpc_unavailable';
      }
    }
    return this.genesis.hash === SOLANA_CLUSTER_PINS[cluster].genesisHash
      ? 'ok'
      : 'genesis_mismatch';
  }

  async check(target: SolanaChainProbeTarget): Promise<SolanaChainProbeResult> {
    const genesis = await this.checkGenesis(target.cluster);
    if (genesis !== 'ok') return { reasons: [genesis], haltCauses: [] };

    const reasons = new Set<SolanaProbeReason>();
    const haltCauses: SolanaHaltCauseInput[] = [];

    let programData: string;
    try {
      const program = await this.rpc.getParsedAccountInfo(target.programId);
      const address = program?.parsed?.info.programData;
      if (
        !program ||
        !program.executable ||
        program.owner !== BPF_LOADER_UPGRADEABLE_ID ||
        program.parsed?.type !== 'program' ||
        !isStrictBase58(address, 32)
      ) {
        return { reasons: ['program_not_executable'], haltCauses: [] };
      }
      programData = address;
    } catch {
      return { reasons: ['rpc_unavailable'], haltCauses: [] };
    }

    const pins = await this.checkProgramData(
      target,
      programData,
      reasons,
      haltCauses,
    );
    const vaultRoles = await this.checkClaimKey(target, reasons, haltCauses);

    const roles: Array<readonly [string, string | null]> = [
      ['upgrade_authority', pins.kind === 'ok' ? pins.authority : null],
      ['admin', vaultRoles?.admin ?? null],
      ['guardian', vaultRoles?.guardian ?? null],
      ['pending_admin', vaultRoles?.pendingAdmin ?? null],
    ];
    const collisions: string[] = [];
    for (const [railKey, value] of [
      ['claim_authority', target.claimAuthority],
      ['fee_payer', target.feePayer],
    ] as const) {
      for (const [role, roleKey] of roles) {
        if (roleKey !== null && roleKey === value) {
          collisions.push(`${railKey}=${role}`);
        }
      }
    }
    if (collisions.length > 0) {
      reasons.add('key_separation');
      haltCauses.push({
        reason: 'key_separation',
        key: `key_separation:${collisions.join(',')}`,
        evidence: { vault: target.vault, collisions },
      });
    }

    return { reasons: [...reasons], haltCauses };
  }

  /** ProgramData upgrade authority and last-deploy slot against the pins. */
  private async checkProgramData(
    target: SolanaChainProbeTarget,
    programData: string,
    reasons: Set<SolanaProbeReason>,
    haltCauses: SolanaHaltCauseInput[],
  ): Promise<ProgramDataRead> {
    const [expected] = findProgramAddress(
      [decodeStrictBase58(target.programId, 32)!],
      decodeStrictBase58(BPF_LOADER_UPGRADEABLE_ID, 32)!,
    );
    if (encodeBase58(expected) !== programData) {
      reasons.add('program_data_unreadable');
      return { kind: 'failed' };
    }

    let account;
    try {
      account = await this.rpc.getParsedAccountInfo(programData);
    } catch {
      reasons.add('rpc_unavailable');
      return { kind: 'failed' };
    }
    const authority = account?.parsed?.info.authority;
    const slot = account?.parsed?.info.slot;
    if (
      !account ||
      account.owner !== BPF_LOADER_UPGRADEABLE_ID ||
      account.parsed?.type !== 'programData' ||
      !(authority === null || isStrictBase58(authority, 32)) ||
      typeof slot !== 'number' ||
      !Number.isSafeInteger(slot) ||
      slot < 0
    ) {
      reasons.add('program_data_unreadable');
      return { kind: 'failed' };
    }

    const authorityMatches = authority === target.upgradeAuthority;
    const slotMatches = BigInt(slot) === target.deploySlot;
    if (!authorityMatches) reasons.add('program_upgrade_authority_mismatch');
    if (!slotMatches) reasons.add('program_deploy_slot_mismatch');
    if (!authorityMatches || !slotMatches) {
      haltCauses.push({
        reason: 'program_pin_mismatch',
        key: `program_pin_mismatch:${authority ?? 'none'}:${slot}`,
        evidence: {
          program_id: target.programId,
          program_data: programData,
          observed_upgrade_authority: authority,
          observed_deploy_slot: String(slot),
        },
      });
    }
    return { kind: 'ok', authority };
  }

  /**
   * `getProgramAccounts` filtered on the claim authority must return exactly
   * the configured vault. Returns that vault's roles for key separation.
   */
  private async checkClaimKey(
    target: SolanaChainProbeTarget,
    reasons: Set<SolanaProbeReason>,
    haltCauses: SolanaHaltCauseInput[],
  ): Promise<VaultRoles | null> {
    let accounts;
    try {
      accounts = await this.rpc.getProgramAccounts(target.programId, [
        { dataSize: VAULT_ACCOUNT_SIZE },
        {
          memcmp: {
            offset: VAULT_CLAIM_AUTHORITY_OFFSET,
            bytes: target.claimAuthority,
          },
        },
      ]);
    } catch {
      reasons.add('rpc_unavailable');
      return null;
    }

    if (accounts.length !== 1 || accounts[0].pubkey !== target.vault) {
      const matched = accounts.map((account) => account.pubkey).sort();
      reasons.add('claim_key_not_single_vault');
      haltCauses.push({
        reason: 'claim_key_not_single_vault',
        key: `claim_key_not_single_vault:${matched.join(',') || 'none'}`,
        evidence: { vault: target.vault, matched },
      });
      return null;
    }

    const roles = decodeVaultRoles(accounts[0].data);
    if (!roles) reasons.add('vault_layout_invalid');
    return roles;
  }
}
