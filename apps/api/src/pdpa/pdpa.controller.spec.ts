import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { OptionalFirebaseAuthGuard } from 'src/auth/optional-firebase-auth.guard';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { PdpaController } from './pdpa.controller';
import { PdpaConsentService } from './pdpa-consent.service';
import { PdpaExportService } from './pdpa-export.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';

describe('PdpaController', () => {
  let app: INestApplication;
  const consentService = {
    recordConsent: jest.fn().mockResolvedValue({ recorded: true, id: 'c1' }),
  };
  const exportService = {
    requestDataExport: jest.fn(),
  };
  const allow = { canActivate: () => true };

  beforeEach(async () => {
    jest.clearAllMocks();
    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [PdpaController],
      providers: [
        { provide: PdpaConsentService, useValue: consentService },
        { provide: PdpaExportService, useValue: exportService },
      ],
    })
      .overrideGuard(RateLimitGuard)
      .useValue(allow)
      .overrideGuard(OptionalFirebaseAuthGuard)
      .useValue(allow)
      .overrideGuard(FirebaseAuthGuard)
      .useValue(allow)
      .overrideGuard(TermsAcceptanceGuard)
      .useValue(allow)
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app?.close();
  });

  it('POST /pdpa/consent > given no auth > then still records anonymously', async () => {
    const res = await request(app.getHttpServer())
      .post('/pdpa/consent')
      .send({
        consentId: 'install-abc',
        method: 'IN_APP_ONBOARDING',
        purposes: [{ purposeCode: 'product_analytics', granted: true }],
        locale: 'en',
      });

    expect(res.status).toBe(201);
    expect(consentService.recordConsent).toHaveBeenCalledWith(
      expect.objectContaining({ consentId: 'install-abc' }),
      undefined,
    );
  });

  it('POST /pdpa/consent > is guarded by OptionalFirebaseAuthGuard before RateLimitGuard', () => {
    const guards = Reflect.getMetadata(
      '__guards__',
      PdpaController.prototype.recordConsent,
    ) as Array<new (...args: never[]) => unknown>;
    expect(guards.map((g) => g.name)).toEqual([
      'OptionalFirebaseAuthGuard',
      'RateLimitGuard',
    ]);
  });
});
