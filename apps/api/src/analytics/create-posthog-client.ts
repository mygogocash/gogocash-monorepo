import { PostHog, type PostHogOptions } from 'posthog-node';

export type CreatePostHogClientOptions = Partial<PostHogOptions> & {
  /** Invoked for SDK delivery / poller failures (the only place they surface). */
  onError?: (error: unknown) => void;
  apiKey?: string;
  host?: string;
};

/**
 * Build a posthog-node client for the Nest API.
 *
 * Extracted so the request-path service and future batch jobs can pass
 * different flush / timeout overrides without forking construction.
 * Returns null when capture is disabled or the project key is absent.
 */
export function createPostHogClient(
  overrides: CreatePostHogClientOptions = {},
): PostHog | null {
  const { onError, apiKey, host, ...sdkOptions } = overrides;
  const key = apiKey ?? process.env.POSTHOG_KEY;
  if (!key || process.env.POSTHOG_ENABLED === 'false') {
    return null;
  }

  const client = new PostHog(key, {
    host: host ?? (process.env.POSTHOG_HOST || 'https://us.i.posthog.com'),
    flushAt: 1,
    flushInterval: 0,
    ...sdkOptions,
  });

  if (onError) {
    client.on('error', onError);
  }

  return client;
}
