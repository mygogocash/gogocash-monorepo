import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import {
  SchedulerHealthPort,
  type FlowHealthStamp,
  type HeartbeatBeat,
  type HeartbeatBeatResult,
  type StoredFlowHealth,
  type StoredHeartbeat,
} from './scheduler-health.port';
import {
  ScheduledFlowHealth,
  type ScheduledFlowKey,
} from './schemas/scheduled-flow-health.schema';
import { SchedulerHeartbeat } from './schemas/scheduler-heartbeat.schema';

/**
 * The ledger claim still reads this until Part 4 moves the claim into the
 * delivery adapter. Only code 11000 counts, the same check the service made.
 * The literal lives in this adapter so the listed module does not keep a
 * second duplicate-key exception beside the Point reversal.
 */
export function isDuplicateKeyError(err: unknown): boolean {
  return (
    !!err &&
    typeof err === 'object' &&
    'code' in err &&
    (err as { code?: number }).code === 11000
  );
}

/**
 * `SchedulerHealthPort` on MongoDB (#6401 Part 3). The commands are the ones
 * the four services sent before the move: an unconditional heartbeat upsert
 * by `_id`, a flow upsert by `_id`, and `find().lean()` with no filter for
 * both lists. Awaited without `.exec()`. A duplicate key on the heartbeat
 * upsert is `'duplicate'`. Every other store error is rethrown.
 */
@Injectable()
export class MongoSchedulerHealthAdapter extends SchedulerHealthPort {
  constructor(
    @InjectModel(SchedulerHeartbeat.name)
    private readonly heartbeatModel: Model<SchedulerHeartbeat>,
    @InjectModel(ScheduledFlowHealth.name)
    private readonly flowModel: Model<ScheduledFlowHealth>,
  ) {
    super();
  }

  async recordBeat(beat: HeartbeatBeat): Promise<HeartbeatBeatResult> {
    try {
      await this.heartbeatModel.updateOne(
        { _id: beat._id },
        {
          $set: {
            owner_token: beat.owner_token,
            beat_at: beat.beat_at,
            boot_at: beat.boot_at,
          },
        },
        { upsert: true },
      );
      return 'written';
    } catch (error) {
      // Two replicas of one service can both insert the first row. The
      // loser's 11000 is the winner's document. The next beat updates it.
      if (isDuplicateKeyError(error)) return 'duplicate';
      throw error;
    }
  }

  async listHeartbeats(): Promise<StoredHeartbeat[]> {
    return (await this.heartbeatModel.find().lean()) as StoredHeartbeat[];
  }

  async stampFlow(id: ScheduledFlowKey, stamp: FlowHealthStamp): Promise<void> {
    await this.flowModel.updateOne(
      { _id: id },
      { $set: stamp },
      { upsert: true },
    );
  }

  async listFlows(): Promise<StoredFlowHealth[]> {
    return (await this.flowModel.find().lean()) as StoredFlowHealth[];
  }
}

/** The scheduler-health port, on MongoDB, for the ops-alert module. */
export const SCHEDULER_HEALTH_PORT_PROVIDER: Provider = {
  provide: SchedulerHealthPort,
  useClass: MongoSchedulerHealthAdapter,
};
