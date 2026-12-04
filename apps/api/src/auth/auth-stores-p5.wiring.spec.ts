import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { Module } from '@nestjs/common';
import {
  GLOBAL_MODULE_METADATA,
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { AppModule } from 'src/app.module';

import { AuthModule } from './auth.module';
import {
  EMAIL_OTP_PORT_PROVIDER,
  MongoEmailOtpAdapter,
} from './email-otp.mongo.adapter';
import { EmailOtpPort } from './email-otp.port';
import { OtpService } from './otp.service';
import { ReauthProofDataModule } from './reauth-proof-data.module';
import {
  MongoReauthProofAdapter,
  REAUTH_PROOF_PORT_PROVIDER,
} from './reauth-proof.mongo.adapter';
import { ReauthProofPort } from './reauth-proof.port';
import { ReauthProofService } from './reauth-proof.service';
import { EmailOtpVerification } from './schemas/email-otp.schema';
import { ReauthProof } from './schemas/reauth-proof.schema';

/**
 * #6399 Part 5: the email OTP and re-authentication proof ports are wired as
 * production wires them. Each service takes its port, required, and no
 * model; each adapter takes its model. `AuthModule` provides the OTP port.
 * A global module provides the proof port once, so the founder-locked
 * `WithdrawModule`, which lists `ReauthProofService` and imports nothing new,
 * still gets it. `AppModule` imports that module.
 */
const SRC = path.join(__dirname, '..');
const metadata = (key: string, target: object): unknown[] =>
  (Reflect.getMetadata(key, target) as unknown[]) ?? [];
const declaredDeps = (target: object) =>
  (
    metadata(SELF_DECLARED_DEPS_METADATA, target) as Array<{
      index: number;
      param: unknown;
    }>
  ).map((entry) => [entry.index, entry.param]);

/** A module that lists the proof service, as `WithdrawModule` does. */
@Module({ providers: [ReauthProofService] })
class ListsTheProofServiceModule {}

describe("the auth stores' port wiring (#6399 Part 5)", () => {
  it.each([
    ['OtpService', OtpService, EmailOtpPort],
    ['ReauthProofService', ReauthProofService, ReauthProofPort],
  ] as const)(
    'gives %s its port, required, and no model',
    (_, service, port) => {
      expect(Reflect.getMetadata('design:paramtypes', service)).toEqual([port]);
      expect(declaredDeps(service)).toEqual([]);
      expect(metadata(OPTIONAL_DEPS_METADATA, service)).toEqual([]);
    },
  );

  it.each([
    ['MongoEmailOtpAdapter', MongoEmailOtpAdapter, EmailOtpVerification.name],
    ['MongoReauthProofAdapter', MongoReauthProofAdapter, ReauthProof.name],
  ] as const)('injects its model into %s', (_, adapter, model) => {
    expect(declaredDeps(adapter)).toEqual([[0, getModelToken(model)]]);
  });

  it('provides the OTP port in AuthModule, beside OtpService', () => {
    const providers = metadata(MODULE_METADATA.PROVIDERS, AuthModule);
    expect(providers).toContain(OtpService);
    expect(providers).toContain(EMAIL_OTP_PORT_PROVIDER);
    expect(EMAIL_OTP_PORT_PROVIDER).toEqual({
      provide: EmailOtpPort,
      useClass: MongoEmailOtpAdapter,
    });
  });

  it('provides the proof port from a global module that only exports it, and AppModule imports that module', () => {
    expect(
      Reflect.getMetadata(GLOBAL_MODULE_METADATA, ReauthProofDataModule),
    ).toBe(true);
    expect(metadata(MODULE_METADATA.PROVIDERS, ReauthProofDataModule)).toEqual([
      REAUTH_PROOF_PORT_PROVIDER,
    ]);
    expect(metadata(MODULE_METADATA.EXPORTS, ReauthProofDataModule)).toEqual([
      ReauthProofPort,
    ]);
    expect(REAUTH_PROOF_PORT_PROVIDER).toEqual({
      provide: ReauthProofPort,
      useClass: MongoReauthProofAdapter,
    });
    expect(metadata(MODULE_METADATA.IMPORTS, AppModule)).toContain(
      ReauthProofDataModule,
    );
  });

  it('provides each port once: no other module lists its provider, and only AppModule imports the proof module', () => {
    const modules = (readdirSync(SRC, { recursive: true }) as string[])
      .filter((file) => file.endsWith('.module.ts'))
      .map((file) => file.split(path.sep).join('/'));
    const naming = (text: string) =>
      modules
        .filter((file) =>
          readFileSync(path.join(SRC, file), 'utf8').includes(text),
        )
        .sort();
    expect(naming('EMAIL_OTP_PORT_PROVIDER')).toEqual(['auth/auth.module.ts']);
    expect(naming('REAUTH_PROOF_PORT_PROVIDER')).toEqual([
      'auth/reauth-proof-data.module.ts',
    ]);
    expect(naming('import { ReauthProofDataModule }')).toEqual([
      'app.module.ts',
    ]);
  });

  it('gives a module that lists the proof service, and imports nothing new, the global adapter', async () => {
    const model = { modelName: ReauthProof.name };
    const moduleRef = await Test.createTestingModule({
      imports: [ReauthProofDataModule, ListsTheProofServiceModule],
    })
      .overrideProvider(getModelToken(ReauthProof.name))
      .useValue(model)
      .compile();
    const service = moduleRef.get(ReauthProofService, { strict: false });
    const port = (service as unknown as { proofStore: unknown }).proofStore;
    expect(port).toBeInstanceOf(MongoReauthProofAdapter);
    expect(port).toBe(moduleRef.get(ReauthProofPort, { strict: false }));
    expect((port as unknown as { proofModel: unknown }).proofModel).toBe(model);
  });

  /**
   * Both services' files are on the data-access layer's lint list, so a model
   * injected into either again fails `lint:ci`. Read as the stage-1 audit
   * reads the list.
   */
  it("lists both services' files on the data-access layer's lint list, and neither file reaches a store itself", () => {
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
    for (const file of [
      'auth/otp.service.ts',
      'auth/reauth-proof.service.ts',
    ]) {
      expect(entries).toContain(file);
      expect(readFileSync(path.join(SRC, file), 'utf8')).not.toMatch(
        /InjectConnection|InjectModel|getConnectionToken|getModelToken|\.collection\(/,
      );
    }
  });
});
