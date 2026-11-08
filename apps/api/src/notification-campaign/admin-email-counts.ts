import {
  ADMIN_V2_EMAIL_COUNT_CHANNELS,
  NOTIFICATION_ACTIVITY_CHANNEL,
  type AdminV2EmailCountChannel,
  type AdminV2EmailCountFailure,
  type AdminV2EmailCountRow,
  type AdminV2EmailCountsLedger,
} from '@gogocash/contracts';
import type { PipelineStage } from 'mongoose';

import { NOTIFICATION_EVENT_CATALOG } from 'src/notification/notification-event.catalog';
import { OPS_ALERT_EVENT_KEYS } from 'src/ops-alert/ops-alert-event.catalog';

/**
 * #5723 (email slice 2.3): the pure parts of the 30-day email counts. The
 * service (`admin-email-counts.service.ts`) runs one aggregate per ledger
 * and folds what comes back with `foldEmailCounts`.
 */

/** Each ledger's aggregate fails after this long; a timeout never reads as 0. */
export const EMAIL_COUNTS_MAX_TIME_MS = 10_000;

/** One `$group` bucket: a message, a channel, a status and a failure kind. */
export type EmailCountGroup = {
  _id: {
    event_key: string;
    channel: string;
    status?: string | null;
    kind?: string | null;
  };
  count: number;
  last_sent_at?: Date | null;
};

/** The rows a ledger always answers: each message on its channels. */
export type EmailCountPlanEntry = {
  event_key: string;
  channels: readonly AdminV2EmailCountChannel[];
};

const KNOWN_CHANNELS: ReadonlySet<string> = new Set(
  ADMIN_V2_EMAIL_COUNT_CHANNELS,
);

/**
 * The aggregate for one ledger. The `$match` is the count index's prefix
 * (`event_key`, `channel`, `createdAt`), so it bounds the read to the
 * window's rows; the `$group` reads only the status, the failure kind and
 * the sent time, never a member id, an address or a provider id.
 */
export function emailCountsPipeline(input: {
  keys: readonly string[];
  channels: readonly string[];
  from: Date;
  to: Date;
}): PipelineStage[] {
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

/**
 * Every member message in catalog order, on the channels the catalog gives
 * it, then `in_app`: the Activity row every occurrence writes.
 */
export function memberCountPlan(): EmailCountPlanEntry[] {
  return Object.values(NOTIFICATION_EVENT_CATALOG).map((event) => ({
    event_key: event.key,
    channels: [
      ...ADMIN_V2_EMAIL_COUNT_CHANNELS.filter(
        (channel) =>
          channel !== NOTIFICATION_ACTIVITY_CHANNEL &&
          (event.channels as readonly string[]).includes(channel),
      ),
      NOTIFICATION_ACTIVITY_CHANNEL,
    ],
  }));
}

/** Every ops alert kind, by email: the only channel ops alerts use. */
export function opsCountPlan(): EmailCountPlanEntry[] {
  return OPS_ALERT_EVENT_KEYS.map((key) => ({
    event_key: key,
    channels: ['email'],
  }));
}

type Tally = {
  sent: number;
  failed: number;
  kinds: Map<string, number>;
  no_outcome: number;
  last: number | null;
};

const emptyTally = (): Tally => ({
  sent: 0,
  failed: 0,
  kinds: new Map(),
  no_outcome: 0,
  last: null,
});

function byCountThenKind(
  a: AdminV2EmailCountFailure,
  b: AdminV2EmailCountFailure,
): number {
  return b.count - a.count || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0);
}

/**
 * The ledger's buckets as one row per planned message and channel, zeros
 * included, in plan order. A known channel the plan leaves out gets a row
 * only when the ledger has rows for it. A message outside the plan never
 * gets a row (rows are drawn from the plan), and an unknown channel and a
 * status other than sent, failed or claimed count nowhere. Only the listed
 * fields leave: whatever else a bucket carries is dropped.
 */
export function foldEmailCounts(
  ledger: AdminV2EmailCountsLedger,
  plan: readonly EmailCountPlanEntry[],
  groups: readonly EmailCountGroup[],
): AdminV2EmailCountRow[] {
  const tallies = new Map<string, Tally>();
  const slot = (event: string, channel: string) => `${event}\u0000${channel}`;

  for (const group of groups) {
    const { event_key, channel, status } = group._id;
    if (!KNOWN_CHANNELS.has(channel)) continue;
    const id = slot(event_key, channel);
    const tally = tallies.get(id) ?? emptyTally();
    const count = Number(group.count) || 0;
    if (status === 'sent') {
      tally.sent += count;
      const at =
        group.last_sent_at instanceof Date
          ? group.last_sent_at.getTime()
          : Number.NaN;
      if (Number.isFinite(at) && (tally.last === null || at > tally.last)) {
        tally.last = at;
      }
    } else if (status === 'failed') {
      tally.failed += count;
      const kind = group._id.kind ? String(group._id.kind) : 'unknown';
      tally.kinds.set(kind, (tally.kinds.get(kind) ?? 0) + count);
    } else if (status === 'claimed') {
      tally.no_outcome += count;
    } else {
      continue;
    }
    tallies.set(id, tally);
  }

  const rows: AdminV2EmailCountRow[] = [];
  for (const entry of plan) {
    const extra = ADMIN_V2_EMAIL_COUNT_CHANNELS.filter(
      (channel) =>
        !entry.channels.includes(channel) &&
        tallies.has(slot(entry.event_key, channel)),
    );
    for (const channel of [...entry.channels, ...extra]) {
      const tally = tallies.get(slot(entry.event_key, channel)) ?? emptyTally();
      rows.push({
        ledger,
        event_key: entry.event_key,
        channel,
        sent: tally.sent,
        failed: tally.failed,
        failed_by_kind: [...tally.kinds]
          .map(([kind, count]) => ({ kind, count }))
          .sort(byCountThenKind),
        no_outcome: tally.no_outcome,
        last_sent_at:
          tally.last === null ? null : new Date(tally.last).toISOString(),
      });
    }
  }
  return rows;
}
