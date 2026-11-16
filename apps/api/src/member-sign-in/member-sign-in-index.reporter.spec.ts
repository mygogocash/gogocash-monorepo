// The reporter first: before it exists, the suite stops here.
import { Logger } from '@nestjs/common';

import { MemberSignInIndexReporter } from './member-sign-in-index.reporter';
import { MongoMemberSignInAdapter } from './member-sign-in.mongo.adapter';

type FakeModel = { init: jest.Mock; listIndexes: jest.Mock };

const reporterWith = (model: FakeModel) =>
  new MemberSignInIndexReporter(new MongoMemberSignInAdapter(model as never));

/**
 * #3478 review L2: Mongoose swallows a failed index build, so without this
 * check a missing TTL index would leave sign-in rows forever and nobody would
 * know. The runbook still asks for a read-only getIndexes() before the switch
 * goes on.
 */
describe('MemberSignInIndexReporter (#3478 review L2)', () => {
  let error: jest.SpyInstance;

  beforeEach(() => {
    error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('given the TTL index exists > then the check passes and logs nothing', async () => {
    const reporter = reporterWith({
      init: jest.fn().mockResolvedValue(undefined),
      listIndexes: jest
        .fn()
        .mockResolvedValue([
          { name: '_id_' },
          { name: 'member_sign_in_user_at' },
          { name: 'ttl_member_sign_in_event' },
        ]),
    });

    await expect(reporter.checkTtlIndex()).resolves.toBe(true);
    expect(error).not.toHaveBeenCalled();
  });

  it('given the TTL index is missing > then it logs an error that says to keep the switch off', async () => {
    const reporter = reporterWith({
      init: jest.fn().mockResolvedValue(undefined),
      listIndexes: jest
        .fn()
        .mockResolvedValue([
          { name: '_id_' },
          { name: 'member_sign_in_user_at' },
        ]),
    });

    await expect(reporter.checkTtlIndex()).resolves.toBe(false);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(
      'member_sign_in_events has no ttl_member_sign_in_event index, so sign-in rows would never expire. Keep MEMBER_SIGN_IN_LOG_ENABLED off until getIndexes() shows it.',
    );
  });

  it('given the index build failed > then it logs the error name, reads nothing more and never throws', async () => {
    const failure = Object.assign(new Error('Index build failed'), {
      name: 'MongoServerError',
    });
    const listIndexes = jest.fn();
    const reporter = reporterWith({
      init: jest.fn().mockRejectedValue(failure),
      listIndexes,
    });

    await expect(reporter.checkTtlIndex()).resolves.toBe(false);
    expect(listIndexes).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(
      'member_sign_in_events index check failed (MongoServerError). Keep MEMBER_SIGN_IN_LOG_ENABLED off until getIndexes() shows ttl_member_sign_in_event.',
    );
  });

  it('given the app boots > then the check starts without holding up the boot', () => {
    // A connection that never answers: the boot must not wait on it.
    const init = jest.fn(() => new Promise<void>(() => undefined));
    const reporter = reporterWith({ init, listIndexes: jest.fn() });

    expect(reporter.onApplicationBootstrap()).toBeUndefined();
    expect(init).toHaveBeenCalledTimes(1);
  });
});
