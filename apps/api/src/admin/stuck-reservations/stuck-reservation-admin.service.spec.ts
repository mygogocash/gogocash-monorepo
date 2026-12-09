import { createHash } from 'node:crypto';

import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';

import { StuckReservationAdminService } from './stuck-reservation-admin.service';
import { MongoStuckReservationsAdapter } from './stuck-reservations.mongo.adapter';

describe('StuckReservationAdminService', () => {
  const HOUR = 60 * 60 * 1000;
  const ACTOR = { id: 'admin-1', label: 'Admin One' };
  const USER_ID = '507f1f77bcf86cd799439011';
  const DESTINATION = 'https://merchant.example/deal';
  const TRACKED = 'https://invol.co/trusted-result';
  const hashDestination = (destination: string) =>
    createHash('sha256').update(destination, 'utf8').digest('hex');

  type Row = Record<string, any>;

  function sameValue(left: unknown, right: unknown): boolean {
    return String(left) === String(right);
  }

  function matches(row: Row, filter: Row): boolean {
    return Object.entries(filter).every(([key, expected]) => {
      if (
        expected &&
        typeof expected === 'object' &&
        !(expected instanceof Date)
      ) {
        if ('$exists' in expected) {
          return (
            Object.prototype.hasOwnProperty.call(row, key) === expected.$exists
          );
        }
        if ('$lte' in expected) return new Date(row[key]) <= expected.$lte;
      }
      return sameValue(row[key], expected);
    });
  }

  function cursor(rows: Row[]) {
    let max = Number.POSITIVE_INFINITY;
    return {
      limit(value: number) {
        max = value;
        return this;
      },
      async toArray() {
        return rows.slice(0, max);
      },
    };
  }

  function reservation(overrides: Row = {}) {
    return {
      _id: 'res-1',
      source: 'involve',
      status: 'provider_started',
      offer_id: 5005,
      merchant_id: 103851,
      user_id: USER_ID,
      destination_hash: hashDestination(DESTINATION),
      destination_url: DESTINATION,
      lease_expires_at: new Date(Date.now() - 3 * HOUR),
      ...overrides,
    };
  }

  function deeplink(row: Row, overrides: Row = {}) {
    return {
      _id: 'deeplink-1',
      source: row.source,
      user_id: row.user_id,
      offer_id: row.offer_id,
      merchant_id: row.merchant_id,
      destination_hash: row.destination_hash,
      destination_url: row.destination_url,
      deeplink: TRACKED,
      ...overrides,
    };
  }

  function harness({
    reservations = [reservation()],
    deeplinks = [],
    updateResult = { matchedCount: 1, modifiedCount: 1 },
    auditError,
  }: {
    reservations?: Row[];
    deeplinks?: Row[];
    updateResult?: { matchedCount: number; modifiedCount: number };
    auditError?: Error;
  } = {}) {
    const updateOne = jest.fn().mockResolvedValue(updateResult);
    const reservationCollection = {
      find: jest.fn((filter: Row) =>
        cursor(reservations.filter((row) => matches(row, filter))),
      ),
      findOne: jest.fn((filter: Row) =>
        Promise.resolve(
          reservations.find((row) => matches(row, filter)) ?? null,
        ),
      ),
      updateOne,
    };
    const deeplinkCollection = {
      find: jest.fn((filter: Row) =>
        cursor(deeplinks.filter((row) => matches(row, filter))),
      ),
    };
    const session = {
      withTransaction: jest.fn(async (work: () => unknown) => work()),
      endSession: jest.fn().mockResolvedValue(undefined),
    };
    const deeplinkModel = {
      collection: deeplinkCollection,
      db: {
        collection: () => reservationCollection,
        startSession: jest.fn().mockResolvedValue(session),
      },
    };
    const recordedSessions: unknown[] = [];
    const appendRequired = auditError
      ? jest.fn().mockRejectedValue(auditError)
      : jest.fn(async (_entry: unknown, tx: unknown) => {
          if (tx && typeof tx === 'object' && 'kind' in tx) {
            recordedSessions.push(mongoSessionOf(tx as never));
          }
        });
    const adminActivity = { appendRequiredInTx: appendRequired };
    const service = new StuckReservationAdminService(
      new MongoStuckReservationsAdapter(deeplinkModel as never),
      adminActivity as never,
      new MongoTransactionAdapter(deeplinkModel.db as never),
    );
    return {
      adminActivity,
      deeplinkCollection,
      reservationCollection,
      recordedSessions,
      service,
      session,
      updateOne,
    };
  }

  it('lists only one exact trusted cache row as existing adoption evidence', async () => {
    const row = reservation();
    const { service } = harness({
      reservations: [row],
      deeplinks: [deeplink(row)],
    });

    await expect(service.listStuck()).resolves.toEqual([
      expect.objectContaining({
        reservation_id: row._id,
        has_deeplink: true,
        deeplink_evidence: 'exact_trusted',
        clearable: false,
      }),
    ]);
  });

  it('atomically adopts one exact trusted row and copies the cached link', async () => {
    const row = reservation();
    const { service, updateOne, adminActivity, recordedSessions, session } =
      harness({
        reservations: [row],
        deeplinks: [deeplink(row)],
      });

    await expect(service.autoClear()).resolves.toEqual({
      adopted: 1,
      cleared: 0,
      refused: [],
    });

    const [filter, update, options] = updateOne.mock.calls[0];
    expect(filter).toMatchObject({
      _id: row._id,
      status: 'provider_started',
      source: row.source,
      user_id: row.user_id,
      offer_id: row.offer_id,
      merchant_id: row.merchant_id,
      destination_hash: row.destination_hash,
      destination_url: row.destination_url,
      tracked_deeplink: { $exists: false },
    });
    expect(update.$set).toMatchObject({
      status: 'provider_succeeded',
      tracked_deeplink: TRACKED,
      provider_succeeded_at: expect.any(Date),
      updated_at: expect.any(Date),
    });
    expect(options.session).toBe(session);
    expect(adminActivity.appendRequiredInTx).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'affiliate.stuck_reservation.auto_adopted',
        actor_type: 'system',
      }),
      expect.objectContaining({ kind: 'transaction-token' }),
    );
    expect(recordedSessions).toEqual([session]);
  });

  it.each([
    ['source', { source: 'optimise' }],
    ['user', { user_id: '507f1f77bcf86cd799439012' }],
    ['offer', { offer_id: 5006 }],
    ['merchant', { merchant_id: 103852 }],
    ['hash', { destination_hash: 'f'.repeat(64) }],
    ['full destination', { destination_url: 'https://merchant.example/other' }],
  ])(
    'does not auto-adopt a cache row with a mismatched %s identity',
    async (_field, mismatch) => {
      const row = reservation();
      const { service, updateOne, adminActivity } = harness({
        reservations: [row],
        deeplinks: [deeplink(row, mismatch)],
      });

      const result = await service.autoClear();

      expect(result).toEqual({
        adopted: 0,
        cleared: 0,
        refused: [
          {
            reservation_id: row._id,
            reason: 'auto_adoption_not_proven',
          },
        ],
      });
      expect(updateOne).not.toHaveBeenCalled();
      expect(adminActivity.appendRequiredInTx).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['ambiguous', (row: Row) => [deeplink(row), deeplink(row, { _id: 'd2' })]],
    [
      'malformed',
      (row: Row) => [deeplink(row, { deeplink: 'javascript:alert(1)' })],
    ],
    [
      'untrusted',
      (row: Row) => [deeplink(row, { deeplink: 'https://evil.example/link' })],
    ],
  ])('leaves %s cached evidence for review', async (_label, buildRows) => {
    const row = reservation();
    const { service, updateOne } = harness({
      reservations: [row],
      deeplinks: buildRows(row),
    });

    const result = await service.autoClear();

    expect(result.refused).toEqual([
      {
        reservation_id: row._id,
        reason: 'auto_adoption_not_proven',
      },
    ]);
    expect(result.cleared).toBe(0);
    expect(updateOne).not.toHaveBeenCalled();
  });

  it.each([
    ['ambiguous', (row: Row) => [deeplink(row), deeplink(row, { _id: 'd2' })]],
    [
      'malformed',
      (row: Row) => [deeplink(row, { deeplink: 'javascript:bad' })],
    ],
  ])(
    'manual clear leaves an exact-identity %s cache candidate for explicit review',
    async (_label, buildRows) => {
      const row = reservation();
      const { service, updateOne } = harness({
        reservations: [row],
        deeplinks: buildRows(row),
      });

      const listed = await service.listStuck();
      const result = await service.clear([row._id], ACTOR);

      expect(listed[0]).toMatchObject({
        has_deeplink: true,
        deeplink_evidence: 'review_required',
        clearable: false,
      });
      expect(result).toEqual({
        cleared: 0,
        refused: [
          { reservation_id: row._id, reason: 'deeplink_review_required' },
        ],
      });
      expect(updateOne).not.toHaveBeenCalled();
    },
  );

  it('preserves explicit-null provider status semantics during adoption', async () => {
    const row = reservation({ provider_status_code: null });
    const { service, updateOne } = harness({
      reservations: [row],
      deeplinks: [deeplink(row)],
    });

    const result = await service.autoClear();

    expect(result.adopted).toBe(1);
    expect(updateOne.mock.calls[0][0]).toMatchObject({
      provider_status_code: null,
    });
  });

  it('direct manual clear refuses a corrupt reservation identity even with no cache candidate', async () => {
    const row = reservation({ destination_hash: 'corrupt' });
    const { service, updateOne } = harness({ reservations: [row] });

    const listed = await service.listStuck();
    const result = await service.clear([row._id], ACTOR);

    expect(listed[0]).toMatchObject({
      has_deeplink: false,
      deeplink_evidence: 'review_required',
      clearable: false,
    });
    expect(result).toEqual({
      cleared: 0,
      refused: [
        { reservation_id: row._id, reason: 'deeplink_review_required' },
      ],
    });
    expect(updateOne).not.toHaveBeenCalled();
  });

  it.each([TRACKED, '', null, undefined])(
    'treats any reservation-owned tracked link field (%p) as review-required even when the cache is empty',
    async (trackedDeeplink) => {
      const row = reservation({ tracked_deeplink: trackedDeeplink });
      const { service, updateOne, adminActivity, session } = harness({
        reservations: [row],
      });

      const listed = await service.listStuck();
      const result = await service.clear([row._id], ACTOR);

      expect(listed[0]).toMatchObject({
        has_deeplink: true,
        deeplink_evidence: 'review_required',
        clearable: false,
      });
      expect(result).toEqual({
        cleared: 0,
        refused: [
          { reservation_id: row._id, reason: 'deeplink_review_required' },
        ],
      });
      expect(session.withTransaction).not.toHaveBeenCalled();
      expect(updateOne).not.toHaveBeenCalled();
      expect(adminActivity.appendRequiredInTx).not.toHaveBeenCalled();
    },
  );

  it('does not auto-adopt over a reservation-owned tracked link even when the cache has an exact match', async () => {
    const row = reservation({ tracked_deeplink: TRACKED });
    const { service, updateOne, adminActivity } = harness({
      reservations: [row],
      deeplinks: [deeplink(row)],
    });

    await expect(service.autoClear()).resolves.toEqual({
      adopted: 0,
      cleared: 0,
      refused: [
        { reservation_id: row._id, reason: 'auto_adoption_not_proven' },
      ],
    });
    expect(updateOne).not.toHaveBeenCalled();
    expect(adminActivity.appendRequiredInTx).not.toHaveBeenCalled();
  });

  it('refuses when a tracked link appears before the transactional authorization read', async () => {
    const row = reservation();
    const { service, updateOne, adminActivity, reservationCollection } =
      harness({ reservations: [row] });
    reservationCollection.findOne
      .mockResolvedValueOnce(row)
      .mockImplementationOnce((filter: Row) => {
        const racedRow = { ...row, tracked_deeplink: TRACKED };
        return Promise.resolve(matches(racedRow, filter) ? racedRow : null);
      });

    await expect(service.clear([row._id], ACTOR)).resolves.toEqual({
      cleared: 0,
      refused: [{ reservation_id: row._id, reason: 'not_stuck' }],
    });
    expect(reservationCollection.findOne.mock.calls[1][0]).toMatchObject({
      tracked_deeplink: { $exists: false },
    });
    expect(updateOne).not.toHaveBeenCalled();
    expect(adminActivity.appendRequiredInTx).not.toHaveBeenCalled();
  });

  it('keeps a missing cache match fenced for authenticated manual review', async () => {
    const row = reservation();
    const { service, updateOne } = harness({ reservations: [row] });

    const result = await service.autoClear();

    expect(result).toEqual({
      adopted: 0,
      cleared: 0,
      refused: [
        { reservation_id: row._id, reason: 'auto_adoption_not_proven' },
      ],
    });
    expect(updateOne).not.toHaveBeenCalled();
  });

  it('does not write an audit or report adoption when the CAS loses a race', async () => {
    const row = reservation();
    const { service, adminActivity } = harness({
      reservations: [row],
      deeplinks: [deeplink(row)],
      updateResult: { matchedCount: 0, modifiedCount: 0 },
    });

    const result = await service.autoClear();

    expect(result.adopted).toBe(0);
    expect(result.refused[0].reason).toBe('auto_adoption_not_proven');
    expect(adminActivity.appendRequiredInTx).not.toHaveBeenCalled();
  });

  it('propagates an adoption audit failure from the same transaction', async () => {
    const row = reservation();
    const { service, session } = harness({
      reservations: [row],
      deeplinks: [deeplink(row)],
      auditError: new Error('audit failed'),
    });

    await expect(service.autoClear()).rejects.toThrow('audit failed');
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it('manual clear ignores an unrelated deeplink and releases the reviewed row', async () => {
    const row = reservation();
    const { service, updateOne } = harness({
      reservations: [row],
      deeplinks: [deeplink(row, { merchant_id: row.merchant_id + 1 })],
    });

    const result = await service.clear([row._id], ACTOR);

    expect(result).toEqual({ cleared: 1, refused: [] });
    expect(updateOne.mock.calls[0][1].$set.status).toBe('provider_rejected');
  });

  it('manual clear refuses one exact trustworthy link', async () => {
    const row = reservation();
    const { service, updateOne } = harness({
      reservations: [row],
      deeplinks: [deeplink(row)],
    });

    const result = await service.clear([row._id], ACTOR);

    expect(result).toEqual({
      cleared: 0,
      refused: [{ reservation_id: row._id, reason: 'deeplink_exists' }],
    });
    expect(updateOne).not.toHaveBeenCalled();
  });

  it('manual clear status- and identity-fences its atomic audit/write', async () => {
    const row = reservation();
    const {
      service,
      updateOne,
      adminActivity,
      reservationCollection,
      recordedSessions,
      session,
    } = harness({ reservations: [row] });

    await service.clear([row._id], ACTOR);

    expect(reservationCollection.findOne.mock.calls[1][0]).toMatchObject({
      _id: row._id,
      status: 'provider_started',
      tracked_deeplink: { $exists: false },
    });
    expect(updateOne.mock.calls[0][0]).toMatchObject({
      _id: row._id,
      status: 'provider_started',
      source: row.source,
      user_id: row.user_id,
      destination_hash: row.destination_hash,
      destination_url: row.destination_url,
      provider_status_code: { $exists: false },
      tracked_deeplink: { $exists: false },
    });
    expect(adminActivity.appendRequiredInTx.mock.calls[0][1]).toEqual(
      expect.objectContaining({ kind: 'transaction-token' }),
    );
    expect(recordedSessions).toEqual([session]);
  });

  it('rejects a missing admin identity before a manual write', async () => {
    const { service, updateOne } = harness();

    await expect(
      service.clear(['res-1'], { id: '', label: '' }),
    ).rejects.toThrow();
    expect(updateOne).not.toHaveBeenCalled();
  });
});
