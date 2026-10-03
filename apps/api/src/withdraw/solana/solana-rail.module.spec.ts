import { Logger, type Provider } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';

import { WithdrawModule } from '../withdraw.module';
import { SolanaChallengeChainReader } from './solana-challenge-chain';
import { SolanaHaltLatchService } from './solana-halt-latch.service';
import { SolanaRailGate } from './solana-rail-gate';
import {
  SOLANA_RAIL_ENV,
  SOLANA_RPC_FACTORY,
  SolanaRailStatusService,
} from './solana-rail-status.service';
import { SolanaRailModule } from './solana-rail.module';
import { createSolanaRpcClient } from './solana-rpc.client';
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
   * #2988 and #2990: one read RPC factory (the status check, the challenge
   * reads and the watcher), exported with the environment and the challenge
   * reader for WithdrawModule. The watcher itself lives in WithdrawModule
   * with the other loops (solana-loops.module.spec.ts).
   */
  it('provides one read RPC factory and exports it with the env and the challenge reader', () => {
    const providers = metadata(
      MODULE_METADATA.PROVIDERS,
      SolanaRailModule,
    ) as Provider[];
    const byToken = (token: unknown) =>
      providers.filter((p) => providerToken(p) === token) as unknown as Record<
        string,
        unknown
      >[];
    expect(byToken(SOLANA_RPC_FACTORY)).toHaveLength(1);
    expect(byToken(SOLANA_RPC_FACTORY)[0].useValue).toBe(createSolanaRpcClient);
    expect(metadata(MODULE_METADATA.EXPORTS, SolanaRailModule)).toEqual(
      expect.arrayContaining([
        SolanaChallengeChainReader,
        SOLANA_RAIL_ENV,
        SOLANA_RPC_FACTORY,
      ]),
    );
    const tokens = providers.map(providerToken);
    expect(new Set(tokens).size).toBe(tokens.length);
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

  it('resolves and boots with no SOLANA_* env: rail=off, no RPC client, no database read', async () => {
    const log = jest.spyOn(Logger, 'log').mockImplementation(() => undefined);
    const rpcFactory = jest.fn();
    const model = {
      findOne: jest.fn(),
      updateOne: jest.fn(),
      findOneAndUpdate: jest.fn(),
    };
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
        { provide: OpsAlertService, useValue: { dispatch: jest.fn() } },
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

    expect(rpcFactory).not.toHaveBeenCalled();
    expect(model.findOne).not.toHaveBeenCalled();
    expect(model.updateOne).not.toHaveBeenCalled();
    await moduleRef.close();
  });
});
