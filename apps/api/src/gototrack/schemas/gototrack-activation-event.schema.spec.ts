import mongoose from 'mongoose';

import {
  GototrackActivationEvent,
  GototrackActivationEventSchema,
  MANUAL_OFFER_ACTIVATION_SOURCE,
  MANUAL_OFFER_ACTIVATION_TTL_INDEX,
} from './gototrack-activation-event.schema';

type IndexDefinition = [Record<string, unknown>, Record<string, unknown>];

const ActivationModel = (mongoose.models[GototrackActivationEvent.name] ??
  mongoose.model(
    GototrackActivationEvent.name,
    GototrackActivationEventSchema,
  )) as mongoose.Model<any>;

function makeActivationDoc(over: Record<string, unknown> = {}) {
  return new ActivationModel({
    user_id: '507f1f77bcf86cd799439011',
    detection_event_id: '507f1f77bcf86cd799439012',
    merchant_id: 'merchant-shopee',
    offer_id: 5031,
    network_merchant_id: 103877,
    source: 'gototrack',
    deeplink: 'https://invol.co/ok',
    ...over,
  });
}

describe('GototrackActivationEventSchema > manual receipt retention', () => {
  it('expires only manual click receipts at their absolute deadline', () => {
    const ttl = (
      GototrackActivationEventSchema.indexes() as unknown as IndexDefinition[]
    ).find(([, options]) => options.name === MANUAL_OFFER_ACTIVATION_TTL_INDEX);

    expect(ttl?.[0]).toEqual({ expires_at: 1 });
    expect(ttl?.[1]).toMatchObject({
      name: MANUAL_OFFER_ACTIVATION_TTL_INDEX,
      expireAfterSeconds: 0,
      partialFilterExpression: {
        source: MANUAL_OFFER_ACTIVATION_SOURCE,
      },
    });
  });
});

describe('GototrackActivationEventSchema > in-flight reservation', () => {
  it('accepts an empty deeplink so activate can claim the row before Involve mint', async () => {
    // Production 2026-08-29: POST /gototrack/activate 500s with
    // `Path deeplink is required` because Mongoose `required: true` treats
    // '' as missing. activateWithReservedDetectionEvent inserts '' first.
    await expect(
      makeActivationDoc({ deeplink: '' }).validate(),
    ).resolves.toBeUndefined();
  });

  it('still requires the other activation identity fields', async () => {
    await expect(
      makeActivationDoc({ merchant_id: undefined }).validate(),
    ).rejects.toThrow(/merchant_id/);
  });
});
