import type { PipelineStage } from 'mongoose';

import type { EmailCountQuery } from './notification-delivery.port';

/**
 * The aggregate for one ledger's 30-day counts, as `admin-email-counts.ts`
 * built it before the move. The `$match` is the count index's prefix
 * (`event_key`, `channel`, `createdAt`), so it bounds the read to the
 * window's rows; the `$group` reads only the status, the failure kind and the
 * sent time, never a member id, an address or a provider id. The ops alert
 * ledger's adapter runs the same pipeline on its own collection.
 */
export function emailCountsPipeline(input: EmailCountQuery): PipelineStage[] {
  return [
    {
      $match: {
        event_key: { $in: [...input.keys] },
        channel: { $in: [...input.channels] },
        createdAt: { $gte: input.from, $lt: input.to },
      },
    },
    {
      $group: {
        _id: {
          event_key: '$event_key',
          channel: '$channel',
          status: '$status',
          kind: '$provider_error_kind',
        },
        count: { $sum: 1 },
        last_sent_at: { $max: '$sent_at' },
      },
    },
  ];
}
