import { MissingOrdersController } from './missing-orders.controller';
import { HQ_ACCESS } from '../scope/admin-geo-scope';

function makeController() {
  const service = {
    submit: jest
      .fn()
      .mockResolvedValue({ id: 'claim-1', status: 'under_review' }),
    unsubmit: jest.fn().mockResolvedValue({ id: 'claim-1', status: 'pending' }),
  };
  const controller = new MissingOrdersController(service as never);
  return { controller, service };
}

describe('MissingOrdersController partner submission', () => {
  it('submit > given a signed-in admin > then records that admin as the submitter', async () => {
    const { controller, service } = makeController();
    const req = { user: { sub: 'admin-7', username: 'Ploy' } } as never;

    const result = await controller.submit('claim-1', req);

    expect(service.submit).toHaveBeenCalledWith(
      'claim-1',
      { adminId: 'admin-7', adminName: 'Ploy' },
      HQ_ACCESS,
    );
    expect(result).toEqual({ id: 'claim-1', status: 'under_review' });
  });

  it('submit > given an admin without a username > then falls back to their email', async () => {
    const { controller, service } = makeController();
    const req = { user: { sub: 'admin-8', email: 'ops@gogocash.co' } } as never;

    await controller.submit('claim-1', req);

    expect(service.submit).toHaveBeenCalledWith(
      'claim-1',
      { adminId: 'admin-8', adminName: 'ops@gogocash.co' },
      HQ_ACCESS,
    );
  });

  it('unsubmit > then moves the claim back to New', async () => {
    const { controller, service } = makeController();

    const result = await controller.unsubmit('claim-1', {} as never);

    expect(service.unsubmit).toHaveBeenCalledWith('claim-1', HQ_ACCESS);
    expect(result).toEqual({ id: 'claim-1', status: 'pending' });
  });
});

describe('MissingOrdersController decisions (#3115)', () => {
  // Owner decision 2 Oct 2026: only the partner's own record decides a
  // claim, so there is no admin route that approves or rejects one.
  it.each(['approve', 'reject'])('%s > has no route', (method) => {
    expect(
      (MissingOrdersController.prototype as unknown as Record<string, unknown>)[
        method
      ],
    ).toBe(undefined);
  });
});
