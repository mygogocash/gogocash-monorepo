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
import {
  SOLANA_ACCOUNTS_RPC_FACTORY,
  SolanaChallengeChainReader,
} from './solana-challenge-chain';
import { createSolanaRpcClient } from './solana-rpc.client';
import {
  SolanaRailState,
  SolanaRailStateSchema,
} from './schemas/solana-rail-state.schema';

/**
 * Solana USDC withdraw rail, A1 (#2985, contract v0 §7.5-§7.8): config,
 * brakes, halt latch and environment guards. Off by default.
 *
 * Imported by WithdrawModule, so it loads in the web service and in the
 * worker (which boots the same AppModule). With no SOLANA_* variable it logs
 * its boot line and nothing else runs. No controller here: the member
 * routes (#2988) live in WithdrawModule, which owns the ledger.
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
    { provide: SOLANA_RPC_FACTORY, useValue: createSolanaRpcClient },
    { provide: SOLANA_ACCOUNTS_RPC_FACTORY, useValue: createSolanaRpcClient },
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
  ],
})
export class SolanaRailModule {}
