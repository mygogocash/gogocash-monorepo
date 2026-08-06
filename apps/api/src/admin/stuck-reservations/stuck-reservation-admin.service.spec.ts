import { StuckReservationAdminService } from './stuck-reservation-admin.service';

describe('StuckReservationAdminService', () => {
  const HOUR = 60 * 60 * 1000;
  const MINUTE = 60 * 1000;
  const ACTOR = { id: 'admin-1', label: 'Admin One' };

  function build(reservations: Record<string, unknown>[], deeplinks: number) {
    const updateOne = jest.fn().mockResolvedValue({ modifiedCount: 1 });
    const reservationCollection = {
      find: jest.fn().mockReturnValue({
        toArray: jest.fn().mockResolvedValue(reservations),
      }),
      findOne: jest
        .fn()
        .mockImplementation((filter: { _id: string }) =>
          Promise.resolve(
            reservations.find((r) => r._id === filter._id) ?? null,
          ),
        ),
      updateOne,
    };
    const session = {
      withTransaction: jest
        .fn()
        .mockImplementation(async (fn: () => unknown) => {
          await fn();
        }),
      endSession: jest.fn().mockResolvedValue(undefined),
    };
    const deeplinkModel = {
      countDocuments: jest.fn().mockResolvedValue(deeplinks),
      db: {
        collection: () => reservationCollection,
        startSession: jest.fn().mockResolvedValue(session),
      },
    };
    const adminActivity = {
      append: jest.fn().mockResolvedValue(undefined),
      appendRequired: jest.fn().mockResolvedValue(undefined),
    };
    const service = new StuckReservationAdminService(
      deeplinkModel as never,
      adminActivity as never,
    );
    return { service, updateOne, adminActivity, session };
  }

  function stuck(overrides: Record<string, unknown> = {}) {
    return {
      _id: 'res-1',
      status: 'provider_started',
      offer_id: 5005,
      merchant_id: 103851,
      user_id: 'user-1',
      lease_expires_at: new Date(Date.now() - 3 * HOUR),
      provider_status_code: undefined,
      ...overrides,
    };
  }

  it('marks a row clearable when no provider code and no deeplink exist', async () => {
    const { service } = build([stuck()], 0);
    const [row] = await service.listStuck();
    expect(row.clearable).toBe(true);
    expect(row.has_deeplink).toBe(false);
    expect(row.provider_status_code).toBeNull();
  });

  // The attempt recorded a real provider answer, so it is not uncertain.
  it('refuses a row that carries a provider_status_code', async () => {
    const { service, updateOne } = build(
      [stuck({ provider_status_code: 502 })],
      0,
    );
    const result = await service.clear(['res-1'], ACTOR);
    expect(result.cleared).toBe(0);
    expect(result.refused).toEqual([
      { reservation_id: 'res-1', reason: 'provider_status_code_present' },
    ]);
    expect(updateOne).not.toHaveBeenCalled();
  });

  // A deeplink means the mint completed and a member may hold a live link.
  it('refuses a row whose member already has a deeplink', async () => {
    const { service, updateOne } = build([stuck()], 1);
    const result = await service.clear(['res-1'], ACTOR);
    expect(result.refused).toEqual([
      { reservation_id: 'res-1', reason: 'deeplink_exists' },
    ]);
    expect(updateOne).not.toHaveBeenCalled();
  });

  it('refuses an unknown id without failing the whole batch', async () => {
    const { service, updateOne } = build([stuck()], 0);
    const result = await service.clear(['res-1', 'nope'], ACTOR);
    expect(result.cleared).toBe(1);
    expect(result.refused).toEqual([
      { reservation_id: 'nope', reason: 'not_found' },
    ]);
    expect(updateOne).toHaveBeenCalledTimes(1);
  });

  it('refuses a row that is no longer provider_started', async () => {
    const { service } = build([stuck({ status: 'committed' })], 0);
    const result = await service.clear(['res-1'], ACTOR);
    expect(result.refused).toEqual([
      { reservation_id: 'res-1', reason: 'not_stuck' },
    ]);
  });

  // The provider call may still be in flight until the lease genuinely
  // expires. Clearing early would race persistProviderResult's status-fenced
  // update and could let a retry mint a second real provider link.
  it('refuses a row whose lease has not yet expired, even if status is provider_started', async () => {
    const { service, updateOne } = build(
      [stuck({ lease_expires_at: new Date(Date.now() + 1 * MINUTE) })],
      0,
    );
    const result = await service.clear(['res-1'], ACTOR);
    expect(result.refused).toEqual([
      { reservation_id: 'res-1', reason: 'not_stuck' },
    ]);
    expect(updateOne).not.toHaveBeenCalled();
  });

  it('writes only status and updated_at, and records the audit entry in the same transaction', async () => {
    const { service, updateOne, adminActivity, session } = build([stuck()], 0);
    await service.clear(['res-1'], ACTOR);
    const update = updateOne.mock.calls[0][1];
    expect(Object.keys(update)).toEqual(['$set']);
    expect(Object.keys(update.$set).sort()).toEqual(['status', 'updated_at']);
    expect(update.$set.status).toBe('provider_rejected');
    expect(adminActivity.appendRequired).toHaveBeenCalledTimes(1);
    expect(adminActivity.appendRequired.mock.calls[0][1]).toBe(session);
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  // A malformed/legacy admin token must not silently degrade the audit
  // entry to an anonymous 'system' actor — that would defeat the point of
  // adding an audit trail to a money-path mutation in the first place.
  it('rejects a missing or empty actor id instead of recording as system', async () => {
    const { service, updateOne, adminActivity } = build([stuck()], 0);
    await expect(
      service.clear(['res-1'], { id: '', label: '' }),
    ).rejects.toThrow();
    expect(updateOne).not.toHaveBeenCalled();
    expect(adminActivity.appendRequired).not.toHaveBeenCalled();
  });
});
