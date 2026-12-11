import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import type { FactoryProvider } from '@nestjs/common';
import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { AuthModule } from './auth.module';
import { AuthService } from './auth.service';
import { MongoMobileAuthHandoffAdapter } from './mobile-auth-handoff.mongo.adapter';
import { MobileAuthHandoffPort } from './mobile-auth-handoff.port';
import { PostgresMobileAuthHandoffAdapter } from './mobile-auth-handoff.postgres.adapter';
import { MobileAuthHandoff } from './schemas/mobile-auth-handoff.schema';
import { SiweNonce } from './schemas/siwe-nonce.schema';
import { TelegramAuthReplay } from './schemas/telegram-auth-replay.schema';
import { MongoSiweNonceAdapter } from './siwe-nonce.mongo.adapter';
import { SiweNoncePort } from './siwe-nonce.port';
import { PostgresSiweNonceAdapter } from './siwe-nonce.postgres.adapter';
import { MongoTelegramAuthReplayAdapter } from './telegram-auth-replay.mongo.adapter';
import { TelegramAuthReplayPort } from './telegram-auth-replay.port';
import { PostgresTelegramAuthReplayAdapter } from './telegram-auth-replay.postgres.adapter';

function findFactoryProvider(
  providers: unknown[],
  token: unknown,
): FactoryProvider {
  const found = providers.find(
    (entry): entry is FactoryProvider =>
      typeof entry === 'object' &&
      entry !== null &&
      'provide' in entry &&
      entry.provide === token &&
      'useFactory' in entry,
  );
  if (!found) {
    throw new Error(`FactoryProvider missing for ${String(token)}`);
  }
  return found;
}

/**
 * #6399 Part 11: `AuthService` takes its three single-use stores as ports
 * and no model; `AuthModule` provides each port once, and only the three
 * adapters inject the models.
 */
const SRC = path.join(__dirname, '..');
const declaredDeps = (target: object) =>
  (
    (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) ?? []) as Array<{
      index: number;
      param: unknown;
    }>
  ).map((entry) => [entry.index, entry.param]);

