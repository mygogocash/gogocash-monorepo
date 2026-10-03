import { Logger, type Provider } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { SolanaFlowHeartbeatService } from 'src/ops-alert/solana-flow-heartbeat.service';

import { Withdraw } from '../schemas/withdraw.schema';
import { WithdrawModule } from '../withdraw.module';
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
import { SolanaRailModule } from './solana-rail.module';
import { createSolanaRpcClient } from './solana-rpc.client';
import { SolanaWatcherCron } from './solana-watcher.cron';
import { SOLANA_WATCHER_READINESS } from './solana-watcher-readiness';
import { SolanaRailState } from './schemas/solana-rail-state.schema';

const metadata = (key: string, mod: unknown): unknown[] =>
  (Reflect.getMetadata(key, mod as object) as unknown[]) ?? [];

const providerToken = (provider: unknown) =>
  typeof provider === 'function'
    ? provider
    : (provider as { provide: unknown }).provide;

/**
 * A1 (#2985) wiring: the module loads in both processes (the worker boots the
 * same AppModule through WithdrawModule) and, with the rail off, does nothing
 * but print its boot line. No routes: member routes are A4 (#2988).
 */
describe('SolanaRailModule', () => {
  afterEach(() => jest.restoreAllMocks());

  it('is imported by WithdrawModule, so web and worker both load it', () => {
    expect(metadata(MODULE_METADATA.IMPORTS, WithdrawModule)).toContain(
      SolanaRailModule,
    );
  });

  it('declares no controller, so it adds no reachable route', () => {
    expect(metadata(MODULE_METADATA.CONTROLLERS, SolanaRailModule)).toEqual([]);
  });

  it('imports OpsAlertModule for the halt alert and exports the gate, the latch and the status', () => {
    expect(metadata(MODULE_METADATA.IMPORTS, SolanaRailModule)).toContain(
      OpsAlertModule,
    );
    expect(metadata(MODULE_METADATA.EXPORTS, SolanaRailModule)).toEqual(
      expect.arrayContaining([
        SolanaRailGate,
        SolanaHaltLatchService,
        SolanaRailStatusService,
      ]),
    );
  });

  /**
   * #2990 (A6): the receipt watcher's 60 s cron, its store, the default
   * finalize hook A5 replaces, and the readiness reader the sender gates on.
   */
  it('wires the watcher: cron, real RPC factory, default finalize hook, and exports the readiness reader', () => {
    const providers = metadata(
      MODULE_METADATA.PROVIDERS,
      SolanaRailModule,
    ) as Provider[];
    const byToken = (token: unknown) =>
      providers.find((p) => providerToken(p) === token) as unknown as Record<
        string,
        unknown
      >;
    expect(providers).toContain(SolanaWatcherCron);
    // One read RPC factory: the status check, the challenge and the watcher.
    expect(byToken(SOLANA_RPC_FACTORY).useValue).toBe(createSolanaRpcClient);
    expect(byToken(SOLANA_RECEIPT_FINALIZE_HOOK).useClass).toBe(
      DeferredSolanaReceiptFinalizeHook,
    );
    expect(metadata(MODULE_METADATA.EXPORTS, SolanaRailModule)).toContain(
      SOLANA_WATCHER_READINESS,
    );
  });

  it('builds the RPC client lazily from the real factory, reading process.env by default', () => {
    const providers = metadata(
      MODULE_METADATA.PROVIDERS,
      SolanaRailModule,
    ) as Provider[];
    const env = providers.find((p) => providerToken(p) === SOLANA_RAIL_ENV) as {
      useFactory: () => unknown;
    };
    expect(env.useFactory()).toBe(process.env);
    expect(providers.map(providerToken)).toContain(SOLANA_RPC_FACTORY);
  });

  it('resolves and boots with no SOLANA_* env: rail=off, no RPC client, no database read, the watcher tick does nothing', async () => {
    const log = jest.spyOn(Logger, 'log').mockImplementation(() => undefined);
    const rpcFactory = jest.fn();
    const model = {
      findOne: jest.fn(),
      updateOne: jest.fn(),
      findOneAndUpdate: jest.fn(),
    };
    const withdrawModel = { find: jest.fn() };
    const heartbeatModel = { updateOne: jest.fn(), findOne: jest.fn() };
    const heartbeat = new SolanaFlowHeartbeatService(
      heartbeatModel as never,
      { dispatch: jest.fn() } as never,
    );
    const ownProviders = (
      metadata(MODULE_METADATA.PROVIDERS, SolanaRailModule) as Provider[]
    ).filter(
      (p) =>
        ![SOLANA_RAIL_ENV, SOLANA_RPC_FACTORY].includes(
          providerToken(p) as string,
        ),
    );

    const moduleRef = await Test.createTestingModule({
      providers: [
        ...ownProviders,
        { provide: SOLANA_RAIL_ENV, useValue: {} },
        { provide: SOLANA_RPC_FACTORY, useValue: rpcFactory },
        { provide: getModelToken(SolanaRailState.name), useValue: model },
        { provide: getModelToken(Withdraw.name), useValue: withdrawModel },
        { provide: OpsAlertService, useValue: { dispatch: jest.fn() } },
        { provide: SolanaFlowHeartbeatService, useValue: heartbeat },
      ],
    }).compile();
    await moduleRef.init();

    await expect(
      moduleRef.get(SolanaRailGate).unavailableReason(),
    ).resolves.toBe('disabled');
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/^solana-withdraw rail=off /),
      'Bootstrap',
    );

    // One scheduler tick on the cron owner, with no SOLANA_* env: gated.
    const cronEnabled = process.env.CRON_ENABLED;
    delete process.env.CRON_ENABLED;
    try {
      await moduleRef.get(SolanaWatcherCron).run();
    } finally {
      if (cronEnabled !== undefined) process.env.CRON_ENABLED = cronEnabled;
    }
    await expect(
      moduleRef.get(SOLANA_WATCHER_READINESS).watcherBaselineExists(),
    ).resolves.toBe(false);

    expect(rpcFactory).not.toHaveBeenCalled();
    expect(model.findOne).not.toHaveBeenCalled();
    expect(model.updateOne).not.toHaveBeenCalled();
    expect(withdrawModel.find).not.toHaveBeenCalled();
    expect(heartbeatModel.updateOne).not.toHaveBeenCalled();
    await moduleRef.close();
  });
});
