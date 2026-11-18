import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import {
  anomalousApprovedConversionStatusMongoMatch,
  CANONICAL_APPROVED_CONVERSION_STATUS,
} from 'src/common/conversion-status';
import type { CanonicalConversionAddress } from 'src/quest-task-engine/conversion-provider-identity';
import { QuestConversionTransition } from 'src/quest-task-engine/schemas/quest-conversion-transition.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import {
  TasksPort,
  type ConversionRef,
  type ConversionTransition,
  type PartnerPaidWord,
  type StoredConversion,
} from './tasks.port';

type StoredRow = Record<string, unknown>;

/**
 * Every stored spelling of approved that is NOT already canonical, as the
 * backfill migration scopes it. A fresh object on every call, because Mongoose
 * changes the filter it is given.
 *
 * TOLERANT here on purpose: this is the remediation sweep, not a hot read.
 * With the exact read matcher it could never find a 'Paid' or '  PAID  ' row,
 * so those rows could never be journaled, and the backfill would then skip
 * them for lacking a transition. Deadlock. The `$ne` is load-bearing: without
 * it the sweep would re-ingest every already-canonical row through the
 * lifecycle.
 */
const nonCanonicalApprovedStatus = () => ({
  ...anomalousApprovedConversionStatusMongoMatch(),
  $ne: CANONICAL_APPROVED_CONVERSION_STATUS,
});

/** The listed fields a row has. A field it lacks stays absent. */
function present<K extends string>(
  row: StoredRow,
  fields: readonly K[],
): Partial<Record<K, unknown>> {
  const copy: Partial<Record<K, unknown>> = {};
  for (const field of fields) {
    if (field in row) copy[field] = row[field];
  }
  return copy;
}

/**
 * `TasksPort` on MongoDB (#6401 Part 10a). The commands are the ones the
 * paid-to-approved sweep sent before the move, call for call: the same
 * filters, selections and lean reads, no sort, no limit beyond `findOne`'s, no
 * `maxTimeMS` and no `.exec()`. A conversion comes back as the lean row, so the
 * payload the sweep re-ingests is the stored row it was before, ObjectIds and
 * all, and an id goes back into a filter as it came. The paid word is written
 * with `updateOne`, so the schema's timestamps still stamp `updatedAt`. A store
 * error reaches the caller as it came.
 */
@Injectable()
export class MongoTasksAdapter extends TasksPort {
  constructor(
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(QuestConversionTransition.name)
    private readonly questConversionTransitionModel: Model<QuestConversionTransition>,
  ) {
    super();
  }

  async nonCanonicalApprovedConversionIds(): Promise<ConversionRef[]> {
    const rows = (await this.conversionModel
      .find({ conversion_status: nonCanonicalApprovedStatus() }, { _id: 1 })
      .lean()) as unknown as StoredRow[];
    return rows.map((row) => ({ _id: row._id }));
  }

  async nonCanonicalApprovedConversion(
    id: unknown,
  ): Promise<StoredConversion | null> {
    return (await this.conversionModel
      .findOne({
        _id: id,
        conversion_status: nonCanonicalApprovedStatus(),
      } as never)
      .lean()) as unknown as StoredConversion | null;
  }

  async keepPartnerPaidWord(
    id: unknown,
    statusAsRead: string,
    word: PartnerPaidWord,
  ): Promise<void> {
    await this.conversionModel.updateOne(
      { _id: id, conversion_status: statusAsRead } as never,
      { $set: word },
    );
  }

  async conversionTransitions(
    address: CanonicalConversionAddress,
  ): Promise<ConversionTransition[]> {
    const rows = (await this.questConversionTransitionModel
      .find(
        {
          source: address.source,
          provider_account: address.provider_account,
          provider_conversion_id: address.provider_conversion_id,
        },
        { transition_version: 1, to_status: 1, quarantined: 1 },
      )
      .lean()) as unknown as StoredRow[];
    return rows.map(
      (row) =>
        present(row, [
          'transition_version',
          'to_status',
          'quarantined',
        ]) as ConversionTransition,
    );
  }
}

/** The tasks port, on MongoDB, for the tasks module. */
export const TASKS_PORT_PROVIDER: Provider = {
  provide: TasksPort,
  useClass: MongoTasksAdapter,
};
