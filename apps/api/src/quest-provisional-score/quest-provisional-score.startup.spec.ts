import { ServiceUnavailableException } from '@nestjs/common';
import type { Connection } from 'mongoose';
import type { Pool } from 'pg';

import { QuestProvisionalScoreStartupGuard } from './quest-provisional-score.startup';

describe('QuestProvisionalScoreStartupGuard', () => {
  const savedEnv = {
    DATA_STORE: process.env.DATA_STORE,
    POSTGRES_URL: process.env.POSTGRES_URL,
    POSTGRES_PRODUCTION_ENABLED: process.env.POSTGRES_PRODUCTION_ENABLED,
    QUEST_PROVISIONAL_SCORE_MODE: process.env.QUEST_PROVISIONAL_SCORE_MODE,
    QUEST_PROVISIONAL_SCORE_QUEST_IDS:
      process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS,
    QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED:
      process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED,
  };

  afterEach(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  function enablePostgresShadow() {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_PRODUCTION_ENABLED = '1';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full&channel_binding=require';
    process.env.QUEST_PROVISIONAL_SCORE_MODE = 'shadow';
    process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS = '65a000000000000000000001';
    process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'true';
  }

  it('skips Mongo topology/index checks and passes when all 5 PG tables exist', async () => {
    enablePostgresShadow();
    const deadMongo = { db: undefined } as unknown as Connection;
    const query = jest.fn().mockResolvedValue({ rows: [{ rel: 'public.ok' }] });
    const guard = new QuestProvisionalScoreStartupGuard(deadMongo, {
      query,
    } as unknown as Pool);

    await expect(guard.onModuleInit()).resolves.toBeUndefined();
    expect(query).toHaveBeenCalledTimes(5);
  });

  it('fails closed when DATA_STORE=postgres and POSTGRES_POOL is missing', async () => {
    enablePostgresShadow();
    const deadMongo = { db: undefined } as unknown as Connection;
    const guard = new QuestProvisionalScoreStartupGuard(deadMongo, null);

    await expect(guard.onModuleInit()).rejects.toThrow(
      ServiceUnavailableException,
    );
  });

  it('fails closed when a required Postgres table is missing', async () => {
    enablePostgresShadow();
    const deadMongo = { db: undefined } as unknown as Connection;
    const query = jest
      .fn()
      .mockResolvedValueOnce({ rows: [{ rel: 'public.ok' }] })
      .mockResolvedValueOnce({ rows: [{ rel: null }] })
      .mockResolvedValue({ rows: [{ rel: 'public.ok' }] });
    const guard = new QuestProvisionalScoreStartupGuard(deadMongo, {
      query,
    } as unknown as Pool);

    await expect(guard.onModuleInit()).rejects.toThrow(
      /quest_conversion_score_states/,
    );
  });
});
