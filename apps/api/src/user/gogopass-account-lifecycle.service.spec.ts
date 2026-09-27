import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import { GoGoPassBillingEvent } from 'src/customer-billing/schemas/gogopass-billing-ledger.schema';
import { GoGoPassEnrollmentPermit } from 'src/customer-billing/schemas/gogopass-enrollment-permit.schema';
import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';

function lean<T>(result: T) {
  const query = {
    exec: jest.fn().mockResolvedValue(result),
    lean: jest.fn(),
    select: jest.fn(),
  };
  query.lean.mockReturnValue(query);
  query.select.mockReturnValue(query);
  return query;
}

async function makeService(membership: Record<string, unknown> | null = null) {
  const membershipModel = {
    findOne: jest.fn().mockReturnValue(lean(membership)),
    updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
  };
  const permitModel = {
    updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
  };
  const ledgerModel = {
    updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
  };
  const module = await Test.createTestingModule({
    providers: [
      GoGoPassAccountLifecycleService,
      { provide: getModelToken(Membership.name), useValue: membershipModel },
      {
        provide: getModelToken(GoGoPassEnrollmentPermit.name),
        useValue: permitModel,
      },
      {
        provide: getModelToken(GoGoPassBillingEvent.name),
        useValue: ledgerModel,
      },
    ],
  }).compile();
  return {
    ledgerModel,
    membershipModel,
    permitModel,
    service: module.get(GoGoPassAccountLifecycleService),
  };
}

describe('GoGoPassAccountLifecycleService', () => {
  it('terminates local entitlement, releases a reservation, and preserves an activated pilot seat', async () => {
    const { membershipModel, permitModel, service } = await makeService();
    const userId = new Types.ObjectId();
    const now = new Date('2026-08-10T00:00:00.000Z');

    await service.prepareAnonymization(userId, now);

    expect(membershipModel.updateOne).toHaveBeenCalledWith(
      { source: 'revenuecat', user_id: userId },
      {
        $min: { benefits_terminated_at: now, end_date: now },
        $set: expect.objectContaining({
          last_verified_at: now,
          provider_status: 'account_deleted',
          status: 'expired',
          will_renew: false,
        }),
        $unset: expect.objectContaining({
          provider_app_user_id: '',
          provider_management_url: '',
        }),
      },
    );
    expect(permitModel.updateMany).toHaveBeenNthCalledWith(
      1,
      { status: 'reserved', user_id: userId },
      expect.objectContaining({
        $set: { status: 'available' },
        $unset: expect.objectContaining({ user_id: '', app_user_id: '' }),
      }),
    );
    expect(permitModel.updateMany).toHaveBeenNthCalledWith(
      2,
      {
        status: 'purchase_started',
        user_id: userId,
      },
      expect.objectContaining({
        $push: {
          reconciliation_history: {
            $each: [
              {
                action: 'released_on_account_purge',
                at: now,
              },
            ],
            $slice: -20,
          },
        },
        $set: { status: 'available' },
        $unset: expect.objectContaining({
          user_id: '',
          app_user_id: '',
          purchase_started_at: '',
        }),
      }),
    );
    expect(permitModel.updateMany).toHaveBeenNthCalledWith(
      3,
      {
        status: 'activated',
        user_id: userId,
      },
      {
        $unset: expect.objectContaining({
          user_id: '',
          app_user_id: '',
          reservation_attempt_id: '',
        }),
      },
    );
  });

  it('pseudonymizes the billing ledger by dropping the member link, keeping the accounting rows', async () => {
    const appUserId = '11111111-2222-4333-8444-555555555555';
    const { ledgerModel, membershipModel, service } = await makeService({
      provider_app_user_id: appUserId,
    });
    const userId = new Types.ObjectId();

    await service.prepareAnonymization(userId, new Date());

    expect(membershipModel.findOne).toHaveBeenCalledWith({
      source: 'revenuecat',
      user_id: userId,
    });
    expect(ledgerModel.updateMany).toHaveBeenCalledWith(
      { $or: [{ user_id: userId }, { app_user_id: appUserId }] },
      { $unset: { app_user_id: '', user_id: '' } },
    );
    // The link is read before the membership update unsets it.
    expect(membershipModel.findOne.mock.invocationCallOrder[0]).toBeLessThan(
      membershipModel.updateOne.mock.invocationCallOrder[0],
    );
  });

  it('pseudonymizes by member id alone when there is no RevenueCat membership', async () => {
    const { ledgerModel, service } = await makeService(null);
    const userId = new Types.ObjectId();

    await service.prepareAnonymization(userId, new Date());

    expect(ledgerModel.updateMany).toHaveBeenCalledWith(
      { $or: [{ user_id: userId }] },
      { $unset: { app_user_id: '', user_id: '' } },
    );
  });

  it('persists an explicit benefit-termination cutoff on memberships', () => {
    expect(MembershipSchema.path('benefits_terminated_at')).toBeDefined();
    expect(MembershipSchema.path('benefits_terminated_at')?.instance).toBe(
      'Date',
    );
  });
});
