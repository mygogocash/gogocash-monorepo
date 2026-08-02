import {
  OBSERVATION_FIELDS,
  buildRetentionStampPipeline,
  buildUnmatchedRedactionUpdate,
  immediatelyExpiredBefore,
  parseRetentionBackfillOptions,
  retentionStampFilter,
  unmatchedRedactionFilter,
} from '../../scripts/backfill-gototrack-detection-retention';
import { GOTOTRACK_DETECTION_EVENT_RETENTION_DAYS } from './schemas/gototrack-detection-event.schema';

const RETENTION_MS =
  GOTOTRACK_DETECTION_EVENT_RETENTION_DAYS * 24 * 60 * 60 * 1000;

/**
 * #973 follow-up. The TTL index added with the fix only governs rows that HAVE
 * `expires_at`; every detection event written before it lacks the field, so the
 * historical app-usage log would never expire — which is most of the retention
 * obligation. This backfill closes that.
 *
 * Two operations, and the second one is a DELETION in disguise: stamping
 * `expires_at = observed_at + 90d` on a row older than 90 days makes it
 * immediately TTL-eligible, so Mongo removes it within about a minute. The
 * script therefore has to be able to say how many rows that is BEFORE it runs,
 * which is what `immediatelyExpiredBefore` is for.
 */
describe('GoGoTrack detection retention backfill helpers', () => {
  describe('option parsing', () => {
    it('given no flags > then it is a dry run', () => {
      // Deliberately the OPPOSITE default to backfill-conversion-userid, which
      // applies unless told otherwise. That script populates a field; this one
      // removes fields and arms a mass TTL delete, so the safe mode is default.
      expect(parseRetentionBackfillOptions([]).apply).toBe(false);
    });

    it('given --apply > then it applies', () => {
      expect(parseRetentionBackfillOptions(['--apply']).apply).toBe(true);
    });

    it('given --dry-run and --apply together > then dry run wins', () => {
      // An operator who passes both is contradicting themselves; refuse to be
      // the destructive interpretation of an ambiguous command.
      expect(
        parseRetentionBackfillOptions(['--apply', '--dry-run']).apply,
      ).toBe(false);
    });

    it('given --skip-redaction > then only the retention stamp runs', () => {
      const options = parseRetentionBackfillOptions(['--skip-redaction']);
      expect(options.redactUnmatched).toBe(false);
      expect(options.stampRetention).toBe(true);
    });

    it('given --skip-stamp > then only the redaction runs', () => {
      const options = parseRetentionBackfillOptions(['--skip-stamp']);
      expect(options.stampRetention).toBe(false);
      expect(options.redactUnmatched).toBe(true);
    });
  });

  describe('retention stamp', () => {
    it('given the filter > then it targets only rows with no retention deadline', () => {
      expect(retentionStampFilter()).toEqual({
        expires_at: { $exists: false },
      });
    });

    it('given the pipeline > then the deadline is the observation plus the retention window', () => {
      expect(buildRetentionStampPipeline()).toEqual([
        {
          $set: {
            expires_at: {
              $add: [{ $ifNull: ['$observed_at', '$createdAt'] }, RETENTION_MS],
            },
          },
        },
      ]);
    });

    it('given the pipeline > then it derives the deadline from the observation, never from now', () => {
      // Stamping `now + 90d` would silently grant every historical row a fresh
      // 90 days, which is the opposite of the obligation.
      const json = JSON.stringify(buildRetentionStampPipeline());
      expect(json).toContain('observed_at');
      expect(json).not.toContain('$$NOW');
    });

    it('given a row with no observation timestamp > then it falls back to createdAt', () => {
      // `observed_at` is required going forward, but a legacy row may predate
      // that. Leaving expires_at null would exempt the row from the TTL forever.
      const [stage] = buildRetentionStampPipeline();
      expect(stage.$set.expires_at.$add[0]).toEqual({
        $ifNull: ['$observed_at', '$createdAt'],
      });
    });
  });

  describe('immediate-expiry accounting', () => {
    it('given a reference time > then rows observed before now minus the window are already expired', () => {
      const now = new Date('2026-07-28T00:00:00.000Z');
      expect(immediatelyExpiredBefore(now)).toEqual(
        new Date(now.getTime() - RETENTION_MS),
      );
    });
  });

  describe('unmatched redaction', () => {
    it('given the observation fields > then they are exactly the three identifying ones', () => {
      expect([...OBSERVATION_FIELDS].sort()).toEqual([
        'notification_text',
        'package_name',
        'url',
      ]);
    });

    it('given the update > then every observation field is unset', () => {
      expect(buildUnmatchedRedactionUpdate()).toEqual({
        $unset: { package_name: '', url: '', notification_text: '' },
      });
    });

    it('given the filter > then it never touches a matched row', () => {
      // Matched rows are the activation evidence; `assertDetectionEvidence`
      // reads them with `matched: true`. Redacting one would not break that
      // lookup today, but the rows are the audit trail for a paid mint.
      const filter = unmatchedRedactionFilter();
      expect(filter.matched).toBe(false);
    });

    it('given the filter > then it only targets rows that still carry an observation field', () => {
      // Keeps a re-run from rewriting rows already redacted, so the script is
      // idempotent and its "updated" count means something.
      const filter = unmatchedRedactionFilter();
      expect(filter.$or).toEqual([
        { package_name: { $exists: true } },
        { url: { $exists: true } },
        { notification_text: { $exists: true } },
      ]);
    });
  });
});
