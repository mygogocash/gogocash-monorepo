import { MongoSchedulerHealthAdapter } from './scheduler-health.mongo.adapter';
import type { HeartbeatBeat } from './scheduler-health.port';

const BEAT: HeartbeatBeat = {
  _id: 'gogocash-worker',
  owner_token: 'token-1',
  beat_at: new Date('2026-11-16T05:00:00.000Z'),
  boot_at: new Date('2026-11-16T04:00:00.000Z'),
};

/**
 * The duplicate-key branch has to be killed without waiting for a real race.
 * A model that rejects is enough: 11000 is `'duplicate'`, and every other
 * code still throws, which is what the writer used to decide.
 */
describe('MongoSchedulerHealthAdapter', () => {
  function adapter(updateOne: jest.Mock) {
    return new MongoSchedulerHealthAdapter({ updateOne } as never, {} as never);
  }

  it('answers duplicate for code 11000 and throws any other store error', async () => {
    const updateOne = jest
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 11000 }))
      .mockRejectedValueOnce(Object.assign(new Error('old'), { code: 11001 }))
      .mockRejectedValueOnce(new Error('mongo down'));
    const port = adapter(updateOne);

    await expect(port.recordBeat(BEAT)).resolves.toBe('duplicate');
    await expect(port.recordBeat(BEAT)).rejects.toThrow('old');
    await expect(port.recordBeat(BEAT)).rejects.toThrow('mongo down');
    expect(updateOne).toHaveBeenCalledTimes(3);
  });

  it('sends the unconditional heartbeat upsert and the flow stamp unchanged', async () => {
    const heartbeatUpdate = jest.fn().mockResolvedValue({ modifiedCount: 1 });
    const flowUpdate = jest.fn().mockResolvedValue({ modifiedCount: 1 });
    const port = new MongoSchedulerHealthAdapter(
      { updateOne: heartbeatUpdate } as never,
      { updateOne: flowUpdate } as never,
    );
    const failed = {
      last_run_at: BEAT.beat_at,
      last_outcome: 'failed' as const,
      last_error: 'mongo timed out',
    };

    await expect(port.recordBeat(BEAT)).resolves.toBe('written');
    await port.stampFlow('daily_points', failed);

    expect(heartbeatUpdate).toHaveBeenCalledWith(
      { _id: BEAT._id },
      {
        $set: {
          owner_token: BEAT.owner_token,
          beat_at: BEAT.beat_at,
          boot_at: BEAT.boot_at,
        },
      },
      { upsert: true },
    );
    expect(flowUpdate).toHaveBeenCalledWith(
      { _id: 'daily_points' },
      { $set: failed },
      { upsert: true },
    );
    expect(flowUpdate.mock.calls[0][1].$set.last_ok_at).toBeUndefined();
  });
});
