import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel, getModelToken } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from '../admin/summary/admin-v2-summary';

import {
  ProblemReportPort,
  type NewProblemReportRecord,
  type StoredProblemReportSettings,
} from './problem-report.port';
import { PostgresProblemReportAdapter } from './problem-report.postgres.adapter';
import { ProblemReportRecord } from './schemas/problem-report-record.schema';
import {
  PROBLEM_REPORT_SETTINGS_ID,
  ProblemReportSettings,
} from './schemas/problem-report-settings.schema';

/**
 * `ProblemReportPort` on MongoDB, the `problem_report_settings` and
 * `problem_report_records` collections (#6400 Part 1). Each method sends the
 * query the service sent before the move, call for call:
 * - `findSettings`: `findById('singleton')`, `maxTimeMS(5000)`, `lean()`,
 *   `exec()`;
 * - `setAddress`: `findByIdAndUpdate` with `$set { email, updated_by }` and
 *   `$setOnInsert { _id }`, options `{ upsert: true, returnDocument: 'after' }`,
 *   `lean()`, `exec()`;
 * - `countRecordsSince`: `countDocuments({ _id: { $gte: <ObjectId of that
 *   second> } })`, `maxTimeMS(5000)`, `exec()`;
 * - `insertRecord`: `create(row)`;
 * - `deleteRecord`: `deleteOne({ _id })`.
 *
 * Both reads are lean and the settings write is lean, so a row is the stored
 * document as it was.
 */
@Injectable()
export class MongoProblemReportAdapter extends ProblemReportPort {
  constructor(
    @InjectModel(ProblemReportSettings.name)
    private readonly settingsModel: Model<ProblemReportSettings>,
    @InjectModel(ProblemReportRecord.name)
    private readonly recordModel: Model<ProblemReportRecord>,
  ) {
    super();
  }

  async findSettings(): Promise<StoredProblemReportSettings | null> {
    return (await this.settingsModel
      .findById(PROBLEM_REPORT_SETTINGS_ID)
      .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
      .lean()
      .exec()) as StoredProblemReportSettings | null;
  }

  async setAddress(
    email: string | null,
    updatedBy: string,
  ): Promise<StoredProblemReportSettings | null> {
    return (await this.settingsModel
      .findByIdAndUpdate(
        PROBLEM_REPORT_SETTINGS_ID,
        {
          $set: { email, updated_by: updatedBy },
          $setOnInsert: { _id: PROBLEM_REPORT_SETTINGS_ID },
        },
        { upsert: true, returnDocument: 'after' },
      )
      .lean()
      .exec()) as StoredProblemReportSettings | null;
  }

  async countRecordsSince(since: Date): Promise<number> {
    const first = Types.ObjectId.createFromTime(
      Math.floor(since.getTime() / 1000),
    );
    return this.recordModel
      .countDocuments({ _id: { $gte: first } })
      .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
      .exec();
  }

  async insertRecord(row: NewProblemReportRecord): Promise<void> {
    await this.recordModel.create(row);
  }

  async deleteRecord(id: Types.ObjectId): Promise<void> {
    await this.recordModel.deleteOne({ _id: id });
  }
}

/** The problem report port, routed by `DATA_STORE` (`mongo` default, `postgres` fail-closed). */
export const PROBLEM_REPORT_PORT_PROVIDER: Provider = {
  provide: ProblemReportPort,
  useFactory: (
    pool: Pool | null | undefined,
    settingsModel: Model<ProblemReportSettings> | undefined,
    recordModel: Model<ProblemReportRecord> | undefined,
  ): ProblemReportPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresProblemReportAdapter(pool);
    }
    if (!settingsModel || !recordModel) {
      throw new Error(
        'MongoProblemReportAdapter requires ProblemReportSettings and ProblemReportRecord models when DATA_STORE is mongo.',
      );
    }
    return new MongoProblemReportAdapter(settingsModel, recordModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(ProblemReportSettings.name), optional: true },
    { token: getModelToken(ProblemReportRecord.name), optional: true },
  ],
};
