import type { ClientOptions } from '@anthropic-ai/sdk';

/**
 * Where the inbox AI's model calls go. Every provider here speaks the
 * Anthropic Messages API, so the engine, its tools and its JSON answer stay
 * the same; only the address and the credential change.
 *
 * `SUPPORT_AI_PROVIDER` picks one (default `anthropic`):
 *  - `anthropic`: Anthropic directly. `ANTHROPIC_API_KEY`.
 *  - `cloudflare`: Cloudflare AI Gateway in front of Anthropic.
 *    `CLOUDFLARE_AI_GATEWAY_URL`
 *    (`https://gateway.ai.cloudflare.com/v1/{account}/{gateway}/anthropic`)
 *    and `CLOUDFLARE_AI_GATEWAY_TOKEN` (sent as `cf-aig-authorization`).
 *    `ANTHROPIC_API_KEY` is optional: without it the gateway's stored key
 *    (BYOK) is used and no provider key leaves the API.
 *  - `opencode`: OpenCode Zen's Anthropic endpoint. `OPENCODE_API_KEY`
 *    (sent as a bearer token); `OPENCODE_BASE_URL` overrides the address.
 *
 * `SUPPORT_AI_MODEL` overrides the model id, for a gateway that names models
 * its own way. Keys live only in the environment's secrets; nothing here
 * logs or returns one.
 */

export type SupportAiProvider = 'anthropic' | 'cloudflare' | 'opencode';

export const SUPPORT_AI_DEFAULT_MODEL = 'claude-sonnet-5-5';
const OPENCODE_DEFAULT_BASE_URL = 'https://opencode.ai/inference/anthropic';
const CLOUDFLARE_GATEWAY =
  /^https:\/\/gateway\.ai\.cloudflare\.com\/v1\/[^/\s]+\/[^/\s]+\/anthropic\/?$/;

export type SupportAiClientConfig = {
  provider: SupportAiProvider;
  model: string;
  /** Passed to `new Anthropic(...)`. Holds the credential: never log it. */
  options: ClientOptions;
};

/**
 * `config` is null when the provider cannot be used; `missing` then names the
 * variables to set, never their values.
 */
export type SupportAiProviderResult = {
  provider: string;
  config: SupportAiClientConfig | null;
  missing: string[];
};

function value(env: NodeJS.Dict<string>, name: string): string | null {
  const v = env[name]?.trim();
  return v ? v : null;
}

export function supportAiClientConfig(
  env: NodeJS.Dict<string> = process.env,
): SupportAiProviderResult {
  const provider = value(env, 'SUPPORT_AI_PROVIDER') ?? 'anthropic';
  const model = value(env, 'SUPPORT_AI_MODEL') ?? SUPPORT_AI_DEFAULT_MODEL;
  const base = { timeout: 60_000, maxRetries: 2 } satisfies ClientOptions;

  switch (provider) {
    case 'anthropic': {
      const apiKey = value(env, 'ANTHROPIC_API_KEY');
      if (!apiKey)
        return { provider, config: null, missing: ['ANTHROPIC_API_KEY'] };
      // An explicit key, so the SDK reads no other credential or base URL.
      return {
        provider,
        missing: [],
        config: {
          provider,
          model,
          options: { ...base, apiKey, baseURL: 'https://api.anthropic.com' },
        },
      };
    }
    case 'cloudflare': {
      const url = value(env, 'CLOUDFLARE_AI_GATEWAY_URL');
      const token = value(env, 'CLOUDFLARE_AI_GATEWAY_TOKEN');
      const missing = [
        ...(url && CLOUDFLARE_GATEWAY.test(url)
          ? []
          : ['CLOUDFLARE_AI_GATEWAY_URL']),
        ...(token ? [] : ['CLOUDFLARE_AI_GATEWAY_TOKEN']),
      ];
      if (missing.length) return { provider, config: null, missing };
      const apiKey = value(env, 'ANTHROPIC_API_KEY');
      return {
        provider,
        missing: [],
        config: {
          provider,
          model,
          options: {
            ...base,
            baseURL: url!.replace(/\/$/, ''),
            // The gateway reads the provider key from x-api-key only; the
            // SDK would send it as a bearer token, so it goes in a header.
            apiKey: null,
            authToken: null,
            defaultHeaders: {
              'cf-aig-authorization': `Bearer ${token}`,
              authorization: null,
              // No key: the gateway's stored key (BYOK) is used.
              'x-api-key': apiKey,
            },
          },
        },
      };
    }
    case 'opencode': {
      const authToken = value(env, 'OPENCODE_API_KEY');
      if (!authToken) {
        return { provider, config: null, missing: ['OPENCODE_API_KEY'] };
      }
      return {
        provider,
        missing: [],
        config: {
          provider,
          model,
          options: {
            ...base,
            baseURL:
              value(env, 'OPENCODE_BASE_URL') ?? OPENCODE_DEFAULT_BASE_URL,
            authToken,
          },
        },
      };
    }
    default:
      return { provider, config: null, missing: ['SUPPORT_AI_PROVIDER'] };
  }
}
