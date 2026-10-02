import { Inject, Injectable } from '@nestjs/common';

import { isWithdrawalRequestsEnabled } from '../withdraw-gate';
import type { SolanaEnvGuardBlock } from './solana-env-attestation';
import { SolanaHaltLatchService } from './solana-halt-latch.service';
import {
  isSolanaWithdrawEnabled,
  isSolanaWithdrawRequestsEnabled,
} from './solana-rail-config';
import {
  SOLANA_RAIL_ENV,
  SOLANA_RAIL_RECHECK_MS,
  SolanaRailStatusService,
} from './solana-rail-status.service';

/** The member-facing values of contract v0 §7.1 `unavailable_reason`. */
export type SolanaUnavailableReason = 'disabled' | 'paused' | 'maintenance';

/**
 * Attestation failures that §7.1 files under `maintenance` ("config
 * incomplete: ... deployment marker") rather than `disabled`.
 */
const MAINTENANCE_ATTESTATION_BLOCKS: ReadonlySet<SolanaEnvGuardBlock> =
  new Set(['deployment_identity_missing', 'deployment_identity_mismatch']);

/**
 * The oldest snapshot the gate trusts. A healthy rail replaces it every 60 s
 * plus one check's duration, so an older one means checks have stalled and the
 * chain state it describes is unverified.
 */
const SNAPSHOT_MAX_AGE_MS = 2 * SOLANA_RAIL_RECHECK_MS;

/**
 * The rail-level gate later slices call before offering or accepting a
 * Solana withdrawal (`GET config`, challenge, submit). Precedence is
 * `disabled` → `paused` → `maintenance` (§7.1); `null` means available.
 *
 * Makes no RPC call: chain state comes from the status snapshot, trusted for
 * at most two recheck periods. Reads the halt latch only once the rail is
 * enabled and attested, and that read fails closed. Member-level causes (allowlist, market or currency, the market
 * valve, the program `paused` flag, heartbeats) belong to the callers that
 * hold the member and the watcher observation (#2988, #2989).
 */
@Injectable()
export class SolanaRailGate {
  constructor(
    private readonly status: SolanaRailStatusService,
    private readonly latch: SolanaHaltLatchService,
    @Inject(SOLANA_RAIL_ENV)
    private readonly env: NodeJS.ProcessEnv,
  ) {}

  async unavailableReason(): Promise<SolanaUnavailableReason | null> {
    const env = this.env;
    if (!isSolanaWithdrawEnabled(env)) return 'disabled';
    const snapshot = this.status.current();
    const attestation = snapshot?.attestation;
    if (
      attestation?.reason &&
      !MAINTENANCE_ATTESTATION_BLOCKS.has(attestation.reason)
    ) {
      return 'disabled';
    }

    // Brakes are read per call, like every withdraw-gate switch. `?? ''`
    // keeps an absent key from falling through to the process.env default.
    if (
      !isSolanaWithdrawRequestsEnabled(env) ||
      !isWithdrawalRequestsEnabled(
        env.WITHDRAWAL_REQUESTS_ENABLED ?? '',
        env.WITHDRAWALS_ENABLED ?? '',
      ) ||
      (await this.latch.isHalted())
    ) {
      return 'paused';
    }

    if (
      !snapshot ||
      Date.now() - snapshot.checkedAt > SNAPSHOT_MAX_AGE_MS ||
      snapshot.incomplete.length > 0
    ) {
      return 'maintenance';
    }
    return null;
  }
}