describe("the sign-in service's single-use store wiring (#6399 Part 11)", () => {
  it('gives AuthService the three ports in slots 3 to 5, and no model', () => {
    const types = Reflect.getMetadata('design:paramtypes', AuthService);
    expect(types.slice(3, 6)).toEqual([
      SiweNoncePort,
      TelegramAuthReplayPort,
      MobileAuthHandoffPort,
    ]);
    expect(declaredDeps(AuthService)).toEqual([]);
  });

  it('injects each model into its own adapter', () => {
    expect(declaredDeps(MongoSiweNonceAdapter)).toEqual([
      [0, getModelToken(SiweNonce.name)],
    ]);
    expect(declaredDeps(MongoTelegramAuthReplayAdapter)).toEqual([
      [0, getModelToken(TelegramAuthReplay.name)],
    ]);
    expect(declaredDeps(MongoMobileAuthHandoffAdapter)).toEqual([
      [0, getModelToken(MobileAuthHandoff.name)],
    ]);
  });

  it('provides the three ports in AuthModule via createStorePortProvider, beside AuthService', () => {
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      AuthModule,
    ) as unknown[];
    expect(imports).toContain(DataAccessModule);
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AuthModule,
    ) as unknown[];
    expect(providers).toEqual(
      expect.arrayContaining([
        AuthService,
        MongoSiweNonceAdapter,
        MongoTelegramAuthReplayAdapter,
        MongoMobileAuthHandoffAdapter,
      ]),
    );
    expect(findFactoryProvider(providers, SiweNoncePort)).toBeDefined();
    expect(
      findFactoryProvider(providers, TelegramAuthReplayPort),
    ).toBeDefined();
    expect(findFactoryProvider(providers, MobileAuthHandoffPort)).toBeDefined();
  });

  it('provides each port once: no other module wires its provider', () => {
    const modules = (readdirSync(SRC, { recursive: true }) as string[])
      .filter((file) => file.endsWith('.module.ts'))
      .map((file) => file.split(path.sep).join('/'));
    for (const name of [
      'SiweNoncePort',
      'TelegramAuthReplayPort',
      'MobileAuthHandoffPort',
    ]) {
      expect(
        modules.filter((file) =>
          readFileSync(path.join(SRC, file), 'utf8').includes(name),
        ),
      ).toEqual(['auth/auth.module.ts']);
    }
  });

  describe('DATA_STORE=postgres', () => {
    const prevDataStore = process.env.DATA_STORE;
    const prevPostgresUrl = process.env.POSTGRES_URL;

    beforeEach(() => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = [
        'postgresql://test_user',
        ':test_password',
        '@db.example.test:5432/gogocash?sslmode=verify-full',
      ].join('');
    });

    afterEach(() => {
      if (prevDataStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = prevDataStore;
      if (prevPostgresUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = prevPostgresUrl;
    });

    it('resolves the three ports to Postgres adapters when POSTGRES_POOL is provided and fails closed when missing', async () => {
      const providers = Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        AuthModule,
      ) as unknown[];
      const fakePool = { query: jest.fn(), connect: jest.fn(), end: jest.fn() };
      const commonModelOverrides = [
        { provide: getModelToken(SiweNonce.name), useValue: {} },
        { provide: getModelToken(TelegramAuthReplay.name), useValue: {} },
        { provide: getModelToken(MobileAuthHandoff.name), useValue: {} },
        MongoSiweNonceAdapter,
        MongoTelegramAuthReplayAdapter,
        MongoMobileAuthHandoffAdapter,
        findFactoryProvider(providers, SiweNoncePort),
        findFactoryProvider(providers, TelegramAuthReplayPort),
        findFactoryProvider(providers, MobileAuthHandoffPort),
      ];

      const pgRef = await Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: fakePool },
          ...commonModelOverrides,
        ],
      }).compile();
      try {
        expect(pgRef.get(SiweNoncePort)).toBeInstanceOf(
          PostgresSiweNonceAdapter,
        );
        expect(pgRef.get(TelegramAuthReplayPort)).toBeInstanceOf(
          PostgresTelegramAuthReplayAdapter,
        );
        expect(pgRef.get(MobileAuthHandoffPort)).toBeInstanceOf(
          PostgresMobileAuthHandoffAdapter,
        );
      } finally {
        await pgRef.close();
      }

      for (const [port, mongoAdapter] of [
        [SiweNoncePort, MongoSiweNonceAdapter],
        [TelegramAuthReplayPort, MongoTelegramAuthReplayAdapter],
        [MobileAuthHandoffPort, MongoMobileAuthHandoffAdapter],
      ] as const) {
        await expect(
          Test.createTestingModule({
            providers: [
              { provide: POSTGRES_POOL, useValue: null },
              { provide: getModelToken(SiweNonce.name), useValue: {} },
              { provide: getModelToken(TelegramAuthReplay.name), useValue: {} },
              { provide: getModelToken(MobileAuthHandoff.name), useValue: {} },
              mongoAdapter,
              findFactoryProvider(providers, port),
            ],
          }).compile(),
        ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
      }
    });
  });

  /** Read as the stage-1 audit reads the list. */
  it('lists the service file on the lint list, and it reaches no store itself', () => {
    const lint = readFileSync(
      path.join(SRC, '../../../scripts/lint-model-injection.mjs'),
      'utf8',
    );
    const list =
      /MODULES_BEHIND_THE_LAYER\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(
        lint,
      )?.[1] ?? '';
    const entries = [
      ...list.replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g),
    ].map((match) => match[1]);
    expect(entries).toContain('auth/auth.service.ts');
    expect(
      readFileSync(path.join(SRC, 'auth/auth.service.ts'), 'utf8'),
    ).not.toMatch(
      /InjectConnection|InjectModel|getConnectionToken|getModelToken|\.collection\(/,
    );
  });
});
