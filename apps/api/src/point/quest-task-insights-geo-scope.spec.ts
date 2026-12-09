import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';

import { MongoQuestTaskActivityAdapter } from './quest-task-activity.mongo.adapter';
import { MongoQuestTaskInsightsAdapter } from './quest-task-insights.mongo.adapter';
import { QuestTaskInsightsService } from './quest-task-insights.service';

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const questId = new Types.ObjectId().toHexString();

function chainFind(value: unknown) {
  const query = {
    lean: jest.fn().mockResolvedValue(value),
    populate: jest.fn(),
  };
  query.populate.mockReturnValue(query);
  return query;
}

function makeService(questDoc: unknown) {
  const activityModel = {
    aggregate: jest.fn().mockResolvedValue([]),
    updateOne: jest.fn(),
  };
  const questModel = {
    findById: jest.fn().mockReturnValue(chainFind(questDoc)),
  };
  return {
    activityModel,
    questModel,
    service: new QuestTaskInsightsService(
      new MongoQuestTaskInsightsAdapter(
        activityModel as never,
        questModel as never,
      ),
      { getAdminCatalog: jest.fn() } as never,
      // #6403 Part 2a: the roll-up reads the stand-in through the real adapter.
      new MongoQuestTaskActivityAdapter(activityModel as never),
    ),
  };
}

describe('QuestTaskInsightsService geo scope', () => {
  it('blocks reading a Vietnam-only quest with a Thailand country token', async () => {
    const { service, activityModel } = makeService({
      _id: questId,
      tasks: [{ offer: { countries_iso: ['VN'] } }],
    });

    await expect(
      service.getInsights(questId, undefined, undefined, TH_ACCESS),
    ).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
    expect(activityModel.aggregate).not.toHaveBeenCalled();
  });

  it('returns insights for a quest with an in-scope task offer', async () => {
    const { service } = makeService({
      _id: questId,
      tasks: [{ offer: { countries_iso: ['TH'] } }],
    });

    await expect(
      service.getInsights(questId, undefined, undefined, TH_ACCESS),
    ).resolves.toMatchObject({
      tasks: [],
      totals: { clicks: 0, views: 0 },
    });
  });

  it('fails closed when the quest is missing', async () => {
    const { service, activityModel } = makeService(null);

    await expect(
      service.getInsights(questId, undefined, undefined, TH_ACCESS),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(activityModel.aggregate).not.toHaveBeenCalled();
  });

  it('treats a quest with no populated offers as HQ-only', async () => {
    const { service } = makeService({
      _id: questId,
      tasks: [],
    });

    await expect(
      service.getInsights(questId, undefined, undefined, TH_ACCESS),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
