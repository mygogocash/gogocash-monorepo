import { Logger } from '@nestjs/common';
import type { ClientSession } from 'mongoose';

import type { CategoryIntegrityService } from 'src/policy/category-integrity.service';

/** Registers a step that puts a legacy (non-transactional) write back. */
export type Compensate = (undo: () => Promise<unknown>) => void;

const logger = new Logger('BrandWriteUnit');

/**
 * The write unit brand grouping (#2875) and the brand join (#5486 slice C)
 * share: one transaction once the category-integrity switch is on. Before
 * that there are no transactions, so each write registers how to put it back
 * and a failure puts everything back, newest first. A put-back that fails is
 * logged (its error's name only: the text can carry stored values) and the
 * rest still run; the first error is the one thrown.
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
      const undo: Array<() => Promise<unknown>> = [];
      try {
        return await work(undefined, (step) => undo.push(step));
      } catch (error) {
        for (const step of undo.reverse()) {
          await step().catch((failure: unknown) => {
            const name =
              failure instanceof Error ? failure.name : typeof failure;
            logger.warn(
              `A put-back after a failed brand write failed (${name}); the write it undoes may be left in place.`,
            );
          });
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
