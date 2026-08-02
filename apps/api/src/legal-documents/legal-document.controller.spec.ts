import { GUARDS_METADATA } from '@nestjs/common/constants';
import { LegalDocumentAdminController } from './legal-document-admin.controller';
import { LegalDocumentController } from './legal-document.controller';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { TermsAcceptanceGuard } from './terms-acceptance.guard';
import { ROLES_KEY } from 'src/admin/roles.decorator';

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

  it('protects acceptance endpoints with Firebase auth before Terms guard', () => {
    expect(
      Reflect.getMetadata(
        GUARDS_METADATA,
        LegalDocumentController.prototype.acceptanceStatus,
      ),
    ).toEqual([FirebaseAuthGuard, TermsAcceptanceGuard]);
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

  it('keeps the legal readiness probe anonymous so a cold stack stays diagnosable', () => {
    expect(
      Reflect.getMetadata(
        GUARDS_METADATA,
        LegalDocumentController.prototype.readiness,
      ),
    ).toBeUndefined();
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
