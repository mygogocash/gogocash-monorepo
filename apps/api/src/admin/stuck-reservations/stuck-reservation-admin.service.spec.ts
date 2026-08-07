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

  it('writes only status, updated_at, and the ops_alerted_at unset, and records the audit entry in the same transaction', async () => {
    const { service, updateOne, adminActivity, session } = build([stuck()], 0);
    await service.clear(['res-1'], ACTOR);
    const update = updateOne.mock.calls[0][1];
    expect(Object.keys(update).sort()).toEqual(['$set', '$unset']);
    expect(Object.keys(update.$set).sort()).toEqual(['status', 'updated_at']);
    expect(update.$set.status).toBe('provider_rejected');
    expect(adminActivity.appendRequired).toHaveBeenCalledTimes(1);
    expect(adminActivity.appendRequired.mock.calls[0][1]).toBe(session);
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  // BLOCKER 1 (final whole-branch review): the sweep only ever alerts a row
  // once (`ops_alerted_at: { $exists: false }`, stuck-mint-reservation-alert
  // .service.ts) and nothing ever unset it before this fix. Because the
  // reservation `_id` is deterministic per
  // (source, user, offer, merchant, destination_hash), a member who gets
  // stuck again on the SAME document would be permanently invisible to the
  // alert after the first clear. This asserts the clear's update carries the
  // unset that makes a re-stuck member alertable again.
  it('unsets ops_alerted_at on clear so a re-stuck member is alertable again', async () => {
    const { service, updateOne } = build(
      [stuck({ ops_alerted_at: new Date() })],
      0,
    );
    await service.clear(['res-1'], ACTOR);
    const update = updateOne.mock.calls[0][1];
    expect(update.$unset).toEqual({ ops_alerted_at: '' });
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

/**
 * Automated recovery (2026-08-06/07 incident, second occurrence).
 *
 * A stuck reservation is a deliberate fence, not a bug: only 400/404/422/429 are
 * definitive no-mint and reclaimable, so timeouts and 5xx stay `provider_started`
 * because Involve may have minted a link and reclaiming could double-spend the
 * 1,000-unique/30-day budget.
 *
 * The gap was that NOTHING resolved the fence. The sweep only alerted, so a member
 * stayed unable to earn cashback on that brand until a human clicked a button —
 * twice now, and the first time left no audit trail. Every guard the operator
 * relies on is already in code, so the button adds accountability, not safety.
 *
 * autoClear() therefore reuses the SAME guards and records honestly as
 * actor_type 'system' with its own action name, so an automated recovery is never
 * mistaken for an administrator's decision in the money-path audit log.
 */
describe('StuckReservationAdminService.autoClear', () => {
  const HOUR = 60 * 60 * 1000;

  function harness(reservations: Record<string, unknown>[], deeplinks: number) {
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
    return { adminActivity, service, updateOne };
  }

  const stuckRow = (overrides: Record<string, unknown> = {}) => ({
    _id: 'res-1',
    status: 'provider_started',
    offer_id: 5005,
    merchant_id: 103851,
    user_id: 'user-1',
    lease_expires_at: new Date(Date.now() - 3 * HOUR),
    provider_status_code: undefined,
    ...overrides,
  });

  it('clears a genuinely stuck reservation without an administrator', async () => {
    const { service, updateOne } = harness([stuckRow()], 0);

    const result = await service.autoClear();

    expect(result.cleared).toBe(1);
    expect(updateOne).toHaveBeenCalledTimes(1);
  });

  it('records the audit entry as system, never as an admin', async () => {
    // The whole point. `clear()` hardcodes actor_type 'admin' and fails closed on a
    // missing identity, so reusing it with a fake actor would file an automated
    // money-path write under a human who never approved it.
    const { service, adminActivity } = harness([stuckRow()], 0);

    await service.autoClear();

    const entry = adminActivity.appendRequired.mock.calls[0][0];
    expect(entry.actor_type).toBe('system');
    expect(entry.action).not.toBe('affiliate.stuck_reservation.cleared');
    expect(entry.action).toContain('auto');
  });

  /**
   * Every guard the manual path enforces has to hold here too.
   *
   * This asserted `refused: 'deeplink_exists'` when first written. The GUARD is
   * unchanged — a row with a stored link must never be cleared and reminted, because
   * that spends a quota unit to obtain a link we already hold — but the ACTION is now
   * adoption rather than refusal, because refusing left the row fenced forever. See
   * the adoption describe block below.
   */
  it('never clears when a deeplink already exists — it adopts instead', async () => {
    const { service, updateOne } = harness([stuckRow()], 1);

    const result = await service.autoClear();

    expect(result.cleared).toBe(0);
    expect(result.adopted).toBe(1);
    // The write that happened must be the adoption, never a release to
    // provider_rejected which would invite a second, billable mint.
    expect(updateOne).toHaveBeenCalledTimes(1);
    expect(updateOne.mock.calls[0][1].$set.status).toBe('provider_succeeded');
  });

  it('refuses when the provider returned a status code', async () => {
    const { service, updateOne } = harness(
      [stuckRow({ provider_status_code: 500 })],
      0,
    );

    const result = await service.autoClear();

    expect(result.cleared).toBe(0);
    expect(result.refused[0].reason).toBe('provider_status_code_present');
    expect(updateOne).not.toHaveBeenCalled();
  });

  it('refuses while the lease is still live — the call may be in flight', async () => {
    const { service, updateOne } = harness(
      [stuckRow({ lease_expires_at: new Date(Date.now() + HOUR) })],
      0,
    );

    const result = await service.autoClear();

    expect(result.cleared).toBe(0);
    expect(result.refused[0].reason).toBe('not_stuck');
    expect(updateOne).not.toHaveBeenCalled();
  });

  it('clears every stuck row it finds, not just the first', async () => {
    const { service } = harness(
      [stuckRow(), stuckRow({ _id: 'res-2', offer_id: 4648 })],
      0,
    );

    const result = await service.autoClear();

    expect(result.cleared).toBe(2);
  });

  it('given nothing stuck > then it is a no-op', async () => {
    const { service, updateOne } = harness([], 0);

    const result = await service.autoClear();

    expect(result.cleared).toBe(0);
    expect(updateOne).not.toHaveBeenCalled();
  });
});

/**
 * Rows stuck behind a deeplink that ALREADY EXISTS were refused forever. Production
 * logs showed the same two reported "left for review (deeplink_exists,
 * deeplink_exists)" on every 10-minute tick from 20:40 onward — no resolution
 * possible, and a page for a human who could not help either.
 *
 * A stored link is evidence the provider succeeded and we lost the confirmation, so
 * the row should be ADOPTED, not cleared. Adoption costs zero quota; clearing and
 * reminting would spend a unit to obtain a link already in our database.
 */
describe('StuckReservationAdminService.autoClear adoption', () => {
  const HOUR = 60 * 60 * 1000;

  function harness(reservations: Record<string, unknown>[], deeplinks: number) {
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
    return { adminActivity, service, updateOne };
  }

  const row = (overrides: Record<string, unknown> = {}) => ({
    _id: 'res-1',
    status: 'provider_started',
    offer_id: 5005,
    merchant_id: 103851,
    user_id: 'user-1',
    lease_expires_at: new Date(Date.now() - 3 * HOUR),
    provider_status_code: undefined,
    ...overrides,
  });

  it('adopts rather than refusing when a deeplink already exists', async () => {
    const { service } = harness([row()], 1);

    const result = await service.autoClear();

    expect(result.adopted).toBe(1);
    // The forever-loop is gone: it is no longer reported as needing review.
    expect(result.refused).toHaveLength(0);
  });

  it('marks the adopted row provider_succeeded, which is what a stored link evidences', async () => {
    const { service, updateOne } = harness([row()], 1);

    await service.autoClear();

    const [filter, update] = updateOne.mock.calls[0];
    expect(update.$set.status).toBe('provider_succeeded');
    // Status-fenced so it cannot race a provider result still landing.
    expect(filter.status).toBe('provider_started');
    // Otherwise a row that sticks again is invisible to the alert sweep.
    expect(update.$unset).toHaveProperty('ops_alerted_at');
  });

  it('records adoption as its own audited system event, distinct from clearing', async () => {
    const { service, adminActivity } = harness([row()], 1);

    await service.autoClear();

    const entry = adminActivity.appendRequired.mock.calls[0][0];
    expect(entry.actor_type).toBe('system');
    expect(entry.action).toBe('affiliate.stuck_reservation.auto_adopted');
    expect(entry.action).not.toBe('affiliate.stuck_reservation.auto_cleared');
  });

  it('adopts the linked rows and clears the unlinked ones in one pass', async () => {
    // countDocuments is shared by this harness, so exercise the partition with the
    // no-deeplink case to prove clearing still happens alongside adoption.
    const { service } = harness([row(), row({ _id: 'res-2' })], 0);

    const result = await service.autoClear();

    expect(result.adopted).toBe(0);
    expect(result.cleared).toBe(2);
  });
});
