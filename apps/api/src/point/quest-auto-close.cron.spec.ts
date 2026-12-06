import { QuestAutoCloseCron } from './quest-auto-close.cron';
import { MongoQuestAutoCloseAdapter } from './quest-auto-close.mongo.adapter';

/**
 * The sweep that would have closed July 2026. Behaviour is asserted through
 * `closeQuest` — the existing guarded write — rather than a second update path,
 * so the campaign_revision fence that keeps the two Railway stacks from both
 * writing still applies to automated closes.
 */
describe('QuestAutoCloseCron', () => {
  const JULY_END = new Date('2026-07-31T16:59:00.000Z'); // 23:59 Bangkok
  const AUG_END = new Date('2026-08-31T16:59:00.000Z');
  const NOW = new Date('2026-08-07T03:00:00.000Z');

  const july = {
    _id: 'july-id',
    status: 'open',
    start_date: new Date('2026-06-30T17:01:00.000Z'),
    end_date: JULY_END,
  };
  const august = {
    _id: 'aug-id',
    status: 'open',
    start_date: new Date('2026-07-31T17:01:00.000Z'),
    end_date: AUG_END,
    campaign_revision: 5,
  };

  const build = (quests: unknown[], closeQuest: jest.Mock) =>
    new QuestAutoCloseCron(
      new MongoQuestAutoCloseAdapter({
        find: () => ({ lean: () => Promise.resolve(quests) }),
      } as never),
      { closeQuest } as never,
    );

  afterEach(() => {
    delete process.env.CRON_ENABLED;
    delete process.env.QUEST_AUTO_CLOSE_ENABLED;
  });

  it('given a quest past its end date > closes it', async () => {
    const closeQuest = jest.fn().mockResolvedValue({});

    const result = await build([july], closeQuest).sweep(NOW);

    expect(closeQuest).toHaveBeenCalledWith({
      quest_id: 'july-id',
      expected_campaign_revision: 0,
      status: 'close',
    });
    expect(result.closed).toBe(1);
  });

  /**
   * Legacy rows predate campaign_revision; a row carrying one must be fenced on
   * its own value or the guarded update matches nothing and the quest stays
   * stuck — silently, which is the whole failure mode being fixed.
   */
  it('given a quest carrying a revision > fences on that revision', async () => {
    const closeQuest = jest.fn().mockResolvedValue({});
    const ended = { ...august, end_date: JULY_END };

    await build([ended], closeQuest).sweep(NOW);

    expect(closeQuest).toHaveBeenCalledWith(
      expect.objectContaining({ expected_campaign_revision: 5 }),
    );
  });

  it('given a quest still inside its window > leaves it alone', async () => {
    const closeQuest = jest.fn().mockResolvedValue({});

    const result = await build([august], closeQuest).sweep(NOW);

    expect(closeQuest).not.toHaveBeenCalled();
    expect(result.closed).toBe(0);
  });

  /**
   * The other stack winning the race is the fence working, not an incident. One
   * loser must not abort the sweep and strand every quest behind it.
   */
  it('given one close losing the race > still closes the rest', async () => {
    const closeQuest = jest
      .fn()
      .mockRejectedValueOnce(new Error('Quest status changed'))
      .mockResolvedValueOnce({});
    const second = { ...july, _id: 'june-id' };

    const result = await build([july, second], closeQuest).sweep(NOW);

    expect(closeQuest).toHaveBeenCalledTimes(2);
    expect(result.closed).toBe(1);
    expect(result.refused).toBe(1);
  });

  /**
   * The end-to-end tick, not just the sweep it delegates to. This is what
   * actually fires in production every minute; the gates and the close have to
   * line up on a real tick or the month-end goes unclosed exactly as it did.
   */
  it('given both gates open and a past-due quest > closes it on a tick', async () => {
    const closeQuest = jest.fn().mockResolvedValue({});

    await build([july], closeQuest).run();

    expect(closeQuest).toHaveBeenCalledWith({
      quest_id: 'july-id',
      expected_campaign_revision: 0,
      status: 'close',
    });
  });

  /**
   * Mongoose and the validation layer do not only throw Error instances. A
   * rejection that cannot be `.message`'d must still be counted and logged
   * rather than crashing the tick and stranding the remaining quests.
   */
  it('given a close rejecting with a non-Error > counts it and carries on', async () => {
    const closeQuest = jest
      .fn()
      .mockRejectedValueOnce('revision conflict')
      .mockResolvedValueOnce({});
    const second = { ...july, _id: 'june-id' };

    const result = await build([july, second], closeQuest).sweep(NOW);

    expect(result).toEqual({ closed: 1, refused: 1 });
  });

  it('given this stack does not own scheduled work > does nothing', async () => {
    process.env.CRON_ENABLED = 'false';
    const closeQuest = jest.fn();

    await build([july], closeQuest).run();

    expect(closeQuest).not.toHaveBeenCalled();
  });

  it('given the kill switch is off > does nothing even with cron on', async () => {
    process.env.QUEST_AUTO_CLOSE_ENABLED = 'false';
    const closeQuest = jest.fn();

    await build([july], closeQuest).run();

    expect(closeQuest).not.toHaveBeenCalled();
  });

  /** A failed tick must never take the API process down with it. */
  it('given the query throws > does not rethrow', async () => {
    const cron = new QuestAutoCloseCron(
      new MongoQuestAutoCloseAdapter({
        find: () => ({
          lean: () => Promise.reject(new Error('mongo down')),
        }),
      } as never),
      { closeQuest: jest.fn() } as never,
    );

    await expect(cron.run()).resolves.toBeUndefined();
  });
});
