import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';

import { AuthModule } from './auth.module';
import { AuthService } from './auth.service';
import {
  MOBILE_AUTH_HANDOFF_PORT_PROVIDER,
  MongoMobileAuthHandoffAdapter,
} from './mobile-auth-handoff.mongo.adapter';
import { MobileAuthHandoffPort } from './mobile-auth-handoff.port';
import { MobileAuthHandoff } from './schemas/mobile-auth-handoff.schema';
import { SiweNonce } from './schemas/siwe-nonce.schema';
import { TelegramAuthReplay } from './schemas/telegram-auth-replay.schema';
import {
  MongoSiweNonceAdapter,
  SIWE_NONCE_PORT_PROVIDER,
} from './siwe-nonce.mongo.adapter';
import { SiweNoncePort } from './siwe-nonce.port';
import {
  MongoTelegramAuthReplayAdapter,
  TELEGRAM_AUTH_REPLAY_PORT_PROVIDER,
} from './telegram-auth-replay.mongo.adapter';
import { TelegramAuthReplayPort } from './telegram-auth-replay.port';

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

  it('provides the three ports in AuthModule, beside AuthService', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AuthModule,
    ) as unknown[];
    expect(providers).toEqual(
      expect.arrayContaining([
        AuthService,
        SIWE_NONCE_PORT_PROVIDER,
        TELEGRAM_AUTH_REPLAY_PORT_PROVIDER,
        MOBILE_AUTH_HANDOFF_PORT_PROVIDER,
      ]),
    );
  });

  it('provides each port once: no other module lists its provider', () => {
    const modules = (readdirSync(SRC, { recursive: true }) as string[])
      .filter((file) => file.endsWith('.module.ts'))
      .map((file) => file.split(path.sep).join('/'));
    for (const name of [
      'SIWE_NONCE_PORT_PROVIDER',
      'TELEGRAM_AUTH_REPLAY_PORT_PROVIDER',
      'MOBILE_AUTH_HANDOFF_PORT_PROVIDER',
    ]) {
      expect(
        modules.filter((file) =>
          readFileSync(path.join(SRC, file), 'utf8').includes(name),
        ),
      ).toEqual(['auth/auth.module.ts']);
    }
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
