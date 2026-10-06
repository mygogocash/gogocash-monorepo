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
 * its boot line and nothing else runs. No controller: member routes are A4
 * (#2988) and the audited resume route is #2991.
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
    { provide: SOLANA_RPC_FACTORY, useValue: createSolanaRpcClient },
    { provide: SOLANA_RAIL_ENV, useFactory: () => process.env },
  ],
  exports: [SolanaRailGate, SolanaHaltLatchService, SolanaRailStatusService],
})
export class SolanaRailModule {}
