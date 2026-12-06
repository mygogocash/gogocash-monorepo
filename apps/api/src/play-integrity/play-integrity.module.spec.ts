import {
  CanActivate,
  Controller,
  ExecutionContext,
  Global,
  INestApplication,
  Logger,
  Module,
  Post,
  UseGuards,
} from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';
import { LegalDocumentService } from 'src/legal-documents/legal-document.service';
import { PdpaModule } from 'src/pdpa/pdpa.module';
import { UserModule } from 'src/user/user.module';
import { User } from 'src/user/schemas/user.schema';
import { WithdrawModule } from 'src/withdraw/withdraw.module';

import { PlayIntegrityAction } from './play-integrity-action.decorator';
import { PlayIntegrityChallengeService } from './play-integrity-challenge.service';
import { PlayIntegrityDecoder } from './play-integrity-decoder';
import { PlayIntegrityMemberDataService } from './play-integrity-member-data.service';
import { PlayIntegrityModule } from './play-integrity.module';
import { PlayIntegrityGuard } from './play-integrity.guard';
import { PlayIntegrityVerdictRecorder } from './play-integrity-verdict-recorder';
import { PlayIntegrityChallenge } from './schemas/play-integrity-challenge.schema';
import { PlayIntegrityVerdict } from './schemas/play-integrity-verdict.schema';

/**
 * The route inventory boots AppModule with `preview: true`, which never builds
 * a provider — so nothing else proves the guard's dependencies resolve at a
 * real boot. This does, from a CONSUMER module the way WithdrawModule uses it.
 */
const MEMBER = '64b000000000000000000001';

/** Stands in for FirebaseAuthGuard: the member is known before the check. */
class SignedInStandIn implements CanActivate {
  canActivate(context: ExecutionContext) {
    context.switchToHttp().getRequest().user = { sub: MEMBER };
    return true;
  }
}

@Controller('pi-consumer')
class ConsumerController {
  @Post()
  @UseGuards(SignedInStandIn, PlayIntegrityGuard)
  @PlayIntegrityAction('withdraw.create')
  create() {
    return { ok: true };
  }
}

/**
 * At boot, LegalDocumentModule is @Global and exports LegalDocumentService for
 * the challenge route's TermsAcceptanceGuard (the same as for every customer
 * controller). This stands in for exactly that, and nothing else.
 */
@Global()
@Module({
  providers: [{ provide: LegalDocumentService, useValue: {} }],
  exports: [LegalDocumentService],
})
class GlobalLegalDocumentStandIn {}

describe('PlayIntegrityModule wiring', () => {
  const ENV_KEYS = [
    'PLAY_INTEGRITY_MODE',
    'PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON',
  ] as const;
  const saved: Record<string, string | undefined> = {};
  const verdictCreate = jest.fn().mockResolvedValue({});
  let app: INestApplication | undefined;
  let logSpies: jest.SpyInstance[];

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    verdictCreate.mockClear();
    logSpies = (['log', 'warn', 'error'] as const).map((level) =>
      jest.spyOn(Logger.prototype, level).mockImplementation(() => {}),
    );
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    for (const spy of logSpies) spy.mockRestore();
  });

  async function compile(imports: unknown[], controllers: unknown[] = []) {
    return Test.createTestingModule({
      imports: [
        GlobalLegalDocumentStandIn,
        MemberGuardAccountsModule,
        ...imports,
      ] as never[],
      controllers: controllers as never[],
    })
      .overrideProvider(getModelToken(PlayIntegrityChallenge.name))
      .useValue({})
      .overrideProvider(getModelToken(PlayIntegrityVerdict.name))
      .useValue({ create: verdictCreate })
      .overrideProvider(getModelToken(User.name))
      .useValue({})
      .compile();
  }

  it('builds with no service-account key, and exports what consumers inject', async () => {
    const moduleRef = await compile([PlayIntegrityModule]);
    for (const token of [
      PlayIntegrityGuard,
      PlayIntegrityChallengeService,
      PlayIntegrityDecoder,
      PlayIntegrityVerdictRecorder,
      PlayIntegrityMemberDataService,
    ]) {
      expect(moduleRef.get(token)).toBeInstanceOf(token);
    }
    expect(moduleRef.get(PlayIntegrityDecoder).isConfigured()).toBe(false);
  });

  it('resolves the guard on a consumer controller, and runs it', async () => {
    const moduleRef = await compile(
      [PlayIntegrityModule],
      [ConsumerController],
    );
    app = moduleRef.createNestApplication();
    await app.init();

    // Off (the default): allowed, nothing recorded.
    await request(app.getHttpServer()).post('/pi-consumer').expect(201);
    expect(verdictCreate).not.toHaveBeenCalled();

    // Shadow: the real guard, recorder and model run; a tokenless request is
    // still allowed and leaves a `missing` row.
    process.env.PLAY_INTEGRITY_MODE = 'shadow';
    await request(app.getHttpServer()).post('/pi-consumer').expect(201);
    // The guard records fire-and-forget; let the write settle.
    await new Promise((resolve) => setImmediate(resolve));
    expect(verdictCreate).toHaveBeenCalledTimes(1);
    expect(verdictCreate.mock.calls[0][0]).toMatchObject({
      action: 'withdraw.create',
      mode: 'shadow',
      outcome: 'missing',
      blocked: false,
    });
  });

  it.each([
    ['WithdrawModule (the guarded money routes)', WithdrawModule],
    ['UserModule (account erasure)', UserModule],
    ['PdpaModule (PDPA export)', PdpaModule],
  ])(
    '%s imports PlayIntegrityModule — its @Optional injection would otherwise skip silently',
    (_label, moduleClass) => {
      const imports = (Reflect.getMetadata(
        MODULE_METADATA.IMPORTS,
        moduleClass,
      ) ?? []) as unknown[];
      expect(imports).toContain(PlayIntegrityModule);
    },
  );
});
