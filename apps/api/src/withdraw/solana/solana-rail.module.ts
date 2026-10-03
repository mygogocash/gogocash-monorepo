import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';

import { Withdraw, WithdrawSchema } from '../schemas/withdraw.schema';
import { SolanaHaltLatchService } from './solana-halt-latch.service';
import {
  DeferredSolanaReceiptFinalizeHook,
  SOLANA_RECEIPT_FINALIZE_HOOK,
} from './solana-receipt-finalize-hook';
import { SolanaRailGate } from './solana-rail-gate';
import {
  SOLANA_RAIL_ENV,
  SOLANA_RPC_FACTORY,
  SolanaRailStatusService,
} from './solana-rail-status.service';
import { SolanaChallengeChainReader } from './solana-challenge-chain';
import { createSolanaRpcClient } from './solana-rpc.client';
import { SolanaWatcherCron } from './solana-watcher.cron';
import {
  SOLANA_WATCHER_READINESS,
  SolanaWatcherReadinessService,
} from './solana-watcher-readiness';
import { SolanaWatcherService } from './solana-watcher.service';
import { SolanaWatcherStore } from './solana-watcher-store';
import {
  SolanaRailState,
  SolanaRailStateSchema,
} from './schemas/solana-rail-state.schema';

/**
 * Solana USDC withdraw rail, A1 (#2985, contract v0 §7.5-§7.8): config,
 * brakes, halt latch and environment guards; A6 (#2990, §9.3): the receipt
 * watcher. Off by default.
 *
 * Imported by WithdrawModule, so it loads in the web service and in the
 * worker (which boots the same AppModule). With no SOLANA_* variable it logs
 * its boot line and nothing else runs: the watcher cron returns on services
 * that do not own the crons and is gated before any read elsewhere. No
 * controller here: the member routes (#2988) live in WithdrawModule, which
 * owns the ledger, and the audited resume route is #2991.
 *
 * The watcher finalizes a matched receipt through
 * `SOLANA_RECEIPT_FINALIZE_HOOK`; until A5 (#2989) provides the ledger
 * transition, the default hook changes nothing. The sender (A5) gates on
 * `SOLANA_WATCHER_READINESS` (baseline exists, heartbeat fresh, D-W6).
 */
@Module({
  imports: [
    OpsAlertModule,
    MongooseModule.forFeature([
      { name: SolanaRailState.name, schema: SolanaRailStateSchema },
      { name: Withdraw.name, schema: WithdrawSchema },
    ]),
  ],
  providers: [
    SolanaHaltLatchService,
    SolanaRailStatusService,
    SolanaRailGate,
    // #2988 — the challenge's chain reads and the watcher observation. The
    // client is built on the first challenge, never while the rail is off.
    SolanaChallengeChainReader,
    SolanaWatcherStore,
    SolanaWatcherService,
    SolanaWatcherCron,
    SolanaWatcherReadinessService,
    {
      provide: SOLANA_WATCHER_READINESS,
      useExisting: SolanaWatcherReadinessService,
    },
    {
      provide: SOLANA_RECEIPT_FINALIZE_HOOK,
      useClass: DeferredSolanaReceiptFinalizeHook,
    },
    // One read-only RPC factory for the status check, the challenge reads
    // and the watcher; the sender and reconciler build the send client.
    { provide: SOLANA_RPC_FACTORY, useValue: createSolanaRpcClient },
    { provide: SOLANA_RAIL_ENV, useFactory: () => process.env },
  ],
  // SOLANA_RAIL_ENV: the sender and reconciler (#2989, in WithdrawModule)
  // read the same environment object as the gate and the status check.
  exports: [
    SolanaRailGate,
    SolanaHaltLatchService,
    SolanaRailStatusService,
    SolanaChallengeChainReader,
    SOLANA_RAIL_ENV,
    SOLANA_WATCHER_READINESS,
  ],
})
export class SolanaRailModule {}
