import {
  GOTOTRACK_SCREENSHOT_JOB_RETENTION_HOURS,
  GototrackScreenshotJobSchema,
} from './gototrack-screenshot-job.schema';

type IndexDefinition = [Record<string, unknown>, Record<string, any>];

const indexes = () =>
  GototrackScreenshotJobSchema.indexes() as unknown as IndexDefinition[];

/**
 * #2215 — screenshot jobs hold OCR'd purchase-screenshot text plus an upload
 * URL, which makes them the most sensitive short-lived GoGoTrack collection.
 *
 * `expires_at` was stamped at write time and `getScreenshotJob` already
 * filtered on it, so expired jobs were invisible to the API — but the index on
 * that field was a plain query index with no `expireAfterSeconds`. Nothing ever
 * deleted the rows, so the collection grew without bound while the compliance
 * note claimed GoGoTrack data expires. Invisible is not deleted.
 *
 * Mirrors the guard on gototrack-detection-event.schema.spec.ts.
 */
describe('GototrackScreenshotJobSchema', () => {
  it('given screenshot jobs expire > then a TTL index sweeps them on expires_at', () => {
    const ttl = indexes().find(
      ([, options]) => options?.expireAfterSeconds !== undefined,
    );

    expect(ttl).toBeDefined();
    expect(ttl![0]).toEqual({ expires_at: 1 });
    expect(ttl![1].expireAfterSeconds).toBe(0);
  });

  it('given the TTL index > then it is named so ops can find it', () => {
    const ttl = indexes().find(
      ([, options]) => options?.expireAfterSeconds !== undefined,
    );

    expect(ttl![1].name).toBe('ttl_gototrack_screenshot_job');
  });

  it('given Mongo rejects duplicate key patterns > then expires_at has no second bare index', () => {
    // A prop-level `index: true` on expires_at would emit a second index over
    // { expires_at: 1 } under a generated name. Mongo raises
    // IndexOptionsConflict for the same key pattern under a different name, so
    // the TTL would fail to build at autoIndex time and the sweep would
    // silently never run.
    const onExpiresAtAlone = indexes().filter(
      ([key]) =>
        Object.keys(key).length === 1 && Object.keys(key)[0] === 'expires_at',
    );

    expect(onExpiresAtAlone).toHaveLength(1);
    expect(onExpiresAtAlone[0][1].expireAfterSeconds).toBe(0);
  });

  it('given the retention window > then it stays a short, reviewable constant', () => {
    expect(GOTOTRACK_SCREENSHOT_JOB_RETENTION_HOURS).toBe(24);
    expect(GOTOTRACK_SCREENSHOT_JOB_RETENTION_HOURS).toBeLessThanOrEqual(72);
  });
});
