import Anthropic from '@anthropic-ai/sdk';

import { supportAiClientConfig } from './support-ai-provider';

const GATEWAY = 'https://gateway.ai.cloudflare.com/v1/acct123/ggc/anthropic';

/** Builds the real SDK client with a fake fetch and returns what it sent. */
async function sent(env: NodeJS.Dict<string>) {
  const result = supportAiClientConfig(env);
  if (!result.config) {
    throw new Error(`not configured: ${result.missing.join(', ')}`);
  }
  const calls: Array<{ url: string; headers: Headers }> = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), headers: new Headers(init.headers) });
    return new Response(
      JSON.stringify({
        id: 'msg',
        type: 'message',
        role: 'assistant',
        model: 'm',
        content: [{ type: 'text', text: '{}' }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as unknown as typeof globalThis.fetch;
  const client = new Anthropic({
    ...result.config.options,
    fetch,
    maxRetries: 0,
  });
  await client.messages.create({
    model: result.config.model,
    max_tokens: 10,
    messages: [{ role: 'user', content: 'hi' }],
  });
  return { config: result.config, call: calls[0] };
}

describe('support AI provider', () => {
  it('defaults to Anthropic with the API key', async () => {
    const { config, call } = await sent({ ANTHROPIC_API_KEY: 'sk-test' });
    expect(config.provider).toBe('anthropic');
    expect(config.model).toBe('claude-sonnet-5-5');
    expect(call.url).toBe('https://api.anthropic.com/v1/messages');
    // SDK 1.x sends the API key as a bearer token.
    expect(call.headers.get('authorization')).toBe('Bearer sk-test');
  });

  it('goes through the Cloudflare gateway with its token and the provider key', async () => {
    const { call } = await sent({
      SUPPORT_AI_PROVIDER: 'cloudflare',
      CLOUDFLARE_AI_GATEWAY_URL: `${GATEWAY}/`,
      CLOUDFLARE_AI_GATEWAY_TOKEN: 'cf-test',
      ANTHROPIC_API_KEY: 'sk-test',
    });
    expect(call.url).toBe(`${GATEWAY}/v1/messages`);
    expect(call.headers.get('cf-aig-authorization')).toBe('Bearer cf-test');
    expect(call.headers.get('x-api-key')).toBe('sk-test');
    expect(call.headers.get('authorization')).toBeNull();
  });

  it('sends no provider key to the gateway when it holds the key (BYOK)', async () => {
    const { call } = await sent({
      SUPPORT_AI_PROVIDER: 'cloudflare',
      CLOUDFLARE_AI_GATEWAY_URL: GATEWAY,
      CLOUDFLARE_AI_GATEWAY_TOKEN: 'cf-test',
    });
    expect(call.headers.get('cf-aig-authorization')).toBe('Bearer cf-test');
    expect(call.headers.get('x-api-key')).toBeNull();
    expect(call.headers.get('authorization')).toBeNull();
  });

  it('goes to OpenCode Zen with a bearer token and a chosen model', async () => {
    const { config, call } = await sent({
      SUPPORT_AI_PROVIDER: 'opencode',
      OPENCODE_API_KEY: 'oc-test',
      SUPPORT_AI_MODEL: 'claude-haiku-5-5',
    });
    expect(config.model).toBe('claude-haiku-5-5');
    expect(call.url).toBe(
      'https://opencode.ai/inference/anthropic/v1/messages',
    );
    expect(call.headers.get('authorization')).toBe('Bearer oc-test');
    expect(call.headers.get('x-api-key')).toBeNull();
  });

  it('names the missing variables, never a value', () => {
    expect(supportAiClientConfig({})).toEqual({
      provider: 'anthropic',
      config: null,
      missing: ['ANTHROPIC_API_KEY'],
    });
    expect(
      supportAiClientConfig({
        SUPPORT_AI_PROVIDER: 'cloudflare',
        CLOUDFLARE_AI_GATEWAY_URL: 'https://evil.example.com/anthropic',
      }),
    ).toEqual({
      provider: 'cloudflare',
      config: null,
      missing: ['CLOUDFLARE_AI_GATEWAY_URL', 'CLOUDFLARE_AI_GATEWAY_TOKEN'],
    });
    expect(supportAiClientConfig({ SUPPORT_AI_PROVIDER: 'gpt' })).toEqual(
      expect.objectContaining({
        config: null,
        missing: ['SUPPORT_AI_PROVIDER'],
      }),
    );
  });
});
