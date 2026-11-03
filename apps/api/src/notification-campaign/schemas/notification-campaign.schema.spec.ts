import mongoose from 'mongoose';

import { NotificationCampaignSchema } from './notification-campaign.schema';

type CastableUpdate = {
  getUpdate: () => Record<string, unknown>;
  _castUpdate: (update: unknown) => {
    $set?: Record<string, unknown>;
    $unset?: Record<string, unknown>;
  };
};

/**
 * Mongoose strict mode (the default) drops a path the schema does not declare
 * from `$set` and `$unset` without an error. The send-back write answers 200
 * from its own values, so a lost `send_back` declaration would tell the
 * reviewer the note was kept while the writer never sees it (#4232, review
 * round 1, L2). The D5 stamp `approval_required` has the same exposure: lose
 * it and every sent campaign reads by the rule from before D5.
 */
describe('NotificationCampaignSchema keeps the #4232 fields through a cast', () => {
  const modelName = 'NotificationCampaignStrictProbe';
  const Model =
    mongoose.models[modelName] ??
    mongoose.model(modelName, NotificationCampaignSchema);

  const castOf = (update: Record<string, unknown>) => {
    // Same update cast as the service's findOneAndUpdate writes.
    const query = Model.updateOne({}, update) as unknown as CastableUpdate;
    return query._castUpdate(query.getUpdate());
  };

  it('keeps send_back and the D5 stamp in $set, and strips an undeclared control field', () => {
    const at = new Date('2026-11-02T00:00:00.000Z');
    const casted = castOf({
      $set: {
        status: 'draft',
        send_back: { note: ' Say which shops. ', by: 'reviewer@x.co', at },
        approval_required: true,
        not_in_the_schema: 'x',
      },
    });

    const set = casted.$set ?? {};
    expect(Object.keys(set).sort()).toEqual([
      'approval_required',
      'send_back',
      'status',
    ]);
    expect(set.approval_required).toBe(true);
    // A sub-document: compare what the driver writes. The sub-schema trims
    // the note, as the service already does.
    expect((set.send_back as { toObject: () => unknown }).toObject()).toEqual({
      note: 'Say which shops.',
      by: 'reviewer@x.co',
      at,
    });
  });

  it('keeps send_back in $unset, so an edit or an approval clears the note', () => {
    const casted = castOf({
      $unset: { send_back: 1, not_in_the_schema: 1 },
    });

    expect(casted.$unset).toEqual({ send_back: 1 });
  });
});
