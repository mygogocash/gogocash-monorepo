import { GUARDS_METADATA } from '@nestjs/common/constants';
import { LegalDocumentAdminController } from './legal-document-admin.controller';
import { LegalDocumentController } from './legal-document.controller';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TermsAcceptanceGuard } from './terms-acceptance.guard';
import { PERMISSIONS_KEY } from 'src/admin/permissions.decorator';
import { ROLES_KEY } from 'src/admin/roles.decorator';
import { TERMS_DECISION_RATE_LIMIT } from './terms-decision-rate-limit';

describe('legal document route security contract', () => {
  it('keeps public content reads anonymous', () => {
    expect(
      Reflect.getMetadata(
        GUARDS_METADATA,
        LegalDocumentController.prototype.list,
      ),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(
        GUARDS_METADATA,
        LegalDocumentController.prototype.current,
      ),
    ).toBeUndefined();
  });

  it('protects acceptance status with Firebase auth before Terms guard', () => {
    expect(
      Reflect.getMetadata(
        GUARDS_METADATA,
        LegalDocumentController.prototype.acceptanceStatus,
      ),
    ).toEqual([FirebaseAuthGuard, TermsAcceptanceGuard]);
  });

  it('shares one authenticated write budget across accept and decline', () => {
    for (const handler of [
      LegalDocumentController.prototype.accept,
      LegalDocumentController.prototype.decline,
    ]) {
      expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
        FirebaseAuthGuard,
        TermsAcceptanceGuard,
        RateLimitGuard,
      ]);
      expect(Reflect.getMetadata(RATE_LIMIT_KEY, handler)).toEqual(
        TERMS_DECISION_RATE_LIMIT,
      );
    }
    expect(TERMS_DECISION_RATE_LIMIT).toEqual({
      windowMs: 60 * 60_000,
      max: 30,
      key: 'legal:terms-decision-write',
      authenticatedPrincipal: { maxPerClient: 300 },
    });
  });

  it('protects the full admin surface with auth and RBAC', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, LegalDocumentAdminController),
    ).toEqual([AuthAdminGuard, RolesGuard]);
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        LegalDocumentAdminController.prototype.list,
      ),
    ).toEqual(['support']);
  });

  it('requires legal:manage on draft writes and legal:publish on publish-path writes', () => {
    for (const method of [
      'create',
      'createNextDraft',
      'updateDraft',
    ] as const) {
      expect(
        Reflect.getMetadata(
          PERMISSIONS_KEY,
          LegalDocumentAdminController.prototype[method],
        ),
      ).toEqual(['legal:manage']);
    }
    for (const method of ['publish', 'cancel', 'archive'] as const) {
      expect(
        Reflect.getMetadata(
          PERMISSIONS_KEY,
          LegalDocumentAdminController.prototype[method],
        ),
      ).toEqual(['legal:publish']);
    }
    expect(
      Reflect.getMetadata(
        PERMISSIONS_KEY,
        LegalDocumentAdminController.prototype.list,
      ),
    ).toBeUndefined();
  });

  it('keeps publish, cancel and archive for Super Admin only (#4370)', () => {
    for (const method of ['publish', 'cancel', 'archive'] as const) {
      expect(
        Reflect.getMetadata(
          ROLES_KEY,
          LegalDocumentAdminController.prototype[method],
        ),
      ).toEqual(['superadmin']);
    }
  });

  it('keeps the legal readiness probe anonymous so a cold stack stays diagnosable', () => {
    expect(
      Reflect.getMetadata(
        GUARDS_METADATA,
        LegalDocumentController.prototype.readiness,
      ),
    ).toBeUndefined();
  });

  it('blocks a country team from drafting worldwide legal documents', async () => {
    const service = {
      createDocument: jest.fn(),
    };
    const controller = new LegalDocumentAdminController(
      service as never,
      {
        resolveFromRequest: jest.fn().mockResolvedValue({
          scope: { kind: 'country', countryCodes: ['TH'] },
          countrySet: ['TH'],
        }),
      } as never,
    );

    await expect(
      controller.create({ slug: 'terms-of-service' } as never, {} as never),
    ).rejects.toThrow('Country teams cannot change worldwide brand settings.');
    expect(service.createDocument).not.toHaveBeenCalled();
  });

  it('returns the readiness payload when both legal baselines are effective', async () => {
    const readiness = {
      ready: true,
      terms_effective: true,
      privacy_present: true,
      blockers: [],
    };
    const service = {
      availabilityReadiness: jest.fn().mockResolvedValue(readiness),
    };
    const controller = new LegalDocumentController(service as never);

    await expect(controller.readiness()).resolves.toEqual(readiness);
  });

  it('fails the readiness probe with an operator-actionable 503 body', async () => {
    const service = {
      availabilityReadiness: jest.fn().mockResolvedValue({
        ready: false,
        terms_effective: false,
        privacy_present: true,
        blockers: ['LEGAL_TERMS_NOT_PUBLISHED'],
      }),
    };
    const controller = new LegalDocumentController(service as never);

    await expect(controller.readiness()).rejects.toMatchObject({
      status: 503,
      response: {
        statusCode: 503,
        code: 'LEGAL_UNAVAILABLE',
        ready: false,
        blockers: ['LEGAL_TERMS_NOT_PUBLISHED'],
      },
    });
  });

  it('caches versioned content immutably while current remains revalidated', async () => {
    const service = {
      getVersion: jest.fn().mockResolvedValue({ contentSha256: 'abc' }),
      getCurrent: jest.fn().mockResolvedValue({ contentSha256: 'def' }),
      getCurrentForMarket: jest
        .fn()
        .mockResolvedValue({ contentSha256: 'def' }),
    };
    const response = { setHeader: jest.fn() };
    const controller = new LegalDocumentController(service as never);

    await controller.version('terms-of-service', '2.2', response as never);
    expect(response.setHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'public, max-age=31536000, immutable',
    );

    response.setHeader.mockClear();
    await controller.current('terms-of-service', response as never);
    expect(response.setHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'public, max-age=0, s-maxage=60, must-revalidate',
    );
  });
});
