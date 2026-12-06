import {
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { timingSafeEqual } from 'crypto';
import { MongoSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.mongo.adapter';
import { SupportInboxService } from './support-inbox.service';
import { MongoSupportInboxStoreAdapter } from './support-inbox-store.mongo.adapter';

// `sharedSecretMatches` (common/shared-secret-token.ts) imports `crypto`.
jest.mock('crypto', () => {
  const actual = jest.requireActual<typeof import('crypto')>('crypto');
  return { ...actual, timingSafeEqual: jest.fn(actual.timingSafeEqual) };
});

/**
 * #5862 (#5899 review I2): the Facebook Messenger webhook verify token is
 * compared in constant time. Both sides are hashed to SHA-256 digests and the
 * digests go through `timingSafeEqual`, so neither the time taken nor a length
 * check says anything about the configured token. The answers are unchanged:
 * the challenge for the right token, 403 for any other, 503 while unset.
 */
describe('SupportInboxService.facebookVerifyChallenge (#5899 review I2)', () => {
  const previous = process.env.FACEBOOK_MESSENGER_VERIFY_TOKEN;

  function service(): SupportInboxService {
    return new SupportInboxService(
      {} as never,
      new MongoSupportInboxMemberRecordsAdapter(
        {} as never,
        undefined as never,
        {} as never,
      ),
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      new MongoSupportInboxStoreAdapter({} as never, {} as never),
    );
  }

  function verify(token: unknown, mode: string = 'subscribe') {
    return service().facebookVerifyChallenge({
      mode,
      token: token as string | undefined,
      challenge: '12345',
    });
  }

  function refusal(call: () => unknown): unknown {
    try {
      call();
    } catch (error) {
      return error;
    }
    throw new Error('expected a refusal');
  }

  const expectOneComparisonOfTwoDigests = (): void => {
    const calls = jest.mocked(timingSafeEqual).mock.calls;
    expect(calls).toHaveLength(1);
    const [left, right] = calls[0];
    expect(Buffer.isBuffer(left)).toBe(true);
    expect(Buffer.isBuffer(right)).toBe(true);
    expect(left).toHaveLength(32);
    expect(right).toHaveLength(32);
  };

  beforeEach(() => {
    process.env.FACEBOOK_MESSENGER_VERIFY_TOKEN = 'verify-me';
    jest.mocked(timingSafeEqual).mockClear();
  });

  afterEach(() => {
    if (previous === undefined) {
      delete process.env.FACEBOOK_MESSENGER_VERIFY_TOKEN;
    } else {
      process.env.FACEBOOK_MESSENGER_VERIFY_TOKEN = previous;
    }
  });

  it('given the right token > then the challenge, after one comparison of two 32-byte digests', () => {
    expect(verify('verify-me')).toBe('12345');
    expectOneComparisonOfTwoDigests();
  });

  it.each([
    ['a wrong token of the same length', 'verify-mf'],
    ['a shorter token', 'verify'],
    ['a longer token', 'verify-me-please'],
    ['the token with a space added', 'verify-me '],
  ])(
    'given %s > then 403 with the same message, after one comparison of two 32-byte digests',
    (_label, token) => {
      const error = refusal(() => verify(token));

      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as ForbiddenException).message).toBe(
        'Facebook Messenger verify failed.',
      );
      expectOneComparisonOfTwoDigests();
    },
  );

  it.each([
    ['no token', undefined],
    ['an empty token', ''],
    ['a repeated parameter', ['verify-me', 'verify-me']],
  ])(
    'given %s > then 403 with the same message, never a 500, and nothing is compared',
    (_label, token) => {
      const error = refusal(() => verify(token));

      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as ForbiddenException).message).toBe(
        'Facebook Messenger verify failed.',
      );
      expect(timingSafeEqual).not.toHaveBeenCalled();
    },
  );

  it('given a mode other than subscribe > then 403, even with the right token', () => {
    expect(refusal(() => verify('verify-me', 'unsubscribe'))).toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('given a configured token with spaces around it > then the trimmed token matches', () => {
    process.env.FACEBOOK_MESSENGER_VERIFY_TOKEN = '  verify-me\n';

    expect(verify('verify-me')).toBe('12345');
  });

  it.each([
    ['unset', undefined],
    ['only spaces', '   '],
  ])(
    'given the configured token is %s > then 503, and an empty token never matches it',
    (_label, value) => {
      if (value === undefined)
        delete process.env.FACEBOOK_MESSENGER_VERIFY_TOKEN;
      else process.env.FACEBOOK_MESSENGER_VERIFY_TOKEN = value;

      expect(refusal(() => verify(''))).toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(timingSafeEqual).not.toHaveBeenCalled();
    },
  );

  it('given the right token and no challenge > then 400, as before', () => {
    expect(
      refusal(() =>
        service().facebookVerifyChallenge({
          mode: 'subscribe',
          token: 'verify-me',
        }),
      ),
    ).toBeInstanceOf(BadRequestException);
  });
});
