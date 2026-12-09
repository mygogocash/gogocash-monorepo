import { UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';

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
    const adminScope = {
      resolveFromRequest: jest.fn().mockResolvedValue(HQ_ACCESS),
    } as unknown as AdminScopeService;
    const controller = new AdminAccessRequestsController(service, adminScope);
    const verifyWebAccessJwt = jest
      .fn()
      .mockResolvedValue({ email: 'teammate@gogocash.co' });
    controller.verifyWebAccessJwt = verifyWebAccessJwt;
    return { controller, service, verifyWebAccessJwt, adminScope };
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

  it('passes HQ actor and scope to list, approve, and reject', async () => {
    const { controller, service } = setup();
    const req = {
      user: {
        sub: '507f1f77bcf86cd799439011',
        email: 'fronk.kunanon@gogocash.co',
        role: 'superadmin',
      },
    } as unknown as Request;

    service.list.mockResolvedValue({ items: [] });
    await controller.list({ status: 'pending', limit: 25 }, req);
    expect(service.list).toHaveBeenCalledWith('pending', 25);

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
