import { NestFactory } from '@nestjs/core';
import { AppModule } from 'src/app.module';
import { QuestReconciliationService } from 'src/quest-task-engine/quest-reconciliation.service';
import {
  isPostgresScriptStore,
  openScriptPgPool,
  redactPostgresSecrets,
} from './pg-script-pool';

function positiveInteger(name: string, fallback: number): number {
  const prefix = `--${name}=`;
  const raw = process.argv.find((argument) => argument.startsWith(prefix));
  if (!raw) return fallback;
  const value = Number(raw.slice(prefix.length));
  if (!Number.isSafeInteger(value) || value < 1 || value > 10_000) {
    throw new Error(`${name} must be an integer between 1 and 10000.`);
  }
  return value;
}

export async function runQuestTaskEventReconciliation(
  reconciliation: Pick<
    QuestReconciliationService,
    | 'requeueRetryable'
    | 'reconcileMissingOutbox'
    | 'resolveAuthoritativeQuarantine'
  >,
  limit = 500,
  quarantineLimit = 100,
) {
  const requeued_retryable = await reconciliation.requeueRetryable(limit);
  const repaired_outbox = await reconciliation.reconcileMissingOutbox(limit);
  const resolved_quarantine =
    await reconciliation.resolveAuthoritativeQuarantine(quarantineLimit);
  return { requeued_retryable, repaired_outbox, resolved_quarantine };
}

export async function runQuestTaskEventReconciliationCli(
  env: NodeJS.ProcessEnv = process.env,
) {
  if (env.QUEST_TASK_V2_ENABLED !== 'true') {
    throw new Error(
      'QUEST_TASK_V2_ENABLED=true is required for quest event reconciliation.',
    );
  }
  const usePostgres = isPostgresScriptStore(env);
  if (usePostgres) {
    // Fail closed before booting Nest/ScheduleModule when POSTGRES_URL or TLS is invalid.
    const opened = openScriptPgPool(env);
    await opened.pool.end().catch(() => undefined);
  }
  const limit = positiveInteger('limit', 500);
  const quarantineLimit = positiveInteger('quarantine-limit', 100);
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn', 'log'],
  });
  try {
    const reconciliation = app.get(QuestReconciliationService);
    const result = await runQuestTaskEventReconciliation(
      reconciliation,
      limit,
      quarantineLimit,
    );
    console.log(JSON.stringify(result, null, 2));
    return result;
  } finally {
    await app.close();
  }
}

if (require.main === module) {
  void runQuestTaskEventReconciliationCli(process.env).catch((error) => {
    console.error(
      redactPostgresSecrets(
        error instanceof Error ? error.message : String(error),
        process.env.POSTGRES_URL,
      ),
    );
    process.exitCode = 1;
  });
}
