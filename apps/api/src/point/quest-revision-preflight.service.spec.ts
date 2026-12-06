import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { Offer } from 'src/offer/schemas/offer.schema';

import { PartnerRegistryService } from 'src/partner/partner-registry.service';

import {
  QUEST_REVISION_NOT_DRAFT,
  QUEST_REVISION_OFFERS_UNAVAILABLE,
  QUEST_REVISION_PARTNER_DISTRIBUTION_DELAY_INSUFFICIENT,
  QUEST_REVISION_PARTNER_DISTRIBUTION_MODE_REQUIRED,
  QUEST_REVISION_PARTNER_UNKNOWN,
  QUEST_REVISION_SOURCE_STALE,
  QUEST_REVISION_WINDOW_INVALID,
  QUEST_REVISION_WINDOW_OVERLAP,
} from './quest-revision-readiness';
import { QuestRevisionPreflightService } from './quest-revision-preflight.service';
import { QUEST_REVISION_PORT_PROVIDER } from './quest-revision.mongo.adapter';
import { Quest } from './schemas/quest.schema';

function query(result: unknown) {
  const value: Record<string, jest.Mock> = {};
  value.select = jest.fn(() => value);
  value.lean = jest.fn().mockResolvedValue(result);
  return value;
}

describe('QuestRevisionPreflightService', () => {
  let service: QuestRevisionPreflightService;
  let questModel: { exists: jest.Mock };
  let offerModel: { find: jest.Mock };
  let partnerRegistry: { getByKey: jest.Mock };

  const now = new Date('2099-07-01T00:00:00.000Z');

  beforeEach(async () => {
    questModel = {
      exists: jest.fn(),
    };
    offerModel = {
      find: jest.fn(),
    };
    partnerRegistry = {
      getByKey: jest.fn(),
    };
    const module = await Test.createTestingModule({
      providers: [
        QuestRevisionPreflightService,
        QUEST_REVISION_PORT_PROVIDER,
        { provide: getModelToken(Quest.name), useValue: questModel },
        { provide: getModelToken(Offer.name), useValue: offerModel },
        { provide: PartnerRegistryService, useValue: partnerRegistry },
      ],
    }).compile();
    service = module.get(QuestRevisionPreflightService);
  });

  function completeDraft() {
    const offerId = new Types.ObjectId();
    return {
      _id: new Types.ObjectId(),
      publication_status: 'draft',
      revision_of: new Types.ObjectId(),
      revision_source_campaign_revision: 2,
      revision_source_config_revision: 3,
      start_date: new Date('2099-08-01T00:00:00.000Z'),
      end_date: new Date('2099-08-31T23:59:59.999Z'),
      tasks: [
        {
          task_type: 'brand_purchase',
          offer: offerId,
          offer_id: 10,
          merchant_id: 20,
          enabled: true,
        },
        {
          task_type: 'friend_referral',
          enabled: true,
        },
      ],
    };
  }

  it('returns a clean snapshot receipt for a future draft with current lineage, active offers, and no overlap', async () => {
    const draft = completeDraft();
    const offerId = draft.tasks[0].offer;
    questModel.exists
      .mockResolvedValueOnce({ _id: draft.revision_of })
      .mockResolvedValueOnce(null);
    offerModel.find.mockReturnValue(
      query([{ _id: offerId, offer_id: 10, merchant_id: 20 }]),
    );

    await expect(service.evaluate(draft, now)).resolves.toEqual({
      checked: true,
      blockers: [],
    });

    expect(questModel.exists).toHaveBeenNthCalledWith(1, {
      _id: draft.revision_of,
      publication_status: { $ne: 'draft' },
      $and: [{ campaign_revision: 2 }, { config_revision: 3 }],
    });
    expect(offerModel.find).toHaveBeenCalledWith({
      _id: { $in: [offerId] },
      disabled: { $ne: true },
      status: { $nin: ['pending_review', 'rejected'] },
    });
    // Narrowed to the quest KIND. A revision inherits the kind of the quest it
    // revises, and only another GGQ may block a GGQ's window — sponsor quests
    // cover the same dates on purpose. `$in: [..., null]` because every quest
    // that predates the field is a GGQ.
    expect(questModel.exists).toHaveBeenNthCalledWith(2, {
      quest_type: { $in: ['ggq', null] },
      _id: { $ne: draft._id },
      publication_status: { $ne: 'draft' },
      start_date: { $lte: draft.end_date },
      end_date: { $gte: draft.start_date },
    });
  });

  it('blocks a disabled source-offer recovery row until Admin replaces or removes it', async () => {
    const draft = {
      ...completeDraft(),
      tasks: [
        {
          task_type: 'brand_purchase',
          enabled: false,
          source_offer_remediation_required: true,
        },
      ],
    };
    questModel.exists
      .mockResolvedValueOnce({ _id: draft.revision_of })
      .mockResolvedValueOnce(null);

    await expect(service.evaluate(draft, now)).resolves.toEqual({
      checked: true,
      blockers: [QUEST_REVISION_OFFERS_UNAVAILABLE],
    });
    expect(offerModel.find).not.toHaveBeenCalled();
  });

  it('matches a source at legacy revision zero when revision fields are zero or missing', async () => {
    const draft = {
      ...completeDraft(),
      revision_source_campaign_revision: 0,
      revision_source_config_revision: 0,
      tasks: [],
    };
    questModel.exists
      .mockResolvedValueOnce({ _id: draft.revision_of })
      .mockResolvedValueOnce(null);

    await expect(service.evaluate(draft, now)).resolves.toEqual({
      checked: true,
      blockers: [],
    });

    expect(questModel.exists).toHaveBeenNthCalledWith(1, {
      _id: draft.revision_of,
      publication_status: { $ne: 'draft' },
      $and: [
        {
          $or: [
            { campaign_revision: 0 },
            { campaign_revision: { $exists: false } },
          ],
        },
        {
          $or: [
            { config_revision: 0 },
            { config_revision: { $exists: false } },
          ],
        },
      ],
    });
    expect(offerModel.find).not.toHaveBeenCalled();
  });

  it.each([
    ['missing revision_of', { revision_of: undefined }],
    [
      'missing expected campaign revision',
      { revision_source_campaign_revision: undefined },
    ],
    [
      'negative expected config revision',
      { revision_source_config_revision: -1 },
    ],
  ])(
    'blocks stale lineage for %s without a source lookup',
    async (_label, patch) => {
      const draft = { ...completeDraft(), ...patch, tasks: [] };
      questModel.exists.mockResolvedValueOnce(null);

      await expect(service.evaluate(draft, now)).resolves.toEqual({
        checked: true,
        blockers: [QUEST_REVISION_SOURCE_STALE],
      });

      expect(questModel.exists).toHaveBeenCalledTimes(1);
      expect(questModel.exists).toHaveBeenCalledWith(
        expect.objectContaining({
          publication_status: { $ne: 'draft' },
          start_date: expect.any(Object),
        }),
      );
    },
  );

  it('blocks a draft when the exact source revisions no longer exist', async () => {
    const draft = { ...completeDraft(), tasks: [] };
    questModel.exists.mockResolvedValueOnce(null).mockResolvedValueOnce(null);

    await expect(service.evaluate(draft, now)).resolves.toEqual({
      checked: true,
      blockers: [QUEST_REVISION_SOURCE_STALE],
    });
  });

  it.each([
    [
      'started',
      {
        start_date: new Date('2099-07-01T00:00:00.000Z'),
        end_date: new Date('2099-08-01T00:00:00.000Z'),
      },
    ],
    [
      'empty',
      {
        start_date: new Date('2099-08-01T00:00:00.000Z'),
        end_date: new Date('2099-08-01T00:00:00.000Z'),
      },
    ],
    [
      'invalid',
      {
        start_date: 'not-a-date',
        end_date: new Date('2099-08-01T00:00:00.000Z'),
      },
    ],
  ])(
    'blocks a %s campaign window and skips the overlap query',
    async (_label, patch) => {
      const draft = { ...completeDraft(), ...patch, tasks: [] };
      questModel.exists.mockResolvedValueOnce({ _id: draft.revision_of });

      await expect(service.evaluate(draft, now)).resolves.toEqual({
        checked: true,
        blockers: [QUEST_REVISION_WINDOW_INVALID],
      });

      expect(questModel.exists).toHaveBeenCalledTimes(1);
    },
  );

  it('blocks non-draft snapshots even if the other preflight checks pass', async () => {
    const draft = {
      ...completeDraft(),
      publication_status: 'published',
      tasks: [],
    };
    questModel.exists
      .mockResolvedValueOnce({ _id: draft.revision_of })
      .mockResolvedValueOnce(null);

    await expect(service.evaluate(draft, now)).resolves.toEqual({
      checked: true,
      blockers: [QUEST_REVISION_NOT_DRAFT],
    });
  });

  it('ignores disabled brand tasks and deduplicates repeated active offer references', async () => {
    const draft = completeDraft();
    const offerId = draft.tasks[0].offer;
    draft.tasks = [
      draft.tasks[0],
      { ...draft.tasks[0] },
      {
        task_type: 'brand_purchase',
        offer: new Types.ObjectId(),
        offer_id: 30,
        merchant_id: 40,
        enabled: false,
      },
    ];
    questModel.exists
      .mockResolvedValueOnce({ _id: draft.revision_of })
      .mockResolvedValueOnce(null);
    offerModel.find.mockReturnValue(
      query([{ _id: offerId, offer_id: 10, merchant_id: 20 }]),
    );

    await expect(service.evaluate(draft, now)).resolves.toEqual({
      checked: true,
      blockers: [],
    });
    expect(offerModel.find).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: { $in: [offerId] },
      }),
    );
  });

  it('blocks stale provider identities even when the referenced offer is active', async () => {
    const draft: Record<string, any> = completeDraft();
    const offerId = draft.tasks[0].offer;
    draft.tasks[0].offer_id = 999;
    draft.tasks[0].merchant_id = 888;
    questModel.exists
      .mockResolvedValueOnce({ _id: draft.revision_of })
      .mockResolvedValueOnce(null);
    offerModel.find.mockReturnValue(
      query([{ _id: offerId, offer_id: 10, merchant_id: 20 }]),
    );

    await expect(service.evaluate(draft, now)).resolves.toEqual({
      checked: true,
      blockers: [QUEST_REVISION_OFFERS_UNAVAILABLE],
    });
  });

  it('blocks invalid, missing, disabled, pending, or rejected brand offer references', async () => {
    const draft: Record<string, any> = completeDraft();
    const unavailableOfferId = new Types.ObjectId();
    draft.tasks = [
      draft.tasks[0],
      {
        task_type: 'brand_purchase',
        offer: unavailableOfferId,
        offer_id: 30,
        merchant_id: 40,
        enabled: true,
      },
      {
        task_type: 'brand_purchase',
        offer: 'not-an-object-id',
        enabled: true,
      },
    ];
    questModel.exists
      .mockResolvedValueOnce({ _id: draft.revision_of })
      .mockResolvedValueOnce(null);
    offerModel.find.mockReturnValue(
      query([
        {
          _id: draft.tasks[0].offer,
          offer_id: 10,
          merchant_id: 20,
        },
      ]),
    );

    await expect(service.evaluate(draft, now)).resolves.toEqual({
      checked: true,
      blockers: [QUEST_REVISION_OFFERS_UNAVAILABLE],
    });
    expect(offerModel.find).toHaveBeenCalledWith({
      _id: {
        $in: [draft.tasks[0].offer, unavailableOfferId],
      },
      disabled: { $ne: true },
      status: { $nin: ['pending_review', 'rejected'] },
    });
  });

  it('blocks an inclusive overlap with any non-draft quest', async () => {
    const draft = { ...completeDraft(), tasks: [] };
    const competingQuestId = new Types.ObjectId();
    questModel.exists
      .mockResolvedValueOnce({ _id: draft.revision_of })
      .mockResolvedValueOnce({ _id: competingQuestId });

    await expect(service.evaluate(draft, now)).resolves.toEqual({
      checked: true,
      blockers: [QUEST_REVISION_WINDOW_OVERLAP],
    });
  });

  it('returns all independent snapshot blockers in a stable order', async () => {
    const draft = {
      ...completeDraft(),
      publication_status: 'published',
      revision_of: 'invalid',
      revision_source_campaign_revision: undefined,
      start_date: new Date('2099-06-01T00:00:00.000Z'),
      end_date: new Date('2099-05-01T00:00:00.000Z'),
      tasks: [
        {
          task_type: 'brand_purchase',
          offer: 'invalid',
          enabled: true,
        },
      ],
    };

    await expect(service.evaluate(draft, now)).resolves.toEqual({
      checked: true,
      blockers: [
        QUEST_REVISION_NOT_DRAFT,
        QUEST_REVISION_WINDOW_INVALID,
        QUEST_REVISION_SOURCE_STALE,
        QUEST_REVISION_OFFERS_UNAVAILABLE,
      ],
    });
    expect(questModel.exists).not.toHaveBeenCalled();
    expect(offerModel.find).not.toHaveBeenCalled();
  });

  it('propagates database failures instead of issuing a false readiness receipt', async () => {
    const draft = { ...completeDraft(), tasks: [] };
    questModel.exists.mockRejectedValueOnce(new Error('database unavailable'));

    await expect(service.evaluate(draft, now)).rejects.toThrow(
      'database unavailable',
    );
  });

  // #1060 Phase 8 — partner_action reward-distribution gate. The mandate is
  // that any quest carrying a partner_action task must publish with
  // `reward_distribution_mode='after_days'` AND a delay ≥ (max
  // settlement_hold_hours in days) + 7. The block below pins each side of
  // that check independently so a partial regression is visible.
  describe('given a partner_action task in the draft', () => {
    function partnerDraft(overrides: {
      mode?: string;
      delay?: number;
      partner_key?: string;
      action_key?: string;
    }) {
      const base = completeDraft();
      return {
        ...base,
        // Partner-action drafts are a Phase 8 shape; cast past the brand/
        // referral fixtures that `completeDraft` was typed against.
        tasks: [
          {
            task_type: 'partner_action',
            partner_key: overrides.partner_key ?? 'minipay',
            action_key: overrides.action_key ?? 'ecosystem_interaction',
            enabled: true,
          },
        ] as Array<Record<string, unknown>>,
        reward_distribution_mode: overrides.mode ?? 'after_days',
        reward_distribution_delay_days: overrides.delay ?? 8,
      } as ReturnType<typeof completeDraft> & {
        tasks: Array<Record<string, unknown>>;
        reward_distribution_mode: string;
        reward_distribution_delay_days: number;
      };
    }

    function stubLineageAndOverlap(draft: ReturnType<typeof partnerDraft>) {
      questModel.exists
        .mockResolvedValueOnce({ _id: draft.revision_of })
        .mockResolvedValueOnce(null);
      offerModel.find.mockReturnValue(query([]));
    }

    it('passes when mode=after_days and delay=8 covers a 24h settlement_hold + 7d safety pad', async () => {
      const draft = partnerDraft({ mode: 'after_days', delay: 8 });
      stubLineageAndOverlap(draft);
      partnerRegistry.getByKey.mockResolvedValue({
        partner_key: 'minipay',
        actions: [
          {
            action_key: 'ecosystem_interaction',
            settlement_hold_hours: 24,
          },
        ],
      });

      await expect(service.evaluate(draft, now)).resolves.toEqual({
        checked: true,
        blockers: [],
      });
      expect(partnerRegistry.getByKey).toHaveBeenCalledWith('minipay');
    });

    it('rejects a draft with reward_distribution_mode=campaign_end even when the delay would otherwise cover the hold', async () => {
      // Mandatory Phase 8 test: publish preflight rejects partner task with
      // mode=campaign_end. A campaign_end mode ignores delay entirely, so an
      // accepted partner event whose settlement window lands after the
      // campaign ends would mint under a stale (or worse, refunded) receipt.
      const draft = partnerDraft({ mode: 'campaign_end', delay: 30 });
      stubLineageAndOverlap(draft);
      partnerRegistry.getByKey.mockResolvedValue({
        partner_key: 'minipay',
        actions: [
          { action_key: 'ecosystem_interaction', settlement_hold_hours: 24 },
        ],
      });

      const result = await service.evaluate(draft, now);
      expect(result.blockers).toContain(
        QUEST_REVISION_PARTNER_DISTRIBUTION_MODE_REQUIRED,
      );
    });

    it('rejects an after_days draft when the delay is shorter than max(settlement_hold_days) + 7', async () => {
      // 24h hold rounds up to 1 day; safety pad is 7; so minimum delay is 8.
      // A 7-day delay is exactly one day short — the boundary condition
      // ops will hit first when trying to shrink the payout window.
      const draft = partnerDraft({ mode: 'after_days', delay: 7 });
      stubLineageAndOverlap(draft);
      partnerRegistry.getByKey.mockResolvedValue({
        partner_key: 'minipay',
        actions: [
          { action_key: 'ecosystem_interaction', settlement_hold_hours: 24 },
        ],
      });

      const result = await service.evaluate(draft, now);
      expect(result.blockers).toContain(
        QUEST_REVISION_PARTNER_DISTRIBUTION_DELAY_INSUFFICIENT,
      );
    });

    it('takes the max settlement_hold across all referenced action_keys when the same partner_key appears more than once', async () => {
      // Two partner_action tasks on the same partner: signup has 0h hold,
      // ecosystem_interaction has 48h. The effective delay floor is
      // ceil(48/24) + 7 = 9. Publishing at 8 must fail.
      const base = completeDraft();
      const draft = {
        ...base,
        tasks: [
          {
            task_type: 'partner_action',
            partner_key: 'minipay',
            action_key: 'signup',
            enabled: true,
          },
          {
            task_type: 'partner_action',
            partner_key: 'minipay',
            action_key: 'ecosystem_interaction',
            enabled: true,
          },
        ] as Array<Record<string, unknown>>,
        reward_distribution_mode: 'after_days',
        reward_distribution_delay_days: 8,
      } as ReturnType<typeof completeDraft> & {
        tasks: Array<Record<string, unknown>>;
        reward_distribution_mode: string;
        reward_distribution_delay_days: number;
      };
      stubLineageAndOverlap(draft);
      partnerRegistry.getByKey.mockResolvedValue({
        partner_key: 'minipay',
        actions: [
          { action_key: 'signup', settlement_hold_hours: 0 },
          { action_key: 'ecosystem_interaction', settlement_hold_hours: 48 },
        ],
      });

      const result = await service.evaluate(draft, now);
      expect(result.blockers).toContain(
        QUEST_REVISION_PARTNER_DISTRIBUTION_DELAY_INSUFFICIENT,
      );
    });

    it('refuses to publish when the partner_key is unknown to the registry rather than treating an unresolved hold as zero', async () => {
      // Regression guard: an admin typing `min1pay` instead of `minipay` MUST
      // NOT downgrade the settlement guard to 7 days by defaulting the hold
      // to zero. Fail-closed is the only safe posture here — that's the
      // whole point of the partner_action guard being on the money path.
      const draft = partnerDraft({
        mode: 'after_days',
        delay: 999,
        partner_key: 'min1pay',
      });
      stubLineageAndOverlap(draft);
      partnerRegistry.getByKey.mockResolvedValue(null);

      const result = await service.evaluate(draft, now);
      expect(result.blockers).toContain(QUEST_REVISION_PARTNER_UNKNOWN);
    });

    it('does not consult the partner registry when the draft has no enabled partner_action tasks', async () => {
      const base = completeDraft();
      const offerId = base.tasks[0].offer;
      const draft = {
        ...base,
        reward_distribution_mode: 'campaign_end',
        reward_distribution_delay_days: 0,
      };
      questModel.exists
        .mockResolvedValueOnce({ _id: draft.revision_of })
        .mockResolvedValueOnce(null);
      offerModel.find.mockReturnValue(
        query([{ _id: offerId, offer_id: 10, merchant_id: 20 }]),
      );

      await expect(service.evaluate(draft, now)).resolves.toEqual({
        checked: true,
        blockers: [],
      });
      // A brand-only quest must NOT be forced into after_days mode — that
      // guard only fires for drafts that actually carry a partner_action
      // task, otherwise every existing offer-based quest would fail preflight.
      expect(partnerRegistry.getByKey).not.toHaveBeenCalled();
    });
  });
});
