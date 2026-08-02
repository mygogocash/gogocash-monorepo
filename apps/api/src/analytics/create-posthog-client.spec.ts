import { PostHog } from 'posthog-node';
import { createPostHogClient } from './create-posthog-client';

jest.mock('posthog-node', () => ({
  PostHog: jest.fn().mockImplementation(() => ({ on: jest.fn() })),
}));

const PostHogCtor = PostHog as unknown as jest.Mock;

describe('createPostHogClient', () => {
  const ORIGINAL_ENV = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...ORIGINAL_ENV };
    process.env.POSTHOG_KEY = 'test-key';
    delete process.env.POSTHOG_ENABLED;
    delete process.env.POSTHOG_HOST;
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  it('given no overrides > then batches with flushAt=20 and flushInterval=5000ms (PH-1.4)', () => {
    createPostHogClient();

    expect(PostHogCtor).toHaveBeenCalledWith(
      'test-key',
      expect.objectContaining({ flushAt: 20, flushInterval: 5_000 }),
    );
  });

  it('given explicit overrides > then the caller wins over the batched default', () => {
    createPostHogClient({ flushAt: 1, flushInterval: 0 });

    expect(PostHogCtor).toHaveBeenCalledWith(
      'test-key',
      expect.objectContaining({ flushAt: 1, flushInterval: 0 }),
    );
  });

  it('given no POSTHOG_KEY > then returns null without constructing a client', () => {
    delete process.env.POSTHOG_KEY;

    expect(createPostHogClient()).toBeNull();
    expect(PostHogCtor).not.toHaveBeenCalled();
  });

  it('given POSTHOG_ENABLED=false > then returns null even with a key present', () => {
    process.env.POSTHOG_ENABLED = 'false';

    expect(createPostHogClient()).toBeNull();
  });

  it('given a host override > then it is passed through to the SDK', () => {
    createPostHogClient({ host: 'https://eu.i.posthog.com' });

    expect(PostHogCtor).toHaveBeenCalledWith(
      'test-key',
      expect.objectContaining({ host: 'https://eu.i.posthog.com' }),
    );
  });
});
