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

describe('MissingOrdersController stats', () => {
  it('stats > given the page date range > then passes it to the service', async () => {
    const service = {
      getStats: jest.fn().mockResolvedValue({ partnerOutcome: null }),
    };
    const controller = new MissingOrdersController(service as never);

    await controller.getStats(
      { from: '2026-09-01', to: '2026-09-30' },
      {} as never,
    );

    expect(service.getStats).toHaveBeenCalledWith(HQ_ACCESS, {
      from: '2026-09-01',
      to: '2026-09-30',
    });
  });
});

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
