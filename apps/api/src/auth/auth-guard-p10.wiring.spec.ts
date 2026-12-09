import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { Module } from '@nestjs/common';
import {
  GLOBAL_MODULE_METADATA,
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import type { Pool } from 'pg';

import { AppModule } from 'src/app.module';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { TelegramBotModule } from 'src/telegram-bot/telegram-bot.module';
import { TelegramBotService } from 'src/telegram-bot/telegram-bot.service';
import {
  MongoTelegramMemberAdapter,
  TELEGRAM_MEMBER_PORT_PROVIDER,
} from 'src/telegram-bot/telegram-member.mongo.adapter';
import { TelegramMemberPort } from 'src/telegram-bot/telegram-member.port';
import { User } from 'src/user/schemas/user.schema';

import { FirebaseAuthGuard } from './firebase-auth.guard';
import {
  MEMBER_GUARD_ACCOUNTS_PORT_PROVIDER,
  MongoMemberGuardAccountsAdapter,
} from './member-guard-accounts.mongo.adapter';
import { MemberGuardAccountsModule } from './member-guard-accounts.module';
import { MemberGuardAccountsPort } from './member-guard-accounts.port';
import { PostgresMemberGuardAccountsAdapter } from './member-guard-accounts.postgres.adapter';
import { OptionalFirebaseAuthGuard } from './optional-firebase-auth.guard';
import { FakeUserLoginModel } from './testing/fake-user-login-model';

/**
 * #6399 Part 10: the member guard's port and the Telegram login's port are
 * wired as production wires them. The guard takes the port, required, and no
 * model; a global module provides the port once, so a module that lists the
 * guard and imports nothing new still gets it; `AppModule` imports that
 * module. The Telegram service takes its own port, which `TelegramBotModule`
 * provides, and no model.
 */
const SRC = path.join(__dirname, '..');
const importsOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod) as unknown[]) ?? [];
const declaredDeps = (target: object) =>
  (
    (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) ?? []) as Array<{
      index: number;
      param: unknown;
    }>
  ).map((entry) => [entry.index, entry.param]);

/** A module that lists both member guards, as production modules do. */
@Module({
  imports: [JwtModule.register({})],
  providers: [FirebaseAuthGuard, OptionalFirebaseAuthGuard],
})
class ListsTheGuardModule {}

