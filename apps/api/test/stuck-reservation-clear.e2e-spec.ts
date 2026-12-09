import mongoose from 'mongoose';
import type { Model } from 'mongoose';
import { createHash } from 'node:crypto';

import { AFFILIATE_MINT_RESERVATION_COLLECTION } from '../src/involve/schemas/affiliate-mint-reservation.schema';
import {
  Deeplink,
  DeeplinkSchema,
} from '../src/involve/schemas/deeplink.schema';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../src/admin/activity/schemas/admin-activity-event.schema';
import { MongoAdminActivityAdapter } from '../src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../src/admin/activity/admin-activity.service';
import { StuckReservationAdminService } from '../src/admin/stuck-reservations/stuck-reservation-admin.service';
import { MongoStuckReservationsAdapter } from '../src/admin/stuck-reservations/stuck-reservations.mongo.adapter';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from '../src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from '../src/data-access/transaction.port';

/**
 * Drives the REAL `StuckReservationAdminService` — real session, real
 * `withTransaction`, real `AdminActivityService.appendRequired` — against a
 * real replica set. A jest mock built from the same assumptions as the
 * implementation cannot prove a MongoDB transaction actually commits or rolls
 * back atomically, and this write is on the money path.
 *
 * Runs only when MONGO_URI is set (`npm run e2e:up` at the repo root, then
 * MONGO_URI=mongodb://localhost:27017/inttest npm run test:e2e -w gogocash-api).
 */
const MONGO_URI = process.env.MONGO_URI;
const suite = MONGO_URI ? describe : describe.skip;

const RUN = Date.now();
const HOUR = 60 * 60 * 1000;
const ACTOR = { id: `e2e-admin-${RUN}`, label: 'E2E Admin' };
const DESTINATION = 'https://merchant.example/e2e-deal';
const TRACKED = 'https://invol.co/e2e-adopted';
const destinationHash = (destination: string) =>
  createHash('sha256').update(destination, 'utf8').digest('hex');

