/**
 * #6398 Part 6 step 4: command replay for the write that replaced a direct
 * `findOneAndUpdate` on settings - the port method must send the same command
 * the service sent before the move. Pins live in the adapter spec too; this
 * file names the replay explicitly for the Part handoff.
 */
import { MongoGototrackAdapter } from './gototrack.mongo.adapter';

const USER = '64b000000000000000000099';

describe('Gototrack settings upsert command replay (#6398 Part 6)', () => {
  it("replays main's findOneAndUpdate filter, $set, returnDocument and upsert", async () => {
    const calls: unknown[][] = [];
    const findOneAndUpdate = jest.fn((...args: unknown[]) => {
      calls.push(args);
      return { lean: () => Promise.resolve({ user_id: USER, enabled: true }) };
    });
    await new MongoGototrackAdapter(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { findOneAndUpdate } as never,
      {} as never,
    ).upsertUserSettings(USER, {
      enabled: true,
      background_prompts_enabled: true,
    });

    expect(calls).toEqual([
      [
        { user_id: USER },
        {
          $set: { enabled: true, background_prompts_enabled: true },
        },
        { returnDocument: 'after', upsert: true },
      ],
    ]);
  });

  it("replays main's detection create payload as given", async () => {
    const row = {
      user_id: USER,
      detection_method: 'android_package',
      matched: false,
      recommended_action: 'ignore',
    };
    const create = jest.fn().mockResolvedValue(row);
    await new MongoGototrackAdapter(
      {} as never,
      { create } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    ).insertDetectionEvent(row);
    expect(create).toHaveBeenCalledWith(row);
  });
});
