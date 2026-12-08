import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Types } from 'mongoose';

import type { AdminGeoAccess } from 'src/admin/scope/admin-geo-scope';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { MongoOfferCouponWriteAdapter } from './offer-coupon-write.mongo.adapter';
import { OfferService } from './offer.service';

/*
 * #3960 (1 Nov ready check, item 2): a brand coupon's discount, cap and
 * quantity are money settings, so each create, edit and delete and its
 * Platform activity event share one transaction, as a tier's and a plan's do
 * (#5594): a lost event aborts the save, and a save that fails records
 * nothing.
 */

const couponId = new Types.ObjectId('65f0c0ffee1234567890abcd');
const offerId = new Types.ObjectId('65f0c0ffee1234567890abcf');
const actor = { id: '65f0c0ffee1234567890abce', label: 'ops' };
const archiver = { adminId: actor.id, adminEmail: 'ops@gogocash.co' };
/** A country-scoped admin: the saves read the offer's countries first. */
const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

/** A lean query as Mongoose chains it, answering `result`. */
function query(result: unknown) {
  const chain = {
    select: jest.fn(),
    session: jest.fn(),
    lean: jest.fn(),
    exec: jest.fn().mockResolvedValue(result),
    then: (
      resolve: (value: unknown) => unknown,
      reject: (error: unknown) => unknown,
    ) => Promise.resolve(result).then(resolve, reject),
  };
  chain.select.mockReturnValue(chain);
  chain.session.mockReturnValue(chain);
  chain.lean.mockReturnValue(chain);
  return chain;
}

/** A session whose `withTransaction` answers with the body's value. */
function transactionSession() {
  return {
    withTransaction: jest.fn(async (work: () => Promise<unknown>) => work()),
    endSession: jest.fn().mockResolvedValue(undefined),
  };
}

/**
 * OfferService built positionally, as offer-geo-scope.spec.ts builds it. The
 * constructor takes no model (#6463 Part 18): the stand-in models sit under the
 * ports `withPorts` sets.
 */
