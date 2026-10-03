import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { OpsAlertService } from './ops-alert.service';
import {
  SCHEDULED_FLOW_KEYS,
  ScheduledFlowHealth,
  type ScheduledFlowKey,
} from './schemas/scheduled-flow-health.schema';

/**
 * Contract v0 §9.6 (review GRAPH-8): how long each Solana loop may go without
 * a successful tick before it counts as stale. The loops tick every 5 s
 * (sender), 10 s (reconciler) and 60 s (watcher).
 *
 * The same numbers serve the three readers: the challenge gate (§7.1 step 5,
 * sender), the sender's own gate (§9 table and D-W6, watcher) and the
 * watchdog's stale alert.
 */
export const SOLANA_FLOW_STALE_AFTER_MS = {
  solana_sender: 60_000,
  solana_reconciler: 60_000,
  solana_watcher: 300_000,
} as const;

export type SolanaFlowKey = keyof typeof SOLANA_FLOW_STALE_AFTER_MS;

const SOLANA_FLOW_KEYS = Object.keys(
  SOLANA_FLOW_STALE_AFTER_MS,
) as SolanaFlowKey[];

/**
 * A Solana flow whose loop has registered its key in SCHEDULED_FLOW_KEYS.
 *
 * `solana_sender` and `solana_reconciler` since A5 (#2989, `SolanaRailCron`)
 * and `solana_watcher` since A6 (#2990, `SolanaWatcherCron`). §9.6 requires
 * each key to be wired to its loop in the same PR, because a key without a
 * writer reads as a permanent outage. Registering a key is the one switch: it
 * lets the loop call `record` (this type) and it makes the watchdog read that
 * key (`registeredSolanaFlows`).
 */
export type RegisteredSolanaFlowKey = Extract<ScheduledFlowKey, SolanaFlowKey>;

/**
 * What a loop's tick reports. `ran` means it did its work; `gated` means a
 * brake or a gate (§7.5, §9 table) stopped it before any work.
 */
export type SolanaFlowTickOutcome = 'ran' | 'gated';

export type SolanaFlowStaleStatus =
  'rail_off' | 'no_registered_flows' | 'healthy' | 'stale_alerted';

/** The Solana flows a loop PR has registered, in catalogue order. */
export function registeredSolanaFlows(
  registered: readonly string[] = SCHEDULED_FLOW_KEYS,
): SolanaFlowKey[] {
  return SOLANA_FLOW_KEYS.filter((key) => registered.includes(key));
}

/**
 * The §7.5 opt-in: only the literal `'true'` turns the rail on. Read here, in
 * this service's own environment, as §9.6 requires: the watchdog runs on the
 * web service, which never runs the loops.
 */
function isSolanaRailEnabled(env: NodeJS.ProcessEnv): boolean {
  return env.SOLANA_WITHDRAW_ENABLED === 'true';
}

function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function validDate(value: unknown): Date | undefined {
  return value instanceof Date && !Number.isNaN(value.getTime())
    ? value
    : undefined;
}

/**
 * Fresh when the last success is at most `thresholdMs` old.
 *
 * Measured on `last_ok_at`, not `last_run_at`: a loop that throws on every
 * tick keeps running but does none of its work. A stamp up to one threshold
 * in the future (clock skew between services) is tolerated; one further ahead
 * means a broken clock and is not trusted, or a dead loop would stay fresh
 * for as long as the clock is wrong.
 */
function isFreshAt(
  lastOk: Date | undefined,
  thresholdMs: number,
  now: Date,
): boolean {
  if (!lastOk) return false;
  const age = now.getTime() - lastOk.getTime();
  return age <= thresholdMs && age >= -thresholdMs;
}

/**
 * The stored failure reason: the error's class name only.
 *
 * Never its message. A transport error from an RPC client can carry the
 * request URL, and `SOLANA_RPC_URL` is a secret (§7.10). This is also why the
 * Solana loops write through here, not through
 * `ScheduledFlowHealthService.record`, which stores the message.
 */
