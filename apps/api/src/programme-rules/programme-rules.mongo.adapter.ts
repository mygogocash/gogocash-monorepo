import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';

import { isMongoDuplicateKey } from 'src/data-access/transaction.mongo.adapter';

import {
  ProgrammeRulesPort,
  type ProgrammeRulesWrite,
} from './programme-rules.port';
import type { ProgrammeRulesRow } from './programme-rules.report';
import {
  ProgrammeRulesRecord,
  type ProgrammeRulesKind,
} from './schemas/programme-rules-record.schema';

/**
 * `ProgrammeRulesPort` on MongoDB, the `programme_rules` collection (#6396
 * Part 3). Each method sends the query the service sent before the move:
 * - `latest`: `findOne({ source, programme_id, kind })`, sort
 *   `{ sequence: -1, recorded_at: -1, _id: -1 }`, `lean()`, `exec()`;
 * - `findByProgrammes`: `find({ source, kind, programme_id: { $in } })`,
 *   sort `{ programme_id: 1, sequence: -1 }`, `lean()`, `exec()`;
 * - `append`: `create(document)`. A duplicate key answers `false`. Any
 *   other error is rethrown. A hex `offer_ref` is stored as an ObjectId;
 * - `history`: `find({ source, programme_id })`, sort
 *   `{ recorded_at: -1, sequence: -1 }`, `limit`, `lean()`, `exec()`.
 */
@Injectable()
export class MongoProgrammeRulesAdapter extends ProgrammeRulesPort {
  constructor(
    @InjectModel(ProgrammeRulesRecord.name)
    private readonly records: Model<ProgrammeRulesRecord>,
  ) {
    super();
  }

  async latest(
    source: string,
    programmeId: string,
    kind: ProgrammeRulesKind,
  ): Promise<ProgrammeRulesRow | null> {
    return (await this.records
      .findOne({ source, programme_id: programmeId, kind })
      .sort({ sequence: -1, recorded_at: -1, _id: -1 })
      .lean()
      .exec()) as ProgrammeRulesRow | null;
  }

  async findByProgrammes(
    source: string,
    kind: ProgrammeRulesKind,
    programmeIds: readonly string[],
  ): Promise<ProgrammeRulesRow[]> {
    return (await this.records
      .find({ source, kind, programme_id: { $in: programmeIds } })
      .sort({ programme_id: 1, sequence: -1 })
      .lean()
      .exec()) as ProgrammeRulesRow[];
  }

  async append(record: ProgrammeRulesWrite): Promise<boolean> {
    try {
      await this.records.create(this.documentOf(record));
      return true;
    } catch (error) {
      if (isMongoDuplicateKey(error)) return false;
      throw error;
    }
  }

  async history(
    source: string,
    programmeId: string,
    limit: number,
  ): Promise<ProgrammeRulesRow[]> {
    return (await this.records
      .find({ source, programme_id: programmeId })
      .sort({ recorded_at: -1, sequence: -1 })
      .limit(limit)
      .lean()
      .exec()) as ProgrammeRulesRow[];
  }

  /**
   * The insert document. A hex `offer_ref` becomes an ObjectId so the
   * driver command stays the one the service sent before the move. Every
   * other field is passed through, in the service's key order.
   */
  private documentOf(record: ProgrammeRulesWrite): Record<string, unknown> {
    if (typeof record.offer_ref !== 'string' || record.offer_ref.length === 0) {
      return record;
    }
    return {
      ...record,
      offer_ref: new Types.ObjectId(record.offer_ref),
    };
  }
}

/** The programme-rules port, on MongoDB, for a module's providers. */
export const PROGRAMME_RULES_PORT_PROVIDER: Provider = {
  provide: ProgrammeRulesPort,
  useClass: MongoProgrammeRulesAdapter,
};
