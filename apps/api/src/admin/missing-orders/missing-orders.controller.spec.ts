import { UnauthorizedException } from '@nestjs/common';

import { MissingOrdersController } from './missing-orders.controller';
import { HQ_ACCESS } from '../scope/admin-geo-scope';

function makeController() {
  const service = {
    submit: jest
      .fn()
      .mockResolvedValue({ id: 'claim-1', status: 'under_review' }),
    addNote: jest.fn().mockResolvedValue({ id: 'claim-1', notes: [] }),
  };
  const controller = new MissingOrdersController(
    service as never,
    { appendRead: jest.fn() } as never,
  );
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

  // #3503: the submitter's name was saved as '' when the token had neither.
  it('submit > given an admin with neither username nor email > then records the admin id, never a blank name', async () => {
    const { controller, service } = makeController();
    const req = { user: { sub: 'admin-9', username: ' ' } } as never;

    await controller.submit('claim-1', req);

    expect(service.submit).toHaveBeenCalledWith(
      'claim-1',
      { adminId: 'admin-9', adminName: 'admin-9' },
      HQ_ACCESS,
    );
  });

  it('submit > given a session with no admin identity > then refuses and records nothing', async () => {
    const { controller, service } = makeController();

    await expect(
      controller.submit('claim-1', { user: {} } as never),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(service.submit).not.toHaveBeenCalled();
  });

  it('addNote > given a signed-in admin > then writes the note as that admin', async () => {
    const { controller, service } = makeController();
    const req = { user: { sub: 'admin-7', username: 'Ploy' } } as never;

    await controller.addNote('claim-1', { text: 'Asked the partner' }, req);

    expect(service.addNote).toHaveBeenCalledWith(
      'claim-1',
      'admin-7',
      'Ploy',
      'Asked the partner',
      HQ_ACCESS,
    );
  });

  it('addNote > given a session with no admin identity > then refuses', async () => {
    const { controller, service } = makeController();

    await expect(
      controller.addNote('claim-1', { text: 'x' }, { user: {} } as never),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(service.addNote).not.toHaveBeenCalled();
  });
});

describe('MissingOrdersController one-way submit (#3503)', () => {
  // Owner decision 15 Oct 2026: once a claim is submitted to the partner it
  // stays submitted, and nobody is assigned a claim. There is no route that
  // moves a claim back to New or records an assignee.
  it.each(['unsubmit', 'assign'])('%s > has no route', (method) => {
    expect(
      (MissingOrdersController.prototype as unknown as Record<string, unknown>)[
        method
      ],
    ).toBe(undefined);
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
