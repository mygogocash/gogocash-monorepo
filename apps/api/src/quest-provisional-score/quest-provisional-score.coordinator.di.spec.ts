import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { LeasePort } from 'src/data-access/lease.port';
import { Quest } from 'src/point/schemas/quest.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { QuestProvisionalScoreCoordinator } from './quest-provisional-score.coordinator';
import {
  MongoQuestProvisionalScoreQueueAdapter,
  QUEST_PROVISIONAL_SCORE_QUEUE_PROVIDER,
} from './quest-provisional-score.queue.mongo.adapter';
import { QuestProvisionalScoreQueuePort } from './quest-provisional-score.queue.port';
import { QuestConversionScoreState } from './schemas/quest-conversion-score-state.schema';
import { QuestProvisionalScoreJob } from './schemas/quest-provisional-score-job.schema';
import { QuestProvisionalScoreLease } from './schemas/quest-provisional-score-lease.schema';
import {
  namedModels,
  SCORE_MODEL_NAMES,
  type NamedModel,
} from './testing/named-model-stubs';

/**
 * #6403 Part 5: the coordinator reaches the store only through the queue
 * port Nest injects, and takes its lease from LeasePort. Each model token
 * has its own named stand-in, so crossed `@InjectModel` tokens in the
 * adapter answer another model's name here.
 */
const modelProviders = (stubs: Record<string, NamedModel>) =>
  SCORE_MODEL_NAMES.map((name) => ({
    provide: getModelToken(name),
    useValue: stubs[name],
  }));

const leases = { acquire: async () => null } as unknown as LeasePort;

const fieldsOf = (coordinator: QuestProvisionalScoreCoordinator) =>
  coordinator as unknown as { queue: unknown; leases: unknown };

describe('QuestProvisionalScoreCoordinator wiring (#6403 Part 5)', () => {
  it('takes the queue port and the lease port from Nest; the adapter holds each model by its own token and reads and writes through it', async () => {
    const stubs = namedModels();
    const moduleRef = await Test.createTestingModule({
      providers: [
        QuestProvisionalScoreCoordinator,
        QUEST_PROVISIONAL_SCORE_QUEUE_PROVIDER,
        { provide: LeasePort, useValue: leases },
        ...modelProviders(stubs),
      ],
    }).compile();
    const coordinator = fieldsOf(
      moduleRef.get(QuestProvisionalScoreCoordinator),
    );
    expect(coordinator.leases).toBe(leases);
    expect(coordinator.queue).toBe(
      moduleRef.get(QuestProvisionalScoreQueuePort),
    );
    const adapter = coordinator.queue as MongoQuestProvisionalScoreQueueAdapter;
    expect(adapter).toBeInstanceOf(MongoQuestProvisionalScoreQueueAdapter);
    expect(adapter.conversionModel).toBe(stubs[Conversion.name]);
    expect(adapter.questModel).toBe(stubs[Quest.name]);
    expect(adapter.jobModel).toBe(stubs[QuestProvisionalScoreJob.name]);
    expect(adapter.leaseModel).toBe(stubs[QuestProvisionalScoreLease.name]);
    expect(adapter.stateModel).toBe(stubs[QuestConversionScoreState.name]);

    const address = {
      source: 'involve',
      provider_account: 'default',
      provider_conversion_id: '1',
    };
    expect(await adapter.findPersistedConversion(address, null)).toEqual({
      model: Conversion.name,
    });
    expect(
      await adapter.distinctScoredQuestIds(
        ['6403d5000000000000000001'],
        '6403d5000000000000000002',
      ),
    ).toEqual([{ model: QuestConversionScoreState.name }]);
    expect(
      await adapter.findEnqueueQuests({
        questIds: ['6403d5000000000000000001'],
        observedAt: new Date(0),
        conversionAt: new Date(0),
        scoredQuestIds: [],
      }),
    ).toEqual([{ model: Quest.name }]);
    expect(await adapter.findHeldGapScanLease('lease-key', 'owner')).toEqual({
      model: QuestProvisionalScoreLease.name,
    });
    expect(
      await adapter.findGapScanConversions({
        from: new Date(0),
        now: new Date(0),
        limit: 1,
      }),
    ).toEqual([{ model: Conversion.name }]);
    const jobWrites = jest.spyOn(
      stubs[QuestProvisionalScoreJob.name],
      'bulkWrite',
    );
    const leaseWrites = jest.spyOn(
      stubs[QuestProvisionalScoreLease.name],
      'updateOne',
    );
    await adapter.upsertPendingJobs([
      {
        jobKey: 'k',
        questId: '6403d5000000000000000001',
        conversionId: '6403d5000000000000000002',
        sourcePayloadHash: 'h',
        observedAt: new Date(0),
        sourceAuthoritative: false,
      },
    ]);
    await expect(
      adapter.checkpointGapScan({
        leaseKey: 'lease-key',
        ownerToken: 'owner',
        highWaterAt: new Date(0),
        hasMore: false,
      }),
    ).resolves.toBe(true);
    await adapter.markGapScanFailed(
      'lease-key',
      'owner',
      'conversion_gap_scan_failed',
    );
    expect(jobWrites).toHaveBeenCalledTimes(1);
    expect(leaseWrites).toHaveBeenCalledTimes(2);
  });

  it('refuses to boot without the queue port', async () => {
    await expect(
      Test.createTestingModule({
        providers: [
          QuestProvisionalScoreCoordinator,
          { provide: LeasePort, useValue: leases },
          ...modelProviders(namedModels()),
        ],
      }).compile(),
    ).rejects.toThrow(/QuestProvisionalScoreQueuePort/);
  });

  it('hand-built with its five models and no lease port (the founder-locked leaderboard spec), wraps the models in the adapter and fails a scan at acquire', async () => {
    const stubs = namedModels();
    const hand = new QuestProvisionalScoreCoordinator(
      {} as never,
      stubs[Quest.name] as never,
      stubs[QuestProvisionalScoreJob.name] as never,
      stubs[QuestProvisionalScoreLease.name] as never,
      stubs[QuestConversionScoreState.name] as never,
    );
    const adapter = fieldsOf(hand)
      .queue as MongoQuestProvisionalScoreQueueAdapter;
    expect(adapter).toBeInstanceOf(MongoQuestProvisionalScoreQueueAdapter);
    expect(adapter.conversionModel).toEqual({});
    expect(adapter.questModel).toBe(stubs[Quest.name]);
    expect(adapter.jobModel).toBe(stubs[QuestProvisionalScoreJob.name]);
    expect(adapter.leaseModel).toBe(stubs[QuestProvisionalScoreLease.name]);
    expect(adapter.stateModel).toBe(stubs[QuestConversionScoreState.name]);
    await expect(
      (fieldsOf(hand).leases as LeasePort).acquire('k', 1),
    ).rejects.toThrow('LeasePort is not wired.');
  });

  it('hand-built without one of its models, refuses to build', () => {
    const stubs = namedModels();
    expect(
      () =>
        new QuestProvisionalScoreCoordinator(
          stubs[Conversion.name] as never,
          stubs[Quest.name] as never,
          stubs[QuestProvisionalScoreJob.name] as never,
          stubs[QuestProvisionalScoreLease.name] as never,
        ),
    ).toThrow('The provisional-score queue has no state model.');
  });
});
