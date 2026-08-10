import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import { GoGoPassEnrollmentPermit } from 'src/customer-billing/schemas/gogopass-enrollment-permit.schema';
import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';

describe('GoGoPassAccountLifecycleService', () => {
  it('terminates local entitlement, releases a reservation, and preserves an activated pilot seat', async () => {
    const membershipModel = {
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };
    const permitModel = {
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
      ],
    }).compile();
    const service = module.get(GoGoPassAccountLifecycleService);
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

  it('persists an explicit benefit-termination cutoff on memberships', () => {
    expect(MembershipSchema.path('benefits_terminated_at')).toBeDefined();
    expect(MembershipSchema.path('benefits_terminated_at')?.instance).toBe(
      'Date',
    );
  });
});
