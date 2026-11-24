import type { Collection } from 'mongoose';

import { callLog } from 'src/test-support/recorded-response';

import type { Row } from './recording-effects';

/**
 * The stand-in for `JobService` (`withdraw/cronjob/job.service.ts`, founder
 * locked) in the partner re-read recordings (#6405 Part 1). Test-only: no
 * production file imports this.
 *
 * The six partner re-read routes call five of its methods: the month preview
 * (`previewInvolveCohortReRead`), the month re-read
 * (`reconcileInvolveHistoricalCohorts`), the re-read of one Involve ID
 * (`syncConversionByConversionId`) and the Optimise and Accesstrade month
 * pulls (`syncOptimiseConversions`, `syncAccesstradeConversions`). Each one
 * reads a partner over the network in production, and a test never calls an
 * outside service.
 *
 * WHAT IT IS. It answers what a step's script says, and keeps what it was
 * called with (`calls`, an effect source), so a recording shows the arguments
 * the service under record passed and the order of the calls. It is not the
 * real re-read: which rows the partner sends, the forward-only rule and the
 * ingest's guards are recorded by their own suites, not here.
 *
 * ITS WRITES. A real re-read stores what the partner sends through the
 * ingest. The script can name such writes (`StoreWrite`); the stand-in makes
 * them through the spec's second connection, so they are in the step's row
 * changes and never among the commands of the service under record. A step
 * that depends on one says so in its name.
 */

/** A change a real re-read's ingest would make to our stored conversions. */
export type StoreWrite = { update: unknown; set: Row } | { insert: Row };

/** How one Involve ID's re-read ends. */
export type IdRead = {
  writes?: StoreWrite[];
  /**
   * An ID Involve does not hold, any other failure, or a failure that is not
   * an `Error` at all (a text).
   */
  throws?: 'cardinality' | 'other' | 'text';
};

export type RereadScript = {
  /** `previewInvolveCohortReRead`: its answer, or a failed partner read. */
  cohortPreview?: Row | 'fails';
  /** `reconcileInvolveHistoricalCohorts`: its writes, then its answer. */
  reconcile?:
    { writes?: StoreWrite[]; answer: Row } | 'fails' | 'fails-with-text';
  /** `syncConversionByConversionId`, by ID. An ID not listed changes nothing. */
  sync?: Record<string, IdRead>;
  /** `syncOptimiseConversions` and `syncAccesstradeConversions`. */
  network?: { writes?: StoreWrite[] } | 'fails';
  /** Runs inside the month re-read or a month pull, before it answers. */
  during?: () => Promise<unknown>;
};

const partnerDown = () => new Error('partner read failed');
/** A failure that is not an `Error`: what a client that rejects with text gives. */
const PARTNER_TEXT = 'partner answered with no body';

export function partnerRereadStandIn(conversions: () => Collection) {
  const calls = callLog();
  let script: RereadScript = {};

  const unscripted = (call: string): never => {
    throw new Error(`The step has no script for ${call}.`);
  };

  const apply = async (writes: readonly StoreWrite[] = []) => {
    for (const write of writes) {
      if ('insert' in write) {
        await conversions().insertOne({ ...write.insert });
      } else {
        await conversions().updateOne(
          { _id: write.update },
          { $set: { ...write.set } },
        );
      }
    }
  };

  return {
    calls: calls.source,
    reset(next: RereadScript = {}) {
      script = next;
    },
    standIn: {
      previewInvolveCohortReRead: async (cohort: string, options: Row) => {
        calls.record('previewInvolveCohortReRead', cohort, options);
        if (script.cohortPreview === 'fails') throw partnerDown();
        return script.cohortPreview ?? unscripted('the month preview');
      },
      reconcileInvolveHistoricalCohorts: async (options: Row) => {
        calls.record('reconcileInvolveHistoricalCohorts', options);
        const run = script.reconcile ?? unscripted('the month re-read');
        if (run === 'fails') throw partnerDown();
        if (run === 'fails-with-text') throw PARTNER_TEXT;
        await apply(run.writes);
        await script.during?.();
        return run.answer;
      },
      syncConversionByConversionId: async (conversionId: string) => {
        calls.record('syncConversionByConversionId', conversionId);
        const read = script.sync?.[conversionId] ?? {};
        if (read.throws === 'cardinality') {
          throw new Error('INVOLVE_CONVERSION_SYNC_CARDINALITY_MISMATCH');
        }
        if (read.throws === 'other') throw partnerDown();
        if (read.throws === 'text') throw PARTNER_TEXT;
        await apply(read.writes);
      },
      syncOptimiseConversions: async (start: string, end: string) => {
        calls.record('syncOptimiseConversions', start, end);
        const pull = script.network ?? unscripted('the Optimise pull');
        if (pull === 'fails') throw partnerDown();
        await apply(pull.writes);
        await script.during?.();
      },
      syncAccesstradeConversions: async (start: string, end: string) => {
        calls.record('syncAccesstradeConversions', start, end);
        const pull = script.network ?? unscripted('the Accesstrade pull');
        if (pull === 'fails') throw partnerDown();
        await apply(pull.writes);
        await script.during?.();
      },
    },
  };
}
