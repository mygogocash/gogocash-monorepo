import type { ClientSession } from 'mongoose';

import type { CategoryIntegrityService } from 'src/policy/category-integrity.service';

/** Registers a step that puts a legacy (non-transactional) write back. */
export type Compensate = (undo: () => Promise<unknown>) => void;

/**
 * The write unit brand grouping (#2875) and the brand join (#5486 slice C)
 * share: one transaction once the category-integrity switch is on. Before
 * that there are no transactions, so each write registers how to put it back
 * and a failure puts everything back, newest first.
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
          await step().catch(() => undefined);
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
