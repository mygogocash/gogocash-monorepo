import { Logger } from '@nestjs/common';
import type { ClientSession } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';
import type { CategoryIntegrityService } from 'src/policy/category-integrity.service';

/**
 * Registers a step that puts a legacy (non-transactional) write back.
 * `step` names it for the log: what it puts back and the entity's id
 * (ObjectIds only, never a stored value or anything personal, #5549).
 */
export type Compensate = (undo: () => Promise<unknown>, step: string) => void;

/**
 * A write result that matched no document (a guarded put-back skipped): an
 * update result whose `matchedCount` is 0, or the `false` a port write answers
 * when its row did not match (#6402 Part 37).
 */
function matchedNothing(result: unknown): boolean {
  if (result === false) return true;
  return (
    typeof result === 'object' &&
    result !== null &&
    (result as { matchedCount?: unknown }).matchedCount === 0
  );
}

const logger = new Logger('BrandWriteUnit');

type Undo = Array<{ run: () => Promise<unknown>; step: string }>;

/**
 * Puts back what a failed legacy unit wrote, newest first. A put-back that
 * fails is logged (its error's name only: the text can carry stored values)
 * and the rest still run. A guarded put-back that matches nothing (another
 * writer changed the row meanwhile, so it is left as that writer left it) is
 * logged too (#5549). Each log names the step.
 */
async function putBack(undo: Undo): Promise<void> {
  for (const { run, step } of undo.reverse()) {
    try {
      if (matchedNothing(await run())) {
        logger.warn(
          `A put-back after a failed brand write matched nothing at ${step} (another writer changed it meanwhile); the write it undoes is left in place.`,
        );
      }
    } catch (failure: unknown) {
      const name = failure instanceof Error ? failure.name : typeof failure;
      logger.warn(
        `A put-back after a failed brand write failed (${name}) at ${step}; the write it undoes may be left in place.`,
      );
    }
  }
}

/**
 * The write unit brand grouping (#2875) and the brand join (#5486 slice C)
 * share: one transaction once the category-integrity switch is on. Before
 * that there are no transactions, so each write registers how to put it back
 * and a failure puts everything back, newest first (`putBack`; the first error
 * is the one thrown). The brand join still runs in a session: this is its unit
 * until it moves behind the layer (#6402 Part 38).
 */
export function runInOneUnit<T>(
  categoryIntegrity: Pick<
    CategoryIntegrityService,
    'withNormalWrite' | 'withIntegrityMutation'
  >,
  work: (
    session: ClientSession | undefined,
    compensate: Compensate,
  ) => Promise<T>,
): Promise<T> {
  return categoryIntegrity.withNormalWrite({
    legacy: async () => {
      const undo: Undo = [];
      try {
        return await work(undefined, (run, step) => undo.push({ run, step }));
      } catch (error) {
        await putBack(undo);
        throw error;
      }
    },
    enforced: () =>
      categoryIntegrity.withIntegrityMutation((session) =>
        work(session, () => undefined),
      ),
  });
}

/**
 * The same unit for a caller that speaks the transaction token (#6402 Part
 * 37, brand grouping). With the category-integrity switch on, `work` gets the
 * token of one fenced transaction (`withIntegrityMutationWithTx`: a duplicate
 * key ends the run with `DuplicateKeyError`); before that it gets `null` and
 * the put-back list, as `runInOneUnit` does.
 */
export function runInOneUnitWithTx<T>(
  categoryIntegrity: Pick<
    CategoryIntegrityService,
    'withNormalWrite' | 'withIntegrityMutationWithTx'
  >,
  work: (tx: TransactionToken | null, compensate: Compensate) => Promise<T>,
): Promise<T> {
  return categoryIntegrity.withNormalWrite({
    legacy: async () => {
      const undo: Undo = [];
      try {
        return await work(null, (run, step) => undo.push({ run, step }));
      } catch (error) {
        await putBack(undo);
        throw error;
      }
    },
    enforced: () =>
      categoryIntegrity.withIntegrityMutationWithTx((tx) =>
        work(tx, () => undefined),
      ),
  });
}
