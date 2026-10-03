import { MODULE_METADATA } from '@nestjs/common/constants';
import type { Provider } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { CountriesService } from 'src/countries/countries.service';
import { MarketAvailabilityService } from 'src/market-availability/market-availability.service';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { SolanaFlowHeartbeatService } from 'src/ops-alert/solana-flow-heartbeat.service';
import { User } from 'src/user/schemas/user.schema';

import { Withdraw } from '../schemas/withdraw.schema';
import { WithdrawTelemetryService } from '../withdraw-telemetry.service';
import { WithdrawModule } from '../withdraw.module';
import { SolanaAllowlistEntry } from './schemas/solana-allowlist.schema';
import { SolanaRailState } from './schemas/solana-rail-state.schema';
import { SolanaWalletBinding } from './schemas/solana-wallet-binding.schema';
import { SolanaHaltLatchService } from './solana-halt-latch.service';
import { SolanaLedgerTransitions } from './solana-ledger-transitions';
import { SOLANA_SEND_RPC_FACTORY, SolanaLoopGate } from './solana-loop-gate';
import { SolanaRailAlerts } from './solana-rail-alerts';
import { SolanaRailCron } from './solana-rail.cron';
import {
  SOLANA_RAIL_ENV,
  SolanaRailStatusService,
} from './solana-rail-status.service';
import { SolanaReconcilerService } from './solana-reconciler.service';
import {
  SOLANA_SEND_MEMBER_CHECKS,
  SolanaSendMemberChecksService,
} from './solana-send-member-checks';
import { SolanaSenderService } from './solana-sender.service';
import { SOLANA_SIGNER_SOURCE } from './solana-signer';
import {
  SOLANA_WATCHER_SIGNALS,
  SolanaWatcherSignalsReader,
} from './solana-watcher-signals';

const LOOP_TOKENS: readonly unknown[] = [
  SolanaLedgerTransitions,
  SolanaLoopGate,
  SolanaRailAlerts,
  SolanaSenderService,
  SolanaReconcilerService,
  SolanaRailCron,
  SolanaWatcherSignalsReader,
  SOLANA_WATCHER_SIGNALS,
  SolanaSendMemberChecksService,
  SOLANA_SEND_MEMBER_CHECKS,
  SOLANA_SEND_RPC_FACTORY,
  SOLANA_SIGNER_SOURCE,
];

const tokenOf = (provider: Provider): unknown =>
  typeof provider === 'function' ? provider : provider.provide;

/**
 * #2989 — the sender and reconciler as WithdrawModule wires them: every
 * token resolves through Nest DI, and with no SOLANA_* env neither loop
 * reads the database, builds an RPC client or loads a key.
 */
describe('Solana loops in WithdrawModule', () => {
  const withdrawProviders = Reflect.getMetadata(
    MODULE_METADATA.PROVIDERS,
    WithdrawModule,
  ) as Provider[];

  it('provides the sender, the reconciler, their cron and their seams', () => {
    const tokens = withdrawProviders.map(tokenOf);
    for (const token of LOOP_TOKENS) expect(tokens).toContain(token);
  });

  it('resolves through DI and does nothing with no SOLANA_* env', async () => {
    const model = () => ({
      find: jest.fn(),
      findOne: jest.fn(),
      updateOne: jest.fn(),
      findOneAndUpdate: jest.fn(),
    });
    const models = {
      withdraw: model(),
      user: model(),
      entry: model(),
      binding: model(),
      railState: model(),
    };
    const connection = { startSession: jest.fn() };
    const status = new SolanaRailStatusService(
      model() as never,
      {} as never,
      jest.fn() as never,
      {},
    );
    const heartbeat = {
      record: jest.fn((_flow, tick) => tick()),
      isWatcherFresh: jest.fn(),
    };
    const latch = { isHalted: jest.fn(), recordCause: jest.fn() };

    const moduleRef = await Test.createTestingModule({
      providers: [
        ...withdrawProviders.filter((provider) =>
          LOOP_TOKENS.includes(tokenOf(provider)),
        ),
        { provide: SOLANA_RAIL_ENV, useValue: {} },
        { provide: SolanaRailStatusService, useValue: status },
        { provide: SolanaHaltLatchService, useValue: latch },
        { provide: SolanaFlowHeartbeatService, useValue: heartbeat },
        { provide: WithdrawTelemetryService, useValue: {} },
        { provide: OpsAlertService, useValue: { dispatch: jest.fn() } },
        { provide: AdminActivityService, useValue: {} },
        { provide: MarketAvailabilityService, useValue: {} },
        { provide: CountriesService, useValue: {} },
        { provide: getConnectionToken(), useValue: connection },
        { provide: getModelToken(Withdraw.name), useValue: models.withdraw },
        { provide: getModelToken(User.name), useValue: models.user },
        {
          provide: getModelToken(SolanaAllowlistEntry.name),
          useValue: models.entry,
        },
        {
          provide: getModelToken(SolanaWalletBinding.name),
          useValue: models.binding,
        },
        {
          provide: getModelToken(SolanaRailState.name),
          useValue: models.railState,
        },
      ],
    }).compile();

    await expect(moduleRef.get(SolanaSenderService).tick()).resolves.toBe(
      'gated',
    );
    await expect(moduleRef.get(SolanaReconcilerService).tick()).resolves.toBe(
      'gated',
    );
    for (const fake of Object.values(models)) {
      for (const method of Object.values(fake)) {
        expect(method).not.toHaveBeenCalled();
      }
    }
    expect(connection.startSession).not.toHaveBeenCalled();
    expect(latch.isHalted).not.toHaveBeenCalled();
    expect(moduleRef.get(SolanaRailCron)).toBeInstanceOf(SolanaRailCron);
    await moduleRef.close();
  });
});
