import { Global, Module } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { AdminModule } from 'src/admin/admin.module';
import { AffiliateModule } from 'src/affiliate/affiliate.module';
import { BrandModule } from 'src/brand/brand.module';
import { EmailService } from 'src/email/email.service';

import { ProgrammeRulesController } from './programme-rules.controller';
import { ProgrammeRulesModule } from './programme-rules.module';
import { ProgrammeRulesService } from './programme-rules.service';
import { ProgrammeRulesRecord } from './schemas/programme-rules-record.schema';

/** The Mongo connection the app's `MongooseModule.forRoot` makes global. */
@Global()
@Module({
  providers: [{ provide: getConnectionToken(), useValue: {} }],
  exports: [getConnectionToken()],
})
class FakeConnectionModule {}

const importsOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod) as unknown[]) ?? [];

/** Every model the module graph registers, stubbed: no database is opened. */
function modelTokens(): string[] {
  const names = new Set<string>();
  const visit = (mod: unknown, seen: Set<unknown>) => {
    if (!mod || seen.has(mod)) return;
    seen.add(mod);
    for (const entry of importsOf(mod)) {
      const dynamic = entry as {
        module?: unknown;
        providers?: Array<{ provide?: unknown }>;
      };
      for (const provider of dynamic.providers ?? []) {
        if (typeof provider.provide === 'string') names.add(provider.provide);
      }
      visit(dynamic.module ?? entry, seen);
    }
  };
  visit(ProgrammeRulesModule, new Set());
  return [...names].filter((name) => name.endsWith('Model'));
}

describe('ProgrammeRulesModule wiring (#3130 slice D)', () => {
  it('resolves the service and the admin controller', async () => {
    let builder = Test.createTestingModule({
      imports: [FakeConnectionModule, ProgrammeRulesModule],
    })
      .overrideProvider(EmailService)
      .useValue({ sendEmail: jest.fn() });
    for (const token of modelTokens()) {
      builder = builder.overrideProvider(token).useValue({});
    }
    const moduleRef = await builder.compile();

    expect(moduleRef.get(ProgrammeRulesService)).toBeInstanceOf(
      ProgrammeRulesService,
    );
    expect(moduleRef.get(ProgrammeRulesController)).toBeInstanceOf(
      ProgrammeRulesController,
    );
    expect(modelTokens()).toContain(getModelToken(ProgrammeRulesRecord.name));
  });

  it('is imported by the go-live entry points and the partner sync seam', () => {
    for (const mod of [AdminModule, BrandModule, AffiliateModule]) {
      expect(importsOf(mod)).toContain(ProgrammeRulesModule);
    }
  });
});