describe("the member guard's and the Telegram login's port wiring (#6399 Part 10)", () => {
  it('gives the guard the port, required, and no model', () => {
    expect(Reflect.getMetadata('design:paramtypes', FirebaseAuthGuard)).toEqual(
      [MemberGuardAccountsPort, JwtService],
    );
    expect(declaredDeps(FirebaseAuthGuard)).toEqual([]);
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, FirebaseAuthGuard) ?? [],
    ).toEqual([]);
  });

  it('refuses to build the guard without the port', async () => {
    const boot = Test.createTestingModule({ providers: [FirebaseAuthGuard] })
      .useMocker((token) =>
        token === MemberGuardAccountsPort ? undefined : {},
      )
      .compile();
    await expect(boot).rejects.toThrow(MemberGuardAccountsPort.name);
  });

  it('gives the Telegram service its port in the model slot, and no model', () => {
    expect(
      Reflect.getMetadata('design:paramtypes', TelegramBotService)[1],
    ).toBe(TelegramMemberPort);
    const tokens = declaredDeps(TelegramBotService).map(([, param]) => param);
    expect(tokens).not.toContain(getModelToken(User.name));
    expect(tokens.filter((token) => String(token).endsWith('Model'))).toEqual(
      [],
    );
  });

  it('injects the User model into both adapters', () => {
    expect(declaredDeps(MongoMemberGuardAccountsAdapter)).toEqual([
      [0, getModelToken(User.name)],
    ]);
    expect(declaredDeps(MongoTelegramMemberAdapter)).toEqual([
      [0, getModelToken(User.name)],
    ]);
  });

  it('provides the guard port from a global module that only exports it, and AppModule imports that module', () => {
    expect(
      Reflect.getMetadata(GLOBAL_MODULE_METADATA, MemberGuardAccountsModule),
    ).toBe(true);
    expect(
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, MemberGuardAccountsModule),
    ).toEqual([MEMBER_GUARD_ACCOUNTS_PORT_PROVIDER]);
    expect(
      Reflect.getMetadata(MODULE_METADATA.EXPORTS, MemberGuardAccountsModule),
    ).toEqual([MemberGuardAccountsPort]);
    expect(importsOf(MemberGuardAccountsModule)).toContain(DataAccessModule);
    expect(importsOf(AppModule)).toContain(MemberGuardAccountsModule);
  });

  it('provides the Telegram port from TelegramBotModule, and does not export it', () => {
    expect(
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, TelegramBotModule),
    ).toContain(TELEGRAM_MEMBER_PORT_PROVIDER);
    expect(
      Reflect.getMetadata(MODULE_METADATA.EXPORTS, TelegramBotModule),
    ).toEqual([TelegramBotService]);
  });

  it('provides each port once: no other module lists its provider or imports the guard module', () => {
    const modules = (readdirSync(SRC, { recursive: true }) as string[])
      .filter((file) => file.endsWith('.module.ts'))
      .map((file) => file.split(path.sep).join('/'));
    const naming = (text: string) =>
      modules
        .filter((file) =>
          readFileSync(path.join(SRC, file), 'utf8').includes(text),
        )
        .sort();
    expect(naming('MEMBER_GUARD_ACCOUNTS_PORT_PROVIDER')).toEqual([
      'auth/member-guard-accounts.module.ts',
    ]);
    expect(naming('import { MemberGuardAccountsModule }')).toEqual([
      'app.module.ts',
    ]);
    expect(naming('TELEGRAM_MEMBER_PORT_PROVIDER')).toEqual([
      'telegram-bot/telegram-bot.module.ts',
    ]);
  });

  it('gives a module that lists the guards, and imports nothing new, the global adapter, which reads users on every call', async () => {
    const users = new FakeUserLoginModel();
    const hex = '639910d00000000000000001';
    users.rows.push({ _id: new Types.ObjectId(hex), session_version: 3 });
    const moduleRef = await Test.createTestingModule({
      imports: [MemberGuardAccountsModule, ListsTheGuardModule],
    })
      .overrideProvider(getModelToken(User.name))
      .useValue(users)
      .compile();
    const guard = moduleRef.get(FirebaseAuthGuard, { strict: false });
    const port = (guard as unknown as { accounts: unknown }).accounts;
    expect(port).toBeInstanceOf(MongoMemberGuardAccountsAdapter);
    expect(port).toBe(
      moduleRef.get(MemberGuardAccountsPort, { strict: false }),
    );
    const optional = moduleRef.get(OptionalFirebaseAuthGuard, {
      strict: false,
    });
    expect(
      (optional as unknown as { firebaseAuthGuard: unknown }).firebaseAuthGuard,
    ).toBe(guard);

    await expect(
      (port as MemberGuardAccountsPort).readSessionState(hex),
    ).resolves.toEqual({ _id: new Types.ObjectId(hex), session_version: 3 });
    users.rows.length = 0;
    await expect(
      (port as MemberGuardAccountsPort).readSessionState(hex),
    ).resolves.toBeNull();
  });

  it('builds the Telegram adapter from its provider over the User model', async () => {
    const users = new FakeUserLoginModel();
    const moduleRef = await Test.createTestingModule({
      providers: [
        TELEGRAM_MEMBER_PORT_PROVIDER,
        { provide: getModelToken(User.name), useValue: users },
      ],
    }).compile();
    const port = moduleRef.get(TelegramMemberPort);
    expect(port).toBeInstanceOf(MongoTelegramMemberAdapter);
    expect((port as unknown as { userModel: unknown }).userModel).toBe(users);
  });

  it('switches MemberGuardAccountsPort between Mongo and Postgres via DATA_STORE and fails closed without POSTGRES_POOL', async () => {
    const previousStore = process.env.DATA_STORE;
    const previousUrl = process.env.POSTGRES_URL;
    try {
      delete process.env.DATA_STORE;
      delete process.env.POSTGRES_URL;
      const mongoRef = await Test.createTestingModule({
        providers: [
          MEMBER_GUARD_ACCOUNTS_PORT_PROVIDER,
          { provide: getModelToken(User.name), useValue: {} },
        ],
      }).compile();
      expect(mongoRef.get(MemberGuardAccountsPort)).toBeInstanceOf(
        MongoMemberGuardAccountsAdapter,
      );

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = [
        'postgresql://test_user',
        ':test_password',
        '@localhost:5432/test_db?sslmode=require',
      ].join('');
      const pgRef = await Test.createTestingModule({
        providers: [
          MEMBER_GUARD_ACCOUNTS_PORT_PROVIDER,
          {
            provide: POSTGRES_POOL,
            useValue: { query: jest.fn() } as unknown as Pool,
          },
        ],
      }).compile();
      expect(pgRef.get(MemberGuardAccountsPort)).toBeInstanceOf(
        PostgresMemberGuardAccountsAdapter,
      );

      await expect(
        Test.createTestingModule({
          providers: [MEMBER_GUARD_ACCOUNTS_PORT_PROVIDER],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (previousStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = previousStore;
      if (previousUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = previousUrl;
    }
  });

  /**
   * Both files are on the data-access layer's lint list, so a model injected
   * into either again fails `lint:ci`. Read as the stage-1 audit reads the
   * list.
   */
  it("lists the guard's file and the Telegram folder on the data-access layer's lint list, and neither reaches a store itself", () => {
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
    expect(entries).toEqual(
      expect.arrayContaining(['auth/firebase-auth.guard.ts', 'telegram-bot']),
    );
    for (const file of [
      'auth/firebase-auth.guard.ts',
      'telegram-bot/telegram-bot.service.ts',
    ]) {
      expect(readFileSync(path.join(SRC, file), 'utf8')).not.toMatch(
        /InjectConnection|InjectModel|getConnectionToken|getModelToken|\.collection\(/,
      );
    }
  });
});