function safeReason(error: unknown): string {
  return error instanceof Error && error.name ? error.name : 'unknown error';
}

interface FlowRow {
  _id?: unknown;
  last_ok_at?: unknown;
}

/**
 * Per-job heartbeat for the Solana sender, reconciler and watcher (§9.6).
 *
 * One `scheduled_flow_health` document per loop, the shape the existing flows
 * already write (`last_run_at`, `last_outcome`, `last_ok_at`). The loops write
 * it with `record`; the challenge gate and the sender read it with
 * `isSenderFresh` and `isWatcherFresh`; the scheduler watchdog's tick runs
 * `checkAndAlertStale`.
 *
 * Nothing here runs or reads while the rail is off: a loop gated before any
 * work writes nothing, the watchdog reader needs
 * `SOLANA_WITHDRAW_ENABLED === 'true'` and a registered key, and the gate
 * readers are called only by rail routes and loops that are themselves gated.
 */
@Injectable()
export class SolanaFlowHeartbeatService {
  private readonly logger = new Logger(SolanaFlowHeartbeatService.name);

  constructor(
    @InjectModel(ScheduledFlowHealth.name)
    private readonly healthModel: Model<ScheduledFlowHealth>,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  /**
   * Run one tick and record what happened.
   *
   * - `ran`: stamps ok and moves `last_ok_at`.
   * - `gated`: writes NOTHING, so a braked flow reads as stale (§9.6). That
   *   is intended: a stale watcher holds the sender, and a stale sender makes
   *   the challenge refuse with `maintenance`.
   * - throws: stamps `failed`, leaves `last_ok_at` alone, and rethrows the
   *   original error, so the loop's own failure handling is unchanged.
   *
   * The stamp time is the tick's start, so the heartbeat never claims more
   * freshness than the work earned. A failed stamp is logged and swallowed:
   * the heartbeat then goes stale, which fails closed.
   *
   * `last_ok_at` only moves forward (`$max`): if two ticks overlap and the
   * older one finishes last, the field the gates read keeps the newer
   * success. `last_run_at` and `last_outcome` are plain writes, so their
   * order assumes the loop runs one tick per flow at a time.
   */
  async record(
    flow: RegisteredSolanaFlowKey,
    tick: () => Promise<SolanaFlowTickOutcome>,
    now: Date = new Date(),
  ): Promise<SolanaFlowTickOutcome> {
    let outcome: SolanaFlowTickOutcome;
    try {
      outcome = await tick();
    } catch (error) {
      await this.stamp(flow, {
        $set: {
          last_run_at: now,
          last_outcome: 'failed',
          last_error: safeReason(error),
        },
      });
      throw error;
    }
    if (outcome === 'ran') {
      await this.stamp(flow, {
        $set: { last_run_at: now, last_outcome: 'ok', last_error: null },
        $max: { last_ok_at: now },
      });
    }
    return outcome;
  }

  /**
   * Challenge gate (§7.1 step 5, §9.6): has the sender succeeded within 60 s?
   * False when it never ran, keeps failing, or the read fails.
   */
  isSenderFresh(now: Date = new Date()): Promise<boolean> {
    return this.isFresh('solana_sender', now);
  }

  /**
   * Sender gate (§9 table, D-W6): has the watcher succeeded within 300 s? No
   * money moves while nobody is watching.
   */
  isWatcherFresh(now: Date = new Date()): Promise<boolean> {
    return this.isFresh('solana_watcher', now);
  }

  /**
   * `GET rail` (#2991, contract v0 §7.3): whole seconds since each loop's
   * last successful tick, or null when it never succeeded. A stamp from the
   * future (clock skew) reads as 0. A failed read rejects: the admin sees
   * the error rather than an age the database did not give.
   */
  async lastOkAgesSeconds(
    now: Date = new Date(),
  ): Promise<Record<SolanaFlowKey, number | null>> {
    const rows = (await this.healthModel
      .find({ _id: { $in: SOLANA_FLOW_KEYS } }, { last_ok_at: 1 })
      .lean()) as unknown as FlowRow[];
    const lastOkByFlow = new Map(
      rows.map((row) => [String(row._id ?? ''), validDate(row.last_ok_at)]),
    );
    const ages = {} as Record<SolanaFlowKey, number | null>;
    for (const flow of SOLANA_FLOW_KEYS) {
      const lastOk = lastOkByFlow.get(flow);
      ages[flow] = lastOk
        ? Math.max(0, Math.floor((now.getTime() - lastOk.getTime()) / 1000))
        : null;
    }
    return ages;
  }

  /**
   * The stale reader inside `SchedulerHeartbeatWatchdogCron`'s tick (§9.6).
   *
   * Reads only when the rail is on in THIS service's environment, and only the
   * keys a loop has registered. A stale key raises `ops.solana.flow_stale`,
   * one alert per flow. The occurrence is the flow, the last success that went
   * stale and the UTC day, as in the scheduler watchdog: concurrent ticks on
   * several services dedupe on the ops-alert ledger, and an unresolved stall
   * re-alerts once a day. A failed read rejects, for the cron to log.
   */
  async checkAndAlertStale(
    now: Date = new Date(),
    env: NodeJS.ProcessEnv = process.env,
    flows: readonly SolanaFlowKey[] = registeredSolanaFlows(),
  ): Promise<SolanaFlowStaleStatus> {
    if (!isSolanaRailEnabled(env)) return 'rail_off';
    if (flows.length === 0) return 'no_registered_flows';

    const rows = (await this.healthModel
      .find({ _id: { $in: [...flows] } }, { last_ok_at: 1 })
      .lean()) as unknown as FlowRow[];
    const lastOkByFlow = new Map(
      rows.map((row) => [String(row._id ?? ''), validDate(row.last_ok_at)]),
    );

    const stale = flows.filter(
      (flow) =>
        !isFreshAt(
          lastOkByFlow.get(flow),
          SOLANA_FLOW_STALE_AFTER_MS[flow],
          now,
        ),
    );
    if (stale.length === 0) return 'healthy';

    for (const flow of stale) {
      const lastOk = lastOkByFlow.get(flow);
      await this.opsAlerts.dispatch({
        event: 'ops.solana.flow_stale',
        occurrenceId: `${flow}:${lastOk?.toISOString() ?? 'never'}:${utcDay(now)}`,
        vars: {
          reference: flow,
          ...(lastOk ? { occurredAt: lastOk.toISOString() } : {}),
          occurredAtFailure: now.toISOString(),
        },
      });
    }
    // Warn, not error: a braked flow reads as stale on purpose (§9.6).
    this.logger.warn(`Solana flows stale: ${stale.join(', ')}.`);
    return 'stale_alerted';
  }

  private async isFresh(flow: SolanaFlowKey, now: Date): Promise<boolean> {
    try {
      const row = (await this.healthModel
        .findOne({ _id: flow }, { last_ok_at: 1 })
        .lean()) as unknown as FlowRow | null;
      return isFreshAt(
        validDate(row?.last_ok_at),
        SOLANA_FLOW_STALE_AFTER_MS[flow],
        now,
      );
    } catch (error) {
      // Fails closed, like the halt latch: an unreadable heartbeat is stale.
      this.logger.warn(
        `Could not read the ${flow} heartbeat, treating it as stale: ${safeReason(error)}`,
      );
      return false;
    }
  }

  private async stamp(
    flow: SolanaFlowKey,
    update: {
      $set: Record<string, unknown>;
      $max?: { last_ok_at: Date };
    },
  ): Promise<void> {
    try {
      await this.healthModel.updateOne({ _id: flow }, update, {
        upsert: true,
      });
    } catch (error) {
      // Reporting must never break the work it reports on.
      this.logger.warn(`Could not record ${flow} health: ${safeReason(error)}`);
    }
  }
}
