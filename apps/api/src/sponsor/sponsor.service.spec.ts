import { BadRequestException, ConflictException } from '@nestjs/common';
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
      adminActivity as never,
    );

    return {
      service,
      campaign,
      mission,
      adminActivity,
      invoiceModel,
      missionModel,
    };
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

  /*
   * #4938 (founder decision D12): a sponsor mission's destination is opened by
   * GET /go/:code for SaaS links, so it is a link an admin types that members
   * open. A partner tracking link there is refused before anything is read.
   */
  const PARTNER_LINK_REFUSAL =
    "destination_url is a partner tracking link. Partner links reach members only through GoGoCash's own tracked links, so use the merchant's own page or an in-app destination instead.";

  it('createMission refuses a partner tracking link as the destination (#4938)', async () => {
    const { service, campaign, missionModel } = build();
    const error = await service
      .createMission({
        campaign_id: String(campaign._id),
        title_th: 'Sponsored mission',
        cta_label_th: 'Go',
        creative_url: 'https://media.gogocash.co/sponsor/creative.webp',
        destination_url: 'https://invl.me/abc123',
        multiplier: 1,
      })
      .then(
        () => null,
        (thrown: unknown) => thrown,
      );
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({
      message: PARTNER_LINK_REFUSAL,
    });
    expect(missionModel.create).not.toHaveBeenCalled();
  });

  it('createMission still creates a mission whose destination is a normal https page (#4938)', async () => {
    const { service, campaign, missionModel } = build();
    await service.createMission({
      campaign_id: String(campaign._id),
      title_th: 'Sponsored mission',
      cta_label_th: 'Go',
      creative_url: 'https://media.gogocash.co/sponsor/creative.webp',
      destination_url: 'https://app.example-saas.com/signup',
      multiplier: 1,
    });
    expect(missionModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        destination_url: 'https://app.example-saas.com/signup',
      }),
    );
  });

  it('createMission refuses a destination too long to check (#4938 review L3)', async () => {
    const { service, campaign, missionModel } = build();
    const base = 'https://app.example-saas.com/signup?q=';
    const error = await service
      .createMission({
        campaign_id: String(campaign._id),
        title_th: 'Sponsored mission',
        cta_label_th: 'Go',
        creative_url: 'https://media.gogocash.co/sponsor/creative.webp',
        destination_url: `${base}${'a'.repeat(4097 - base.length)}`,
        multiplier: 1,
      })
      .then(
        () => null,
        (thrown: unknown) => thrown,
      );
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({
      message:
        'destination_url is longer than 4096 characters, too long to check for a partner tracking link.',
    });
    expect(missionModel.create).not.toHaveBeenCalled();
  });

  it('createMission refuses a destination with too many links to check (#5143 F1)', async () => {
    const { service, campaign, missionModel } = build();
    const links = Array.from(
      { length: 17 },
      (_, index) => `k${index}=//shop${index}.example.org/p`,
    ).join('&');
    const error = await service
      .createMission({
        campaign_id: String(campaign._id),
        title_th: 'Sponsored mission',
        cta_label_th: 'Go',
        creative_url: 'https://media.gogocash.co/sponsor/creative.webp',
        destination_url: `https://app.example-saas.com/signup?${links}`,
        multiplier: 1,
      })
      .then(
        () => null,
        (thrown: unknown) => thrown,
      );
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({
      message:
        'destination_url carries more than 16 links inside it, too many to check for a partner tracking link.',
    });
    expect(missionModel.create).not.toHaveBeenCalled();
  });
});