suite('stuck reservation clear — real Mongo', () => {
  let connection: mongoose.Connection;
  let reservationCollection: mongoose.mongo.Collection;
  let deeplinkModel: Model<Deeplink>;
  let activityModel: Model<AdminActivityEvent>;
  let adminActivity: AdminActivityService;
  let service: StuckReservationAdminService;
  const createdReservationIds: string[] = [];

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(MONGO_URI as string)
      .asPromise();
    // StuckReservationAdminService hardcodes the reservation collection name
    // (it mirrors InvolveService's production wiring), so this suite cannot
    // isolate it into its own collection the way it can for Deeplink/audit.
    // Fixture ids are scoped to this run and deleted explicitly in afterAll
    // instead of dropping a collection other suites may one day share.
    reservationCollection = connection.db.collection(
      AFFILIATE_MINT_RESERVATION_COLLECTION,
    );
    deeplinkModel = connection.model(
      Deeplink.name,
      DeeplinkSchema,
      `deeplinks_stuck_clear_e2e_${RUN}`,
    );
    activityModel = connection.model(
      AdminActivityEvent.name,
      AdminActivityEventSchema,
      `admin_activity_events_stuck_clear_e2e_${RUN}`,
    );
    // Real AdminActivityService, not a stub: the happy-path assertion below
    // needs a genuine audit row written through the genuine append path.
    adminActivity = new AdminActivityService(
      new MongoAdminActivityAdapter(activityModel),
    );
    service = new StuckReservationAdminService(
      new MongoStuckReservationsAdapter(deeplinkModel),
      adminActivity,
      new MongoTransactionAdapter(connection),
    );
  });

  afterAll(async () => {
    if (createdReservationIds.length > 0) {
      await reservationCollection
        .deleteMany({ _id: { $in: createdReservationIds as never[] } })
        .catch(() => undefined);
    }
    await deeplinkModel.collection.drop().catch(() => undefined);
    await activityModel.collection.drop().catch(() => undefined);
    await connection.close();
  });

  function reservationFixture(
    id: string,
    overrides: Record<string, unknown> = {},
  ) {
    createdReservationIds.push(id);
    return {
      _id: id,
      source: 'involve',
      status: 'provider_started',
      offer_id: 5005,
      merchant_id: 103851,
      user_id: new mongoose.Types.ObjectId(),
      destination_hash: destinationHash(DESTINATION),
      destination_url: DESTINATION,
      owner_token: 'owner',
      attempt_token: 'attempt',
      lease_expires_at: new Date(Date.now() - 3 * HOUR),
      created_at: new Date(),
      updated_at: new Date(),
      ...overrides,
    };
  }

  it('clears an eligible reservation: flips status, touches only status/updated_at, and records a real audit row', async () => {
    const id = `res-e2e-clear-${RUN}-ok`;
    await reservationCollection.insertOne(reservationFixture(id) as never);
    const before = await reservationCollection.findOne({ _id: id as never });
    const countBefore = await reservationCollection.countDocuments({});

    const result = await service.clear([id], ACTOR);

    expect(result).toEqual({ cleared: 1, refused: [] });

    const after = await reservationCollection.findOne({ _id: id as never });
    expect(await reservationCollection.countDocuments({})).toBe(countBefore);
    expect(after?.status).toBe('provider_rejected');
    expect(after?.owner_token).toBe(before?.owner_token);
    expect(after?.attempt_token).toBe(before?.attempt_token);
    expect(after?.offer_id).toBe(before?.offer_id);
    expect(after?.merchant_id).toBe(before?.merchant_id);
    expect(String(after?.user_id)).toBe(String(before?.user_id));
    expect(after?.lease_expires_at).toEqual(before?.lease_expires_at);
    expect(after?.updated_at).not.toEqual(before?.updated_at);
    expect(Object.keys(after ?? {}).sort()).toEqual(
      Object.keys(before ?? {}).sort(),
    );

    const auditRow = await activityModel
      .findOne({
        entity_id: id,
        action: 'affiliate.stuck_reservation.cleared',
      })
      .lean();
    expect(auditRow).toBeTruthy();
    expect(auditRow?.actor_type).toBe('admin');
    expect(auditRow?.actor_id).toBe(ACTOR.id);
    expect(auditRow?.entity_type).toBe('affiliate_mint_reservation');
  });

  // BLOCKER 1 (final whole-branch review): the sweep alerts on
  // `ops_alerted_at: { $exists: false }` and never unsets it, and the
  // reservation `_id` is deterministic per
  // (source, user, offer, merchant, destination_hash). Before this fix, a
  // member who got stuck once, got cleared, and then got stuck again on the
  // exact same document would be permanently invisible to the alert. Proving
  // this against a real Mongo write matters because a mock's `updateOne`
  // stub cannot show the field is actually gone from the persisted document.
  it('unsets ops_alerted_at on clear, so a re-stuck member on the same row is announced again', async () => {
    const id = `res-e2e-clear-${RUN}-realerted`;
    await reservationCollection.insertOne(
      reservationFixture(id, { ops_alerted_at: new Date() }) as never,
    );

    const result = await service.clear([id], ACTOR);
    expect(result).toEqual({ cleared: 1, refused: [] });

    const after = await reservationCollection.findOne({ _id: id as never });
    expect(after?.status).toBe('provider_rejected');
    expect(after?.ops_alerted_at).toBeUndefined();
    expect(
      Object.prototype.hasOwnProperty.call(after ?? {}, 'ops_alerted_at'),
    ).toBe(false);
  });

  it('refuses a reservation-owned tracked link and leaves no path to downstream reclaim', async () => {
    const id = `res-e2e-clear-${RUN}-owned-link`;
    await reservationCollection.insertOne(
      reservationFixture(id, { tracked_deeplink: TRACKED }) as never,
    );

    const listed = await service.listStuck();
    const result = await service.clear([id], ACTOR);

    expect(listed).toContainEqual(
      expect.objectContaining({
        reservation_id: id,
        has_deeplink: true,
        deeplink_evidence: 'review_required',
        clearable: false,
      }),
    );
    expect(result).toEqual({
      cleared: 0,
      refused: [{ reservation_id: id, reason: 'deeplink_review_required' }],
    });

    const after = await reservationCollection.findOne({ _id: id as never });
    expect(after).toMatchObject({
      status: 'provider_started',
      tracked_deeplink: TRACKED,
    });
    await expect(
      activityModel
        .findOne({
          entity_id: id,
          action: 'affiliate.stuck_reservation.cleared',
        })
        .lean(),
    ).resolves.toBeNull();

    // This is the exact status gate used by
    // InvolveService.reclaimProviderRejectedReservation. Because the clear
    // stayed fail-closed, the row cannot become `reserved` and drive another
    // paid provider mint.
    const reclaimProbe = await reservationCollection.findOneAndUpdate(
      {
        _id: id as never,
        status: 'provider_rejected',
        lease_expires_at: { $lte: new Date() },
      },
      { $set: { status: 'reserved' } },
      { returnDocument: 'after' },
    );
    expect(reclaimProbe).toBeNull();
    await expect(
      reservationCollection.findOne({ _id: id as never }),
    ).resolves.toMatchObject({
      status: 'provider_started',
      tracked_deeplink: TRACKED,
    });
  });

  // The whole reason appendRequired + a session exist: if the audit write
  // fails inside the transaction, the reservation write must not survive
  // either. Only a real aborted transaction can prove that — a mock cannot,
  // because a mock's "transaction" is whatever the mock author assumed.
  it('rolls back the reservation write when the audit write fails inside the transaction', async () => {
    const id = `res-e2e-clear-${RUN}-rollback`;
    await reservationCollection.insertOne(reservationFixture(id) as never);
    const countBefore = await reservationCollection.countDocuments({});

    // Force a genuine MongoDB-level rejection (duplicate key on `_id`) from
    // inside the SAME session the reservation update runs in, so the
    // rollback proven here is the real transaction's, not a mock's idea of
    // one. The colliding document is seeded outside any session, so the
    // insert made *inside* the transaction is the one that collides and
    // fails.
    const failingAuditCollection = connection.db.collection(
      `stuck_clear_e2e_failing_audit_${RUN}`,
    );
    await failingAuditCollection.insertOne({ _id: 'dup' as never });
    const failingAdminActivity = {
      append: async () => {
        throw new Error('append() must not be used for a money-path clear');
      },
      appendRequiredInTx: async (_input: unknown, tx: TransactionToken) => {
        await failingAuditCollection.insertOne(
          { _id: 'dup' as never },
          { session: mongoSessionOf(tx) },
        );
      },
    };
    const failingService = new StuckReservationAdminService(
      new MongoStuckReservationsAdapter(deeplinkModel),
      failingAdminActivity as never,
      new MongoTransactionAdapter(connection),
    );

    await expect(failingService.clear([id], ACTOR)).rejects.toThrow();

    const after = await reservationCollection.findOne({ _id: id as never });
    expect(after?.status).toBe('provider_started');
    expect(await reservationCollection.countDocuments({})).toBe(countBefore);

    await failingAuditCollection.drop().catch(() => undefined);
  });

  it('adopts one exact trusted cache row and commits the link plus audit atomically', async () => {
    const id = `res-e2e-adopt-${RUN}-ok`;
    const reservation = reservationFixture(id);
    await reservationCollection.insertOne(reservation as never);
    await deeplinkModel.create({
      source: reservation.source,
      user_id: reservation.user_id,
      offer_id: reservation.offer_id,
      merchant_id: reservation.merchant_id,
      destination_hash: reservation.destination_hash,
      destination_url: reservation.destination_url,
      deeplink: TRACKED,
    });

    const result = await service.autoClear();

    expect(result.adopted).toBe(1);
    const after = await reservationCollection.findOne({ _id: id as never });
    expect(after).toMatchObject({
      status: 'provider_succeeded',
      tracked_deeplink: TRACKED,
      provider_succeeded_at: expect.any(Date),
      updated_at: expect.any(Date),
    });
    await expect(
      activityModel
        .findOne({
          entity_id: id,
          action: 'affiliate.stuck_reservation.auto_adopted',
        })
        .lean(),
    ).resolves.toBeTruthy();
  });

  it('rolls back an adopted link when the required audit insert fails', async () => {
    const id = `res-e2e-adopt-${RUN}-rollback`;
    const reservation = reservationFixture(id);
    await reservationCollection.insertOne(reservation as never);
    await deeplinkModel.create({
      source: reservation.source,
      user_id: reservation.user_id,
      offer_id: reservation.offer_id,
      merchant_id: reservation.merchant_id,
      destination_hash: reservation.destination_hash,
      destination_url: reservation.destination_url,
      deeplink: TRACKED,
    });
    const failingAuditCollection = connection.db.collection(
      `stuck_adopt_e2e_failing_audit_${RUN}`,
    );
    await failingAuditCollection.insertOne({ _id: 'dup' as never });
    const failingService = new StuckReservationAdminService(
      new MongoStuckReservationsAdapter(deeplinkModel),
      {
        appendRequiredInTx: async (_input: unknown, tx: TransactionToken) => {
          await failingAuditCollection.insertOne(
            { _id: 'dup' as never },
            { session: mongoSessionOf(tx) },
          );
        },
      } as never,
      new MongoTransactionAdapter(connection),
    );

    await expect(failingService.autoClear()).rejects.toThrow();

    const after = await reservationCollection.findOne({ _id: id as never });
    expect(after?.status).toBe('provider_started');
    expect(after?.tracked_deeplink).toBeUndefined();
    expect(after?.provider_succeeded_at).toBeUndefined();
    await failingAuditCollection.drop().catch(() => undefined);
  });
});
