import { ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';

import { SponsorService } from './sponsor.service';

describe('SponsorService (admin CRUD gates)', () => {
  function build(overrides?: {
    campaignStatus?: string;
    slotException?: boolean;
    missionStatus?: string;
    badgeRequired?: boolean;
  }) {
    const campaignId = new Types.ObjectId();
    const missionId = new Types.ObjectId();

    const campaign = {
      _id: campaignId,
      status: overrides?.campaignStatus ?? 'pending_payment',
      slot_exception_unpaid_live: overrides?.slotException ?? false,
      save: jest.fn().mockResolvedValue(undefined),
    };

    const mission = {
      _id: missionId,
      campaign_id: campaignId,
      status: overrides?.missionStatus ?? 'approved',
      sponsored_badge_required: overrides?.badgeRequired ?? true,
      save: jest.fn().mockResolvedValue(undefined),
    };

    const accountModel = {
      findById: jest.fn(),
      find: jest.fn(),
      create: jest.fn(),
    };
    const campaignModel = {
      findById: jest.fn().mockResolvedValue(campaign),
      find: jest.fn(),
      create: jest.fn(),
    };
    const missionModel = {
      findById: jest.fn().mockResolvedValue(mission),
      find: jest.fn(),
      create: jest.fn(),
    };
    const linkModel = { findById: jest.fn(), create: jest.fn() };
    const eventModel = {
      find: jest.fn().mockReturnValue({
        sort: () => ({
          limit: () => ({
            lean: () => ({
              exec: async () => [
                {
                  type: 'click',
                  click_id: 'clk_1',
                  user_id_internal: 'user_secret',
                  user_ref: 'u:hash',
                  billable: false,
                },
              ],
            }),
          }),
        }),
      }),
    };
    const invoiceModel = {
      findById: jest.fn(),
      find: jest.fn(),
      create: jest.fn(),
      findOne: jest.fn(),
    };
    const adminActivity = { append: jest.fn().mockResolvedValue(undefined) };

    const service = new SponsorService(
      accountModel as never,
      campaignModel as never,
      missionModel as never,
      linkModel as never,
      eventModel as never,
      invoiceModel as never,
      {} as never,
      adminActivity as never,
    );

    return { service, campaign, mission, adminActivity, invoiceModel };
  }

  it('live unpaid without exception → 409 MISSION_SLOT_UNPAID', async () => {
    const { service } = build({
      campaignStatus: 'pending_payment',
      slotException: false,
      missionStatus: 'approved',
    });
    await expect(
      service.transitionMission(new Types.ObjectId().toHexString(), 'live'),
    ).rejects.toBeInstanceOf(ConflictException);
    try {
      await service.transitionMission(
        new Types.ObjectId().toHexString(),
        'live',
      );
    } catch (error) {
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'MISSION_SLOT_UNPAID',
      });
    }
  });

  it('live unpaid + exception → allows and audits', async () => {
    const { service, campaign, mission, adminActivity } = build({
      campaignStatus: 'pending_payment',
      slotException: false,
      missionStatus: 'approved',
    });
    const actor = { id: 'admin1', label: 'Kunanon', role: 'superadmin' };
    const result = await service.transitionMission(
      String(mission._id),
      'live',
      {
        exception: true,
        actor,
      },
    );
    expect(result.status).toBe('live');
    expect(campaign.slot_exception_unpaid_live).toBe(true);
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'sponsor_live_unpaid_exception',
        actor_id: 'admin1',
      }),
    );
  });

  it('live with sponsored_badge_required false → 409 MISSION_BADGE_REQUIRED', async () => {
    const { service } = build({
      campaignStatus: 'paid',
      missionStatus: 'approved',
      badgeRequired: false,
    });
    try {
      await service.transitionMission(
        new Types.ObjectId().toHexString(),
        'live',
      );
      fail('expected ConflictException');
    } catch (error) {
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'MISSION_BADGE_REQUIRED',
      });
    }
  });

  it('listEvents strips user_id_internal and user_ref', async () => {
    const { service } = build();
    const rows = await service.listEvents(10);
    expect(rows).toHaveLength(1);
    expect(rows[0]).not.toHaveProperty('user_id_internal');
    expect(rows[0]).not.toHaveProperty('user_ref');
    expect(rows[0].click_id).toBe('clk_1');
  });

  it('CPA invoice mark-paid before issued → 409 CPA_INVOICE_REQUIRES_ISSUED', async () => {
    const { service, invoiceModel } = build();
    invoiceModel.findById = jest.fn().mockResolvedValue({
      _id: new Types.ObjectId(),
      kind: 'cpa',
      status: 'pending_signoff',
    });
    try {
      await service.markInvoicePaid(new Types.ObjectId().toHexString());
      fail('expected ConflictException');
    } catch (error) {
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'CPA_INVOICE_REQUIRES_ISSUED',
      });
    }
  });

  it('CPA invoice mark-paid when issued → paid', async () => {
    const { service, invoiceModel } = build();
    const invoice = {
      _id: new Types.ObjectId(),
      kind: 'cpa',
      status: 'issued',
      campaign_id: new Types.ObjectId(),
      save: jest.fn().mockResolvedValue(undefined),
    };
    invoiceModel.findById = jest.fn().mockResolvedValue(invoice);
    const result = await service.markInvoicePaid(String(invoice._id));
    expect(result.status).toBe('paid');
    expect(invoice.save).toHaveBeenCalled();
  });
});
