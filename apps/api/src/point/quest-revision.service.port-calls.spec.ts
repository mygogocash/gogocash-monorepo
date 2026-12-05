import { Types } from 'mongoose';

import type { QuestRevisionPreflightService } from './quest-revision-preflight.service';
import type { QuestRevisionPort } from './quest-revision.port';
import { QuestRevisionService } from './quest-revision.service';
import type { QuestTaskCatalogService } from './quest-task-catalog.service';

/**
 * #6403 Part 13b-2: the ids the revision service asks QuestRevisionPort for.
 * The service spec's model stubs answer the same rows for any id, so these
 * tests pin the requested ids on a port stand-in.
 */
describe('QuestRevisionService port requests (#6403 Part 13b-2)', () => {
  const originalEnv = process.env;
  const actorId = new Types.ObjectId().toHexString();
  const input = {
    request_key: 'quest-revision:port-calls',
    expected_campaign_revision: 2,
    expected_config_revision: 3,
    start_date: new Date('2099-08-01T00:00:00.000Z'),
    end_date: new Date('2099-08-31T23:59:59.999Z'),
    reason: 'Prepare the next campaign',
  };

  let port: Record<keyof QuestRevisionPort, jest.Mock>;
  let catalog: { getAdminCatalog: jest.Mock };
  let service: QuestRevisionService;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      QUEST_REVISION_WORKFLOW_ENABLED: 'true',
      QUEST_REVISION_PUBLISH_READY: 'true',
      QUEST_TASK_V2_ENABLED: 'true',
    };
    port = {
      sourceAtRevisions: jest.fn().mockResolvedValue(true),
      publishedQuestOverlapping: jest.fn().mockResolvedValue(false),
      activeApprovedOfferIdentities: jest.fn().mockResolvedValue([]),
      questById: jest.fn().mockResolvedValue(null),
      revisionOwners: jest.fn(),
      insertRevisionDraft: jest.fn(async (draft: Record<string, unknown>) => ({
        outcome: 'upserted',
        row: draft,
      })),
      publishDraft: jest.fn(),
      latestRevisionOf: jest.fn().mockResolvedValue(null),
    };
    catalog = { getAdminCatalog: jest.fn() };
    service = new QuestRevisionService(
      port as unknown as QuestRevisionPort,
      catalog as unknown as QuestTaskCatalogService,
      {
        evaluate: jest.fn(),
      } as unknown as QuestRevisionPreflightService,
    );
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  function source(id: Types.ObjectId, tasks: Array<Record<string, unknown>>) {
    return {
      _id: id,
      campaign_revision: 2,
      config_revision: 3,
      reward_model: 'legacy_v1',
      start_date: new Date('2026-07-01T00:00:00.000Z'),
      end_date: new Date('2026-07-31T23:59:59.999Z'),
      status: 'open',
      rewards: [{ rank: 1, reward: 1200, currency: 'THB' }],
      tasks,
    };
  }

  function requestedIds(mock: jest.Mock) {
    return mock.mock.calls.map(([ids]: [Types.ObjectId[]]) =>
      ids.map((id) => id.toHexString()),
    );
  }

  it('publishRevision reads the draft it was asked to publish', async () => {
    const questId = new Types.ObjectId();

    await expect(
      service.publishRevision(
        questId.toHexString(),
        {
          request_key: 'quest-revision-publish:port-calls',
          expected_campaign_revision: 1,
          expected_config_revision: 1,
        },
        actorId,
      ),
    ).rejects.toMatchObject({ status: 404 });
    expect(port.questById.mock.calls.map(([id]) => String(id))).toStrictEqual([
      questId.toHexString(),
    ]);
  });

  it('createRevision asks for the offers of the source quest stored brand tasks', async () => {
    const sourceId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    port.questById.mockResolvedValueOnce(null).mockResolvedValueOnce(
      source(sourceId, [
        {
          offer: offerId,
          offer_id: 999,
          merchant_id: 888,
          extra_point: 50,
          enabled: true,
          wording: 'Buy from Traveloka',
          sort_order: 0,
        },
      ]),
    );

    await service.createRevision(sourceId.toHexString(), input, actorId);

    expect(requestedIds(port.activeApprovedOfferIdentities)).toStrictEqual([
      [offerId.toHexString()],
    ]);
    expect(catalog.getAdminCatalog).not.toHaveBeenCalled();
  });

  it('createRevision asks for the offers of the legacy fallback brand tasks', async () => {
    const sourceId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    port.questById
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(source(sourceId, []));
    catalog.getAdminCatalog.mockResolvedValue({
      tasks: [
        {
          source: 'legacy_offer_fallback',
          task_kind: 'brand_purchase',
          task_key: `legacy:offer:${offerId}`,
          points: 50,
          sort_order: 0,
          wording_en: 'Make an order on Traveloka',
          wording_th: 'สั่งซื้อที่ Traveloka',
          offer: { id: String(offerId), name: 'Traveloka' },
        },
      ],
    });

    await service.createRevision(sourceId.toHexString(), input, actorId);

    expect(requestedIds(port.activeApprovedOfferIdentities)).toStrictEqual([
      [offerId.toHexString()],
    ]);
  });
});
