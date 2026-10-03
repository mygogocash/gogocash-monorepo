import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';

import { SolanaHaltLatchService } from './solana-halt-latch.service';
import { SolanaRailGate } from './solana-rail-gate';
import {
  SOLANA_RAIL_ENV,
  SOLANA_RPC_FACTORY,
  SolanaRailStatusService,
} from './solana-rail-status.service';
import { SolanaChallengeChainReader } from './solana-challenge-chain';
import { createSolanaRpcClient } from './solana-rpc.client';
import {
  SolanaRailState,
  SolanaRailStateSchema,
} from './schemas/solana-rail-state.schema';

/**
 * Solana USDC withdraw rail, A1 (#2985, contract v0 §7.5-§7.8): config,
 * brakes, halt latch and environment guards, and the challenge's chain
 * reads (#2988). Off by default.
 *
 * Imported by WithdrawModule, so it loads in the web service and in the
 * worker (which boots the same AppModule). With no SOLANA_* variable it logs
 * its boot line and nothing else runs. No controller here: the member
 * routes (#2988) live in WithdrawModule, which owns the ledger, and the
 * audited resume route is #2991. The three scheduled loops (sender,
 * reconciler and receipt watcher, #2989 and #2990) live in WithdrawModule
 * too, because the watcher finalizes through the reconciler's ledger
 * transition.
 */
@Module({
  imports: [
    OpsAlertModule,
    MongooseModule.forFeature([
      { name: SolanaRailState.name, schema: SolanaRailStateSchema },
    ]),
  ],
  providers: [
    SolanaHaltLatchService,
    SolanaRailStatusService,
    SolanaRailGate,
    // #2988 — the challenge's chain reads and the watcher observation. The
    // client is built on the first challenge, never while the rail is off.
    SolanaChallengeChainReader,
    // One read-only RPC factory for the status check, the challenge reads
    // and the watcher; the sender and reconciler build the send client.
    { provide: SOLANA_RPC_FACTORY, useValue: createSolanaRpcClient },
    { provide: SOLANA_RAIL_ENV, useFactory: () => process.env },
  ],
  // SOLANA_RAIL_ENV and SOLANA_RPC_FACTORY: the loops in WithdrawModule read
  // the same environment object and build the same read client as the gate
  // and the status check.
  exports: [
    SolanaRailGate,
    SolanaHaltLatchService,
    SolanaRailStatusService,
    SolanaChallengeChainReader,
    SOLANA_RAIL_ENV,
    SOLANA_RPC_FACTORY,
  ],
})
export class SolanaRailModule {}
