import { Logger } from '@nestjs/common';
import type { ClientSession } from 'mongoose';

import type { CategoryIntegrityService } from 'src/policy/category-integrity.service';

/**
 * Registers a step that puts a legacy (non-transactional) write back.
 * `step` names it for the log: what it puts back and the entity's id
 * (ObjectIds only, never a stored value or anything personal, #5549).
 */
export type Compensate = (undo: () => Promise<unknown>, step: string) => void;

/** A write result that matched no document (a guarded put-back skipped). */
function matchedNothing(result: unknown): boolean {
  return (
    typeof result === 'object' &&
    result !== null &&
    (result as { matchedCount?: unknown }).matchedCount === 0
  );
}

const logger = new Logger('BrandWriteUnit');

/**
 * The write unit brand grouping (#2875) and the brand join (#5486 slice C)
 * share: one transaction once the category-integrity switch is on. Before
 * that there are no transactions, so each write registers how to put it back
 * and a failure puts everything back, newest first. A put-back that fails is
 * logged (its error's name only: the text can carry stored values) and the
 * rest still run; the first error is the one thrown. A guarded put-back that
 * matches nothing (another writer changed the row meanwhile, so it is left
 * as that writer left it) is logged too (#5549). Each log names the step.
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
      const undo: Array<{ run: () => Promise<unknown>; step: string }> = [];
      try {
        return await work(undefined, (run, step) => undo.push({ run, step }));
      } catch (error) {
        for (const { run, step } of undo.reverse()) {
          try {
            if (matchedNothing(await run())) {
              logger.warn(
                `A put-back after a failed brand write matched nothing at ${step} (another writer changed it meanwhile); the write it undoes is left in place.`,
              );
            }
          } catch (failure: unknown) {
            const name =
              failure instanceof Error ? failure.name : typeof failure;
            logger.warn(
              `A put-back after a failed brand write failed (${name}) at ${step}; the write it undoes may be left in place.`,
            );
          }
        }
        throw error;
      }
    },
    enforced: () =>
      categoryIntegrity.withIntegrityMutation((session) =>
        work(session, () => undefined),
      ),
  });
}
