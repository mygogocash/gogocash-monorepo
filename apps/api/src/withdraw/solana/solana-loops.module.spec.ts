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
import { SOLANA_RECEIPT_FINALIZE_HOOK } from './solana-receipt-finalize-hook';
import { SolanaLedgerTransitions } from './solana-ledger-transitions';
import { SOLANA_SEND_RPC_FACTORY, SolanaLoopGate } from './solana-loop-gate';
import { SolanaRailAlerts } from './solana-rail-alerts';
import { SolanaRailCron } from './solana-rail.cron';
import {
  SOLANA_RAIL_ENV,
  SOLANA_RPC_FACTORY,
  SolanaRailStatusService,
} from './solana-rail-status.service';
import { SolanaReconcilerService } from './solana-reconciler.service';
import {
  SOLANA_SEND_MEMBER_CHECKS,
  SolanaSendMemberChecksService,
} from './solana-send-member-checks';
import { SolanaSenderService } from './solana-sender.service';
import { SOLANA_SIGNER_SOURCE } from './solana-signer';
import { SolanaWatcherCron } from './solana-watcher.cron';
import {
  SOLANA_WATCHER_READINESS,
  SolanaWatcherReadinessService,
} from './solana-watcher-readiness';
import { SolanaWatcherService } from './solana-watcher.service';
import { SolanaWatcherStore } from './solana-watcher-store';
import { SOLANA_SENDER_KICK } from './solana-withdraw.service';

const LOOP_TOKENS: readonly unknown[] = [
  SolanaLedgerTransitions,
  SolanaLoopGate,
  SolanaRailAlerts,
  SolanaSenderService,
  SolanaReconcilerService,
  SolanaRailCron,
  SolanaWatcherStore,
  SolanaWatcherService,
  SolanaWatcherCron,
  SolanaWatcherReadinessService,
  SOLANA_WATCHER_READINESS,
  SOLANA_RECEIPT_FINALIZE_HOOK,
  SOLANA_SENDER_KICK,
  SolanaSendMemberChecksService,
  SOLANA_SEND_MEMBER_CHECKS,
  SOLANA_SEND_RPC_FACTORY,
  SOLANA_SIGNER_SOURCE,
];

const tokenOf = (provider: Provider): unknown =>
  typeof provider === 'function' ? provider : provider.provide;

/**
 * #2989, #2990 — the sender, reconciler and receipt watcher as
 * WithdrawModule wires them: every token resolves through Nest DI, the
 * cross-slice seams point at the real implementations (the watcher's T12
 * hook at the reconciler, the intake kick at the sender, the sender's
 * watcher gate at the readiness reader), and with no SOLANA_* env no loop
 * reads the database, builds an RPC client or loads a key.
 */
describe('Solana loops in WithdrawModule', () => {
  const withdrawProviders = Reflect.getMetadata(
    MODULE_METADATA.PROVIDERS,
    WithdrawModule,
  ) as Provider[];

  it('provides the sender, the reconciler, the watcher, their crons and their seams, once each', () => {
    const tokens = withdrawProviders.map(tokenOf);
    for (const token of LOOP_TOKENS) {
      expect(tokens.filter((t) => t === token)).toHaveLength(1);
    }
  });

  it('points the cross-slice seams at the real loops, with no stub left', () => {
    const byToken = (token: unknown) =>
      withdrawProviders.find((p) => tokenOf(p) === token) as unknown as Record<
        string,
        unknown
      >;
    expect(byToken(SOLANA_RECEIPT_FINALIZE_HOOK).useExisting).toBe(
      SolanaReconcilerService,
    );
    expect(byToken(SOLANA_SENDER_KICK).useExisting).toBe(SolanaSenderService);
    expect(byToken(SOLANA_WATCHER_READINESS).useExisting).toBe(
      SolanaWatcherReadinessService,
    );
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
    const rpcFactory = jest.fn();
    const latch = { isHalted: jest.fn(), recordCause: jest.fn() };

    const moduleRef = await Test.createTestingModule({
      providers: [
        ...withdrawProviders.filter((provider) =>
          LOOP_TOKENS.includes(tokenOf(provider)),
        ),
        { provide: SOLANA_RAIL_ENV, useValue: {} },
        { provide: SOLANA_RPC_FACTORY, useValue: rpcFactory },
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
    await expect(moduleRef.get(SolanaWatcherService).tick()).resolves.toBe(
      'gated',
    );
    // The seams resolve to the very instances the crons run.
    expect(moduleRef.get(SOLANA_RECEIPT_FINALIZE_HOOK)).toBe(
      moduleRef.get(SolanaReconcilerService),
    );
    expect(moduleRef.get(SOLANA_SENDER_KICK)).toBe(
      moduleRef.get(SolanaSenderService),
    );
    // The watcher's T12 on a rail with no SOLANA_* env changes nothing.
    await expect(
      moduleRef.get(SOLANA_RECEIPT_FINALIZE_HOOK).finalizeFromReceipt({
        withdrawalId: '507f1f77bcf86cd799439011',
        fromState: 'reserved',
        receiptAddress: '3abi6WfgCceNoMX3Gq5HcqhBePA6T6oNuy7ahhWUQNJR',
        receiptSlot: 1n,
      }),
    ).resolves.toBe('unchanged');
    // Intake's kick off the cron owner is a no-op: no tick, no read.
    const cronEnabled = process.env.CRON_ENABLED;
    process.env.CRON_ENABLED = 'false';
    try {
      heartbeat.record.mockClear();
      moduleRef.get(SOLANA_SENDER_KICK).kick('507f1f77bcf86cd799439011');
      expect(heartbeat.record).not.toHaveBeenCalled();
    } finally {
      if (cronEnabled === undefined) delete process.env.CRON_ENABLED;
      else process.env.CRON_ENABLED = cronEnabled;
    }
    await expect(
      moduleRef.get(SOLANA_WATCHER_READINESS).watcherBaselineExists(),
    ).resolves.toBe(false);
    expect(rpcFactory).not.toHaveBeenCalled();
    for (const fake of Object.values(models)) {
      for (const method of Object.values(fake)) {
        expect(method).not.toHaveBeenCalled();
      }
    }
    expect(connection.startSession).not.toHaveBeenCalled();
    expect(latch.isHalted).not.toHaveBeenCalled();
    expect(moduleRef.get(SolanaRailCron)).toBeInstanceOf(SolanaRailCron);
    expect(moduleRef.get(SolanaWatcherCron)).toBeInstanceOf(SolanaWatcherCron);
    await moduleRef.close();
  });
});
