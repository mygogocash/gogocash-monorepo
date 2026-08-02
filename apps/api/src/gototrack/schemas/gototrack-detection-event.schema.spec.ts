import {
  GOTOTRACK_DETECTION_EVENT_RETENTION_DAYS,
  GototrackDetectionEventSchema,
} from './gototrack-detection-event.schema';

type IndexDefinition = [Record<string, unknown>, Record<string, unknown>];

const indexes = () =>
  GototrackDetectionEventSchema.indexes() as unknown as IndexDefinition[];

/**
 * #973 — `gogosense_detection_events` had NO retention bound. Every other
 * short-lived collection in the repo expires itself with a Mongo TTL index
 * (`auth/schemas/telegram-auth-replay.schema.ts`,
 * `auth/schemas/siwe-nonce.schema.ts`, `admin/schemas/admin-token.schema.ts` —
 * all `expireAfterSeconds`), but the single most privacy-sensitive collection in
 * the product kept rows forever. That is a PDPA retention-limit failure
 * independent of what each row contains.
 *
 * The window is derived from the product's own disclosed terms rather than
 * picked: the customer shop page states tracking "within 30 day" then confirm
 * "within 30 day", so cashback is not final for 60 days. 90 days is that
 * disclosed window plus 30 days of dispute slack, which is what "supports
 * reconciliation and no longer" resolves to here.
 *
 * `MongooseModule.forRoot` does not disable `autoIndex`, so this index builds on
 * connect — no migration and none of the `assertReady` deploy-ordering hazard
 * that the `autoIndex: false` quest-task-engine schemas carry.
 */
describe('GototrackDetectionEventSchema > retention', () => {
  it('given the schema > declares a TTL index on the retention deadline', () => {
    const ttl = indexes().find(
      ([, options]) => options?.expireAfterSeconds !== undefined,
    );
    expect(ttl).toBeDefined();
    expect(ttl![0]).toEqual({ expires_at: 1 });
    expect(ttl![1].expireAfterSeconds).toBe(0);
  });

  it('given the TTL index > is named so it can be identified in production', () => {
    const ttl = indexes().find(
      ([, options]) => options?.expireAfterSeconds !== undefined,
    );
    expect(ttl![1].name).toBe('ttl_gototrack_detection_event');
  });

  it('given the retention window > is bounded and covers the disclosed tracking + confirm period', () => {
    // 30-day tracking + 30-day confirm disclosed to customers, + 30 days of
    // dispute slack. Assert the bound, not just the literal, so a future change
    // that quietly extends retention has to justify itself here.
    expect(GOTOTRACK_DETECTION_EVENT_RETENTION_DAYS).toBe(90);
    expect(GOTOTRACK_DETECTION_EVENT_RETENTION_DAYS).toBeGreaterThanOrEqual(60);
    expect(GOTOTRACK_DETECTION_EVENT_RETENTION_DAYS).toBeLessThanOrEqual(180);
  });
});
