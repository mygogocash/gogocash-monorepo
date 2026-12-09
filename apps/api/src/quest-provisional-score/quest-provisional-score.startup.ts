import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';

import {
  QUEST_PROVISIONAL_SCORE_REQUIRED_INDEXES,
  QuestProvisionalScoreObservedIndex,
  questProvisionalScoreIndexMatches,
} from './quest-provisional-score.indexes';
import { awaitMongoReadiness } from './quest-provisional-score.mongo-readiness';
import {
  provisionalScoreConsumerEnabled,
  provisionalScoreMode,
  provisionalScoreQuestIds,
} from './quest-provisional-score.policy';

const REQUIRED_POSTGRES_TABLES = [
  'quest_conversion_score_events',
  'quest_conversion_score_states',
  'quest_provisional_score_jobs',
  'quest_provisional_score_leases',
  'quest_user_score_projections',
] as const;

@Injectable()
export class QuestProvisionalScoreStartupGuard implements OnModuleInit {
  private readonly logger = new Logger(QuestProvisionalScoreStartupGuard.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @Optional()
    @Inject(POSTGRES_POOL)
    private readonly pgPool: Pool | null = null,
  ) {}

  async onModuleInit(): Promise<void> {
    const mode = provisionalScoreMode();
    const consumer = provisionalScoreConsumerEnabled();
    const ids = provisionalScoreQuestIds();
    this.logger.log(
      `scheduler-ownership quest_provisional_score=${mode} quest_provisional_consumer=${consumer} quest_allowlist_count=${ids.size}`,
    );
    if (mode === 'off') return;
    this.assertRawAllowlist(ids);
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      await this.assertPostgresTablesReady();
    } else {
      // Nest resolves providers before Mongoose has necessarily opened. Reading
      // `connection.db` here on a cold boot found `undefined` and threw a FATAL
      // bootstrap error — which reads exactly like the topology check below
      // failing, and cost this feature months switched off on a wrong diagnosis.
      // Wait, but bounded: a connection that never opens must still fail the boot.
      await awaitMongoReadiness(this.connection);
      await this.assertTransactionalTopology();
      await this.assertRequiredIndexes();
    }
    if (!consumer) {
      this.logger.warn(
        'quest_provisional_score_consumer_disabled active_mode_requires_operator_monitoring=true',
      );
    }
  }

  private async assertPostgresTablesReady(): Promise<void> {
    if (!this.pgPool) {
      throw new ServiceUnavailableException(
        'Quest provisional score Postgres readiness is unavailable.',
      );
    }
    const missing: string[] = [];
    for (const table of REQUIRED_POSTGRES_TABLES) {
      const { rows } = await this.pgPool.query<{ rel: string | null }>(
        'SELECT to_regclass($1) AS rel',
        [table],
      );
      if (!rows[0]?.rel) missing.push(table);
    }
    if (missing.length > 0) {
      throw new ServiceUnavailableException(
        `Quest provisional score Postgres tables are missing (${missing.join(', ')}). Run migrations before activation.`,
      );
    }
  }

  private assertRawAllowlist(validIds: ReadonlySet<string>): void {
    const raw = String(process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS ?? '');
    const tokens = raw
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    if (
      tokens.length === 0 ||
      validIds.size !== tokens.length ||
      tokens.some((value) => !/^[a-f0-9]{24}$/i.test(value))
    ) {
      throw new ServiceUnavailableException(
        'Quest provisional score allowlist is missing or invalid.',
      );
    }
  }

  private async assertTransactionalTopology(): Promise<void> {
    if (!this.connection.db) {
      throw new ServiceUnavailableException(
        'Quest provisional score Mongo readiness is unavailable.',
      );
    }
    const hello = await this.connection.db.admin().command({ hello: 1 });
    const transactional =
      typeof hello.logicalSessionTimeoutMinutes === 'number' &&
      hello.logicalSessionTimeoutMinutes > 0 &&
      (typeof hello.setName === 'string' || hello.msg === 'isdbgrid');
    if (!transactional) {
      throw new ServiceUnavailableException(
        'Quest provisional score requires Mongo replica-set transactions.',
      );
    }
  }

  private async assertRequiredIndexes(): Promise<void> {
    const missing: string[] = [];
    for (const required of QUEST_PROVISIONAL_SCORE_REQUIRED_INDEXES) {
      let indexes: QuestProvisionalScoreObservedIndex[];
      try {
        indexes = (await this.connection
          .db!.collection(required.collection)
          .indexes()) as unknown as QuestProvisionalScoreObservedIndex[];
      } catch (error) {
        if ((error as { code?: number })?.code === 26) {
          missing.push(`${required.collection}.${required.name}`);
          continue;
        }
        throw error;
      }
      const match = indexes.some((index) =>
        questProvisionalScoreIndexMatches(required, index),
      );
      if (!match) missing.push(`${required.collection}.${required.name}`);
    }
    if (missing.length > 0) {
      throw new ServiceUnavailableException(
        `Quest provisional score indexes are missing (${missing.join(', ')}). Run the guarded operator preflight before activation.`,
      );
    }
  }
}