function offerServiceOver() {
  return new OfferService(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
}

describe('OfferService brand coupon saves, with their event (#3960)', () => {
  let session: ReturnType<typeof transactionSession>;
  let startSession: jest.Mock;
  let appendRequired: jest.Mock;
  let append: jest.Mock;
  let recordedSessions: unknown[];

  beforeEach(() => {
    session = transactionSession();
    startSession = jest.fn().mockResolvedValue(session);
    recordedSessions = [];
    appendRequired = jest.fn(async (_entry: unknown, tx: TransactionToken) => {
      recordedSessions.push(mongoSessionOf(tx));
    });
    append = jest.fn().mockResolvedValue(undefined);
  });

  /**
   * The coupon write port over the stand-in models, and the transaction port
   * over a connection whose session is the stand-in one (#6463 Part 15):
   * property-injected in Nest, so set them the same way.
   */
  function withPorts(
    service: OfferService,
    couponModel: Record<string, unknown>,
    offerModel: Record<string, unknown> = {},
  ): OfferService {
    Object.assign(service, {
      couponWrites: new MongoOfferCouponWriteAdapter(
        couponModel as never,
        offerModel as never,
      ),
      transactions: new MongoTransactionAdapter({ startSession } as never),
    });
    return service;
  }

  function serviceOver(
    couponModel: Record<string, unknown>,
    offerModel: Record<string, unknown> = {},
  ) {
    const service = offerServiceOver();
    // Property-injected in Nest (offer.service.ts), so set it the same way.
    Object.assign(service, {
      adminActivity: { append, appendRequiredInTx: appendRequired },
    });
    return withPorts(service, couponModel, offerModel);
  }

  const body = () => ({
    name: 'TENOFF',
    code: 'TEN',
    offer_id: offerId.toHexString(),
    discount: '15',
  });

  describe('create (no id)', () => {
    const stored = { _id: couponId, name: 'TENOFF', code: 'TEN', discount: 15 };
    const created = { _id: couponId, toObject: () => ({ ...stored }) };

    it('creates the coupon and records brand_coupon.created in one transaction', async () => {
      const create = jest.fn().mockResolvedValue([created]);
      const service = serviceOver({ create });

      // The port answers the created coupon as a plain row (#6463 Part 15).
      await expect(
        service.updateCoupon(body() as never, undefined, actor),
      ).resolves.toEqual(created.toObject());

      expect(create).toHaveBeenCalledTimes(1);
      expect(create).toHaveBeenCalledWith(
        [expect.objectContaining({ name: 'TENOFF', discount: 15 })],
        { session },
      );
      expect(appendRequired).toHaveBeenCalledTimes(1);
      expect(appendRequired).toHaveBeenCalledWith(
        {
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: 'ops',
          action: 'brand_coupon.created',
          entity_type: 'brand_coupon',
          entity_id: couponId.toHexString(),
          summary:
            'discount (none) → 15; name (none) → TENOFF; code (none) → TEN',
          metadata: {
            changes: [
              { field: 'discount', from: null, to: 15 },
              { field: 'name', from: null, to: 'TENOFF' },
              { field: 'code', from: null, to: 'TEN' },
            ],
          },
        },
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(recordedSessions).toEqual([session]);
      expect(append).not.toHaveBeenCalled();
      expect(session.withTransaction).toHaveBeenCalledTimes(1);
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('fails the save when its event cannot be written, and still ends the session', async () => {
      const lost = new Error('activity insert failed');
      appendRequired.mockRejectedValue(lost);
      const create = jest.fn().mockResolvedValue([created]);
      const service = serviceOver({ create });

      await expect(
        service.updateCoupon(body() as never, undefined, actor),
      ).rejects.toBe(lost);

      // The create ran in the session the failed event aborts.
      expect(create).toHaveBeenCalledWith(expect.any(Array), { session });
      expect(append).not.toHaveBeenCalled();
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('refuses a call with no admin identity before anything is read or written', async () => {
      const create = jest.fn().mockResolvedValue([created]);
      const service = serviceOver({ create });

      await expect(
        service.updateCoupon(body() as never, undefined, undefined),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(startSession).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
      expect(appendRequired).not.toHaveBeenCalled();
      expect(append).not.toHaveBeenCalled();
    });

    it('refuses to save when Platform activity is not wired, so no coupon goes unlogged', async () => {
      const create = jest.fn().mockResolvedValue([created]);
      const service = withPorts(offerServiceOver(), { create });

      await expect(
        service.updateCoupon(body() as never, undefined, actor),
      ).rejects.toThrow('Platform activity');

      expect(startSession).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    });
  });

  describe('edit (an id)', () => {
    const before = {
      _id: couponId,
      name: 'TENOFF',
      code: 'TEN',
      discount: 10,
    };

    function couponModelWith(stored: unknown, after: unknown) {
      const read = query(stored);
      const saved =
        after === null
          ? null
          : {
              _id: couponId,
              toObject: () => ({ ...(after as Record<string, unknown>) }),
            };
      return {
        read,
        saved,
        model: {
          findById: jest.fn().mockReturnValue(read),
          findByIdAndUpdate: jest.fn().mockResolvedValue(saved),
        },
      };
    }

    const editBody = () => ({ ...body(), id: couponId.toHexString() });

    it('reads, saves and records brand_coupon.updated in one transaction', async () => {
      const coupons = couponModelWith(before, { ...before, discount: 15 });
      const service = serviceOver(coupons.model);

      // The port answers the saved coupon as a plain row (#6463 Part 15).
      await expect(
        service.updateCoupon(editBody() as never, undefined, actor),
      ).resolves.toEqual(coupons.saved?.toObject());

      expect(coupons.model.findById).toHaveBeenCalledWith(couponId);
      expect(coupons.read.session).toHaveBeenCalledWith(session);
      expect(coupons.model.findByIdAndUpdate).toHaveBeenCalledWith(
        couponId,
        { $set: expect.objectContaining({ discount: 15, name: 'TENOFF' }) },
        { returnDocument: 'after', session },
      );
      expect(appendRequired).toHaveBeenCalledTimes(1);
      expect(appendRequired).toHaveBeenCalledWith(
        {
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: 'ops',
          action: 'brand_coupon.updated',
          entity_type: 'brand_coupon',
          entity_id: couponId.toHexString(),
          summary: 'discount 10 → 15',
          metadata: { changes: [{ field: 'discount', from: 10, to: 15 }] },
        },
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(recordedSessions).toEqual([session]);
      expect(append).not.toHaveBeenCalled();
      expect(session.withTransaction).toHaveBeenCalledTimes(1);
      expect(session.endSession).toHaveBeenCalledTimes(1);
      // The before values are read in the transaction, before the save
      // replaces them, and the event follows the save.
      const order = (mock: jest.Mock) => mock.mock.invocationCallOrder[0];
      expect(order(session.withTransaction)).toBeLessThan(
        order(coupons.read.exec),
      );
      expect(order(coupons.read.exec)).toBeLessThan(
        order(coupons.model.findByIdAndUpdate),
      );
      expect(order(coupons.model.findByIdAndUpdate)).toBeLessThan(
        order(appendRequired),
      );
    });

    it('records nothing for a save that changes nothing', async () => {
      const coupons = couponModelWith(before, before);
      const service = serviceOver(coupons.model);

      // The port answers the saved coupon as a plain row (#6463 Part 15).
      await expect(
        service.updateCoupon(
          { ...editBody(), discount: '10' } as never,
          undefined,
          actor,
        ),
      ).resolves.toEqual(coupons.saved?.toObject());

      expect(coupons.model.findByIdAndUpdate).toHaveBeenCalledTimes(1);
      expect(appendRequired).not.toHaveBeenCalled();
      expect(append).not.toHaveBeenCalled();
    });

    it('fails the save when its event cannot be written, and still ends the session', async () => {
      const lost = new Error('activity insert failed');
      appendRequired.mockRejectedValue(lost);
      const coupons = couponModelWith(before, { ...before, discount: 15 });
      const service = serviceOver(coupons.model);

      await expect(
        service.updateCoupon(editBody() as never, undefined, actor),
      ).rejects.toBe(lost);

      expect(coupons.model.findByIdAndUpdate).toHaveBeenCalledWith(
        couponId,
        expect.any(Object),
        { returnDocument: 'after', session },
      );
      expect(append).not.toHaveBeenCalled();
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('answers as before (null) and records nothing for an id that names no coupon', async () => {
      const coupons = couponModelWith(null, null);
      const service = serviceOver(coupons.model);

      await expect(
        service.updateCoupon(editBody() as never, undefined, actor),
      ).resolves.toBeNull();

      expect(appendRequired).not.toHaveBeenCalled();
      expect(append).not.toHaveBeenCalled();
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('refuses a call with no admin identity before anything is read or written', async () => {
      const coupons = couponModelWith(before, { ...before, discount: 15 });
      const service = serviceOver(coupons.model);

      await expect(
        service.updateCoupon(editBody() as never, undefined, {
          id: ' ',
          label: 'ops',
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(startSession).not.toHaveBeenCalled();
      expect(coupons.model.findById).not.toHaveBeenCalled();
      expect(coupons.model.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(appendRequired).not.toHaveBeenCalled();
    });

    it('refuses a country admin with no identity before the offer or the coupon is read', async () => {
      const coupons = couponModelWith(before, { ...before, discount: 15 });
      const offers = {
        findById: jest
          .fn()
          .mockReturnValue(query({ _id: offerId, countries_iso: ['TH'] })),
      };
      const service = serviceOver(coupons.model, offers);

      await expect(
        service.updateCoupon(editBody() as never, TH_ACCESS, undefined),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(offers.findById).not.toHaveBeenCalled();
      expect(startSession).not.toHaveBeenCalled();
      expect(coupons.model.findById).not.toHaveBeenCalled();
      expect(coupons.model.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(appendRequired).not.toHaveBeenCalled();
    });
  });

  describe('delete (archive)', () => {
    function couponModelWith(archived: unknown, exists: unknown) {
      const existsRead = query(exists);
      return {
        existsRead,
        model: {
          findOneAndUpdate: jest.fn().mockResolvedValue(archived),
          exists: jest.fn().mockReturnValue(existsRead),
        },
      };
    }

    it('archives and records brand_coupon.archived in one transaction', async () => {
      const coupons = couponModelWith({ _id: couponId }, null);
      const service = serviceOver(coupons.model);

      await expect(
        service.archiveCoupon(couponId.toHexString(), archiver),
      ).resolves.toEqual({
        alreadyArchived: false,
        archived: true,
        id: couponId.toHexString(),
        message: 'Coupon deleted successfully.',
      });

      expect(coupons.model.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: couponId, archived_at: { $exists: false } },
        {
          $set: {
            archived_at: expect.any(Date),
            archived_by_admin_id: actor.id,
            archived_by_admin_email: 'ops@gogocash.co',
            disabled: true,
          },
        },
        { returnDocument: 'after', session },
      );
      const archivedAt = (
        coupons.model.findOneAndUpdate.mock.calls[0][1] as {
          $set: { archived_at: Date };
        }
      ).$set.archived_at;
      expect(appendRequired).toHaveBeenCalledTimes(1);
      expect(appendRequired).toHaveBeenCalledWith(
        {
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: 'ops@gogocash.co',
          action: 'brand_coupon.archived',
          entity_type: 'brand_coupon',
          entity_id: couponId.toHexString(),
          summary: 'Archived brand coupon',
          metadata: {
            changes: [
              {
                field: 'archived_at',
                from: null,
                to: archivedAt.toISOString(),
              },
            ],
          },
        },
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(recordedSessions).toEqual([session]);
      expect(coupons.model.exists).not.toHaveBeenCalled();
      expect(append).not.toHaveBeenCalled();
      expect(session.withTransaction).toHaveBeenCalledTimes(1);
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('fails the delete when its event cannot be written, and still ends the session', async () => {
      const lost = new Error('activity insert failed');
      appendRequired.mockRejectedValue(lost);
      const coupons = couponModelWith({ _id: couponId }, null);
      const service = serviceOver(coupons.model);

      await expect(
        service.archiveCoupon(couponId.toHexString(), archiver),
      ).rejects.toBe(lost);

      // The archive ran in the session the failed event aborts.
      expect(coupons.model.findOneAndUpdate).toHaveBeenCalledWith(
        expect.any(Object),
        expect.any(Object),
        { returnDocument: 'after', session },
      );
      expect(append).not.toHaveBeenCalled();
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('records nothing for a coupon that was already deleted, and reads it in the same transaction', async () => {
      const coupons = couponModelWith(null, { _id: couponId });
      const service = serviceOver(coupons.model);

      await expect(
        service.archiveCoupon(couponId.toHexString(), archiver),
      ).resolves.toEqual({
        alreadyArchived: true,
        archived: true,
        id: couponId.toHexString(),
        message: 'Coupon was already deleted.',
      });

      expect(coupons.model.exists).toHaveBeenCalledWith({ _id: couponId });
      expect(coupons.existsRead.session).toHaveBeenCalledWith(session);
      expect(appendRequired).not.toHaveBeenCalled();
      expect(append).not.toHaveBeenCalled();
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('answers 404 and records nothing for an unknown coupon', async () => {
      const coupons = couponModelWith(null, null);
      const service = serviceOver(coupons.model);

      await expect(
        service.archiveCoupon(couponId.toHexString(), archiver),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(appendRequired).not.toHaveBeenCalled();
      expect(append).not.toHaveBeenCalled();
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('refuses a call with no admin identity before anything is read or written', async () => {
      const coupons = couponModelWith({ _id: couponId }, null);
      const service = serviceOver(coupons.model);

      await expect(
        service.archiveCoupon(couponId.toHexString(), {
          adminId: '',
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(startSession).not.toHaveBeenCalled();
      expect(coupons.model.findOneAndUpdate).not.toHaveBeenCalled();
      expect(appendRequired).not.toHaveBeenCalled();
    });

    it('refuses a country admin with no identity before the coupon or its offer is read', async () => {
      const coupons = couponModelWith({ _id: couponId }, null);
      const storedCoupon = jest
        .fn()
        .mockReturnValue(query({ _id: couponId, offer_id: offerId }));
      const offers = {
        findById: jest
          .fn()
          .mockReturnValue(query({ _id: offerId, countries_iso: ['TH'] })),
      };
      const service = serviceOver(
        { ...coupons.model, findById: storedCoupon },
        offers,
      );

      await expect(
        service.archiveCoupon(
          couponId.toHexString(),
          { adminId: '' },
          TH_ACCESS,
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(storedCoupon).not.toHaveBeenCalled();
      expect(offers.findById).not.toHaveBeenCalled();
      expect(startSession).not.toHaveBeenCalled();
      expect(coupons.model.findOneAndUpdate).not.toHaveBeenCalled();
      expect(appendRequired).not.toHaveBeenCalled();
    });

    it('refuses to delete when Platform activity is not wired, so no delete goes unlogged', async () => {
      const coupons = couponModelWith({ _id: couponId }, null);
      const service = withPorts(offerServiceOver(), coupons.model);

      await expect(
        service.archiveCoupon(couponId.toHexString(), archiver),
      ).rejects.toThrow('Platform activity');

      expect(startSession).not.toHaveBeenCalled();
      expect(coupons.model.findOneAndUpdate).not.toHaveBeenCalled();
    });
  });
});
