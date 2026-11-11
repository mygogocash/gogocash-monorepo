import { ROLES_KEY } from '../roles.decorator';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { ReferralAttributionRepairController } from './referral-attribution-repair.controller';

/**
 * #2608 — who may repair a friend's inviter. Pinned by metadata because the
 * failure this guards against is a role quietly dropped in a refactor.
 */
describe('attribution repair routes > who can reach them', () => {
  const roleOf = (method: keyof ReferralAttributionRepairController) =>
    Reflect.getMetadata(
      ROLES_KEY,
      ReferralAttributionRepairController.prototype[method],
    );

  it('puts both writes at superadmin: a repair moves money (founder decision D17)', () => {
    expect(roleOf('apply')).toEqual(['superadmin']);
    expect(roleOf('undo')).toEqual(['superadmin']);
  });

  it('lets a viewer read history and preview, which write nothing', () => {
    expect(roleOf('history')).toEqual(['viewer']);
    expect(roleOf('preview')).toEqual(['viewer']);
  });

  it('takes the operator from the session, never the body', async () => {
    const repairs = {
      apply: jest.fn(async () => ({ status: 'applied' })),
      undo: jest.fn(async () => ({ status: 'undone' })),
    };
    // #5862 R-L7: no scope service is a 403 now; this admin is head office.
    const controller = new ReferralAttributionRepairController(
      repairs as never,
      { resolveFromRequest: jest.fn(async () => HQ_ACCESS) } as never,
    );
    const req = { user: { sub: 'admin-7', username: 'ops' } } as never;

    await controller.apply(
      '507f1f77bcf86cd799439022',
      { inviter: 'CODE1', reason: 'Ticket 1234' },
      req,
    );

    expect(repairs.apply).toHaveBeenCalledWith(
      '507f1f77bcf86cd799439022',
      { inviter: 'CODE1', reason: 'Ticket 1234' },
      { id: 'admin-7', label: 'ops' },
      expect.anything(),
    );
    await expect(
      controller.undo('r1', { reason: 'Wrong member' }, {} as never),
    ).rejects.toThrow('missing an identity');
  });
});
