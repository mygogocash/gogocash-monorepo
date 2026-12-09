import { UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';

import type { AdminActivityService } from '../activity/admin-activity.service';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import type { AdminScopeService } from '../scope/admin-scope.service';
import { AdminAccessRequestsController } from './admin-access-requests.controller';
import type { AdminAccessRequestsService } from './admin-access-requests.service';

describe('AdminAccessRequestsController', () => {
  function setup() {
    const service = {
      getMine: jest.fn(),
      submit: jest.fn(),
      list: jest.fn(),
      approve: jest.fn(),
      reject: jest.fn(),
    } as unknown as jest.Mocked<AdminAccessRequestsService>;
    const adminActivity = {
      appendRead: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<AdminActivityService>;
    const adminScope = {
      resolveFromRequest: jest.fn().mockResolvedValue(HQ_ACCESS),
    } as unknown as AdminScopeService;
    const controller = new AdminAccessRequestsController(
      service,
      adminActivity,
      adminScope,
    );
    const verifyWebAccessJwt = jest
      .fn()
      .mockResolvedValue({ email: 'teammate@gogocash.co' });
    controller.verifyWebAccessJwt = verifyWebAccessJwt;
    return {
      controller,
      service,
      adminActivity,
      verifyWebAccessJwt,
      adminScope,
    };
  }

  it('verifies Access JWT before calling getMine or submit', async () => {
    const { controller, service, verifyWebAccessJwt } = setup();
    service.getMine.mockResolvedValue({
      email: 'teammate@gogocash.co',
      whitelisted: false,
      request: null,
    });
    await controller.mine({ accessToken: 'jwt-1' });
    expect(verifyWebAccessJwt).toHaveBeenCalledWith('jwt-1');
    expect(service.getMine).toHaveBeenCalledWith('teammate@gogocash.co');

    verifyWebAccessJwt.mockRejectedValueOnce(
      new UnauthorizedException('bad access jwt'),
    );
    await expect(
      controller.submit({
        accessToken: 'bad-jwt',
        purpose: 'Manage campaigns daily.',
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(service.submit).not.toHaveBeenCalled();
  });

  it('passes HQ actor and scope to list, approve, and reject, and audits list reads without PII', async () => {
    const { controller, service, adminActivity } = setup();
    const req = {
      user: {
        sub: '507f1f77bcf86cd799439011',
        email: 'fronk.kunanon@gogocash.co',
        role: 'superadmin',
      },
    } as unknown as Request;

    service.list.mockResolvedValue({
      items: [
        {
          id: 'req-1',
          email: 'applicant@gogocash.co',
          displayName: 'Applicant Secret',
          purpose: 'Sensitive applicant purpose text',
          requestedRole: 'editor',
          requestedMarkets: ['TH'],
          status: 'pending',
          reviewNote: null,
          reviewedAt: null,
          reviewedByLabel: null,
          grantedRole: null,
          grantedScopeKind: null,
          createdAt: '2026-12-09T06:00:00.000Z',
          updatedAt: '2026-12-09T06:00:00.000Z',
        },
      ],
    });
    await controller.list({ status: 'pending', limit: 25 }, req);
    expect(service.list).toHaveBeenCalledWith('pending', 25);
    expect(adminActivity.appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin_access_request.list_viewed',
        entity_type: 'admin_access_request',
        metadata: expect.objectContaining({ result_count: 1 }),
      }),
    );
    const logged = JSON.stringify(adminActivity.appendRead.mock.calls);
    expect(logged).not.toContain('applicant@gogocash.co');
    expect(logged).not.toContain('Sensitive applicant purpose text');

    adminActivity.appendRead.mockRejectedValueOnce(new Error('audit down'));
    await expect(
      controller.list({ status: 'pending', limit: 25 }, req),
    ).rejects.toThrow('audit down');

    await controller.approve('req-1', { role: 'editor' }, req);
    expect(service.approve).toHaveBeenCalledWith(
      'req-1',
      { role: 'editor' },
      expect.objectContaining({ id: '507f1f77bcf86cd799439011' }),
      HQ_ACCESS,
    );

    await controller.reject('req-1', { note: 'Not needed' }, req);
    expect(service.reject).toHaveBeenCalledWith(
      'req-1',
      { note: 'Not needed' },
      expect.objectContaining({ id: '507f1f77bcf86cd799439011' }),
      HQ_ACCESS,
    );
  });
});
