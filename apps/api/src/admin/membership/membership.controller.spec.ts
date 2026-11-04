import { UnauthorizedException } from '@nestjs/common';

import { MembershipController } from './membership.controller';

/** A request as AuthAdminGuard leaves it (jwt-auth-admin.guard.ts). */
function requestFrom(user: Record<string, unknown>) {
  return { user } as never;
}

describe('MembershipController tier delete (#4367)', () => {
  const tierId = '65f0c0ffee1234567890abcd';

  it('passes the signed-in admin, read from the request, to the delete', async () => {
    const deleteTier = jest.fn().mockResolvedValue({ deleted: true });
    const controller = new MembershipController(
      { deleteTier } as never,
      {} as never,
    );

    await expect(
      controller.deleteTier(
        tierId,
        requestFrom({
          sub: '65f0c0ffee1234567890abce',
          email: 'ops@example.com',
          username: 'ops',
          role: 'superadmin',
          session_version: 1,
        }),
      ),
    ).resolves.toEqual({ deleted: true });
    expect(deleteTier).toHaveBeenCalledWith(tierId, {
      id: '65f0c0ffee1234567890abce',
      label: 'ops',
      role: 'superadmin',
    });
  });

  it('refuses a session with no admin identity before it touches the tier', () => {
    const deleteTier = jest.fn();
    const controller = new MembershipController(
      { deleteTier } as never,
      {} as never,
    );

    expect(() =>
      controller.deleteTier(tierId, requestFrom({ username: 'ops' })),
    ).toThrow(UnauthorizedException);
    expect(deleteTier).not.toHaveBeenCalled();
  });
});
