import {
  MANUAL_OFFER_ACTIVATION_SOURCE,
  MANUAL_OFFER_ACTIVATION_TTL_INDEX,
  GototrackActivationEventSchema,
} from './gototrack-activation-event.schema';

type IndexDefinition = [Record<string, unknown>, Record<string, unknown>];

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
