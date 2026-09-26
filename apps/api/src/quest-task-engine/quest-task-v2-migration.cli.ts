import type { QuestTaskV2PreparationReport } from './quest-task-index.migration';

/*
 * Decisions for scripts/migrate-conversion-provider-identity.ts, kept free of
 * I/O so the refusal and exit-code rules are unit-testable.
 */

/** Reads the flag exactly as QuestTaskTransactionService.enabled does. */
export function questTaskV2FlagEnabled(value: string | undefined): boolean {
  return value?.trim().toLowerCase() === 'true';
}

export function assertQuestTaskV2MigrationApplyAllowed(options: {
  apply: boolean;
  questTaskV2Enabled: string | undefined;
}): void {
  if (options.apply && questTaskV2FlagEnabled(options.questTaskV2Enabled)) {
    throw new Error(
      'Disable QUEST_TASK_V2_ENABLED and pause conversion writers before applying the index migration.',
    );
  }
}

export function assertQuestTaskV2MigrationTarget(options: {
  apply: boolean;
  confirmDatabase: string | undefined;
  databaseName: string;
}): void {
  if (options.apply && options.confirmDatabase !== options.databaseName) {
    throw new Error(
      `Apply requires --confirm-database=${options.databaseName}.`,
    );
  }
}

/**
 * 0 only when nothing blocks apply and the database is fully migrated, so a
 * dry-run with a blocker or remaining work fails the shell step while its
 * JSON report is still printed.
 */
export function questTaskV2MigrationExitCode(
  report: Pick<
    QuestTaskV2PreparationReport,
    'ready_to_apply' | 'migration_complete'
  >,
): 0 | 1 {
  return report.ready_to_apply && report.migration_complete ? 0 : 1;
}
