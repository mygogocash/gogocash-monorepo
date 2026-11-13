import mongoose, { Types } from 'mongoose';

import { AttributionEventSchema } from './attribution-event.schema';

/**
 * #2867: `link_id`, `mission_id` and `sponsor_campaign_id` are ObjectId paths.
 * Declared with the bson `Types.ObjectId` class they were Mixed under
 * @nestjs/mongoose 12, so Mongoose cast no string id: a filter or a write kept
 * it a string, and a string never matches a stored ObjectId.
 */
const ID_PATHS = ['link_id', 'mission_id', 'sponsor_campaign_id'] as const;

type PathType = {
  instance?: string;
  options?: { ref?: unknown; required?: unknown };
};

function eventModel(): mongoose.Model<Record<string, unknown>> {
  return (mongoose.models.AttributionEventSchemaSpec ??
    mongoose.model(
      'AttributionEventSchemaSpec',
      AttributionEventSchema,
      'attribution_events',
    )) as unknown as mongoose.Model<Record<string, unknown>>;
}

function validEvent(
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  const at = new Date('2026-11-01T00:00:00.000Z');
  return {
    type: 'click',
    quest_id: 'quest-1',
    mission_id: new Types.ObjectId().toHexString(),
    sponsor_campaign_id: new Types.ObjectId().toHexString(),
    occurred_at: at,
    received_at: at,
    ...extra,
  };
}

describe('#2867 AttributionEventSchema id paths', () => {
  describe('given the schema', () => {
    it.each(ID_PATHS)('then %s is an ObjectId path', (idPath) => {
      const type = AttributionEventSchema.path(idPath) as PathType | undefined;
      expect(type?.instance).toBe('ObjectId');
    });

    it('then each keeps its ref, and only link_id stays optional', () => {
      expect(
        ID_PATHS.map((idPath) => {
          const type = AttributionEventSchema.path(idPath) as PathType;
          return [idPath, type.options?.ref, type.options?.required];
        }),
      ).toEqual([
        ['link_id', 'SponsorLink', false],
        ['mission_id', 'SponsoredMission', true],
        ['sponsor_campaign_id', 'SponsorCampaign', true],
      ]);
    });
  });

  describe('given hex string ids in a filter', () => {
    it('then Mongoose casts each to an ObjectId, in the shape the click join builds', () => {
      const model = eventModel();
      const hex = new Types.ObjectId().toHexString();

      const cast = model
        .find({
          type: 'click',
          click_id: 'click-1',
          quest_id: 'quest-1',
          link_id: hex,
          mission_id: hex,
          sponsor_campaign_id: hex,
        })
        .cast(model) as Record<string, unknown>;

      for (const idPath of ID_PATHS) {
        expect(cast[idPath]).toBeInstanceOf(Types.ObjectId);
        expect(String(cast[idPath])).toBe(hex);
      }
      expect(cast).toMatchObject({
        type: 'click',
        click_id: 'click-1',
        quest_id: 'quest-1',
      });
    });

    it.each(ID_PATHS)(
      'then a value that is not an id on %s is a CastError, not a filter that matches nothing',
      (idPath) => {
        const model = eventModel();

        for (const value of ['', 'not-an-id']) {
          expect(() => model.find({ [idPath]: value }).cast(model)).toThrow(
            mongoose.Error.CastError,
          );
        }
      },
    );
  });

  describe('given a write', () => {
    it('then hex string ids are stored as ObjectIds, and the row validates', async () => {
      const model = eventModel();
      const hex = new Types.ObjectId().toHexString();

      const row = new model(
        validEvent({
          link_id: hex,
          mission_id: hex,
          sponsor_campaign_id: hex,
        }),
      );

      for (const idPath of ID_PATHS) {
        expect(row.get(idPath)).toBeInstanceOf(Types.ObjectId);
        expect(String(row.get(idPath))).toBe(hex);
      }
      await expect(row.validate()).resolves.toBeUndefined();
    });

    it('then a partner event with no link_id still validates', async () => {
      const model = eventModel();

      const row = new model(validEvent({ type: 'activated' }));

      expect(row.get('link_id')).toBeUndefined();
      await expect(row.validate()).resolves.toBeUndefined();
    });

    it.each(ID_PATHS)(
      'then a value that is not an id on %s fails validation instead of being stored',
      async (idPath) => {
        const model = eventModel();

        const row = new model(validEvent({ [idPath]: 'not-an-id' }));
        const failure = await row.validate().then(
          () => null,
          (error: unknown) => error,
        );

        expect(failure).toBeInstanceOf(mongoose.Error.ValidationError);
        expect(
          (failure as mongoose.Error.ValidationError).errors[idPath],
        ).toBeInstanceOf(mongoose.Error.CastError);
      },
    );
  });
});
