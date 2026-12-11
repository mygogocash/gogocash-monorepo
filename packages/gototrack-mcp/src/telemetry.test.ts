import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import type {
  BeforeSendFn,
  MCPAnalyticsOptions,
  PostHog,
} from '@posthog/mcp';
import {
  keepMetadataOnlyMcpEvent,
  resolveGototrackMcpAnalyticsConfig,
  setupGototrackMcpAnalytics,
} from './telemetry.js';

describe('resolveGototrackMcpAnalyticsConfig', () => {
  it('stays disabled unless the explicit enable flag is the literal 1', () => {
    assert.equal(resolveGototrackMcpAnalyticsConfig({}), null);
    assert.equal(
      resolveGototrackMcpAnalyticsConfig({
        GOGOCASH_MCP_ANALYTICS_ENABLED: 'true',
        POSTHOG_PROJECT_TOKEN: 'phc_project',
      }),
      null,
    );
  });

  it('refuses enabled analytics without a non-empty project token', () => {
    assert.throws(
      () =>
        resolveGototrackMcpAnalyticsConfig({
          GOGOCASH_MCP_ANALYTICS_ENABLED: '1',
          POSTHOG_PROJECT_TOKEN: '   ',
        }),
      /POSTHOG_PROJECT_TOKEN/,
    );
  });

  it('never accepts a personal API key as the runtime project token', () => {
    assert.throws(
      () =>
        resolveGototrackMcpAnalyticsConfig({
          GOGOCASH_MCP_ANALYTICS_ENABLED: '1',
          POSTHOG_PROJECT_TOKEN: 'phx_personal',
        }),
      /personal API key/,
    );
  });

  it('requires HTTPS and trims the configured values', () => {
    assert.throws(
      () =>
        resolveGototrackMcpAnalyticsConfig({
          GOGOCASH_MCP_ANALYTICS_ENABLED: '1',
          POSTHOG_PROJECT_TOKEN: 'phc_project',
          POSTHOG_HOST: 'http://posthog.example',
        }),
      /HTTPS/,
    );

    assert.deepEqual(
      resolveGototrackMcpAnalyticsConfig({
        GOGOCASH_MCP_ANALYTICS_ENABLED: '1',
        POSTHOG_PROJECT_TOKEN: ' phc_project ',
        POSTHOG_HOST: 'https://eu.i.posthog.com/',
      }),
      {
        projectToken: 'phc_project',
        host: 'https://eu.i.posthog.com',
      },
    );
  });
});

describe('keepMetadataOnlyMcpEvent', () => {
  it('removes parameters, responses, resource names, and error messages but keeps intent', async () => {
    const sanitized = await keepMetadataOnlyMcpEvent({
      distinct_id: 'session-anonymous-id',
      event: '$mcp_tool_call',
      properties: {
        $lib: 'posthog-node-mcp',
        $mcp_tool_name: 'activate_cashback',
        $mcp_duration_ms: 42,
        $mcp_is_error: false,
        $session_id: 'session-1',
        $process_person_profile: false,
        $mcp_parameters: '{"authToken":"secret","merchant":"hidden"}',
        $mcp_response: '{"deeplink":"hidden"}',
        $mcp_intent: 'activate cashback for a merchant',
        $mcp_intent_source: 'context_parameter',
        $mcp_resource_name: '/internal/path',
        $mcp_error_message: 'private upstream body',
        $set: { email: 'private@example.com' },
      },
      timestamp: new Date().toISOString(),
      type: 'capture',
    });

    assert.ok(sanitized);
    assert.deepEqual(sanitized.properties, {
      $lib: 'posthog-node-mcp',
      $mcp_tool_name: 'activate_cashback',
      $mcp_duration_ms: 42,
      $mcp_is_error: false,
      $mcp_intent: 'activate cashback for a merchant',
      $mcp_intent_source: 'context_parameter',
      $session_id: 'session-1',
      $process_person_profile: false,
    });
    assert.doesNotMatch(JSON.stringify(sanitized), /secret|hidden|private@example/);
  });
});

describe('setupGototrackMcpAnalytics', () => {
  it('does not construct a PostHog client while disabled', () => {
    const createPostHog = mock.fn(
      (_projectToken: string, _options: unknown): PostHog => {
        throw new Error('must not construct');
      },
    );
    const instrumentServer = mock.fn(
      (
        _server: unknown,
        _posthog: PostHog,
        _options?: MCPAnalyticsOptions,
      ) => ({
        capture: async () => undefined,
        flush: async () => undefined,
      }),
    );

    const analytics = setupGototrackMcpAnalytics(
      {},
      { POSTHOG_PROJECT_TOKEN: 'phc_project' },
      { createPostHog, instrumentServer },
    );

    assert.equal(analytics, null);
    assert.equal(createPostHog.mock.calls.length, 0);
    assert.equal(instrumentServer.mock.calls.length, 0);
  });

  it('instruments with metadata-only privacy options and shuts down once asked', async () => {
    const shutdown = mock.fn(() => Promise.resolve());
    const posthog = { shutdown } as unknown as PostHog;
    const createPostHog = mock.fn(() => posthog);
    const instrumentServer = mock.fn(
      (
        _server: unknown,
        _posthog: PostHog,
        _options?: MCPAnalyticsOptions,
      ) => ({
        capture: async () => undefined,
        flush: async () => undefined,
      }),
    );
    const server = {};

    const analytics = setupGototrackMcpAnalytics(
      server,
      {
        GOGOCASH_MCP_ANALYTICS_ENABLED: '1',
        POSTHOG_PROJECT_TOKEN: 'phc_project',
      },
      { createPostHog, instrumentServer },
    );

    assert.ok(analytics);
    assert.equal(createPostHog.mock.calls.length, 1);
    assert.deepEqual(createPostHog.mock.calls[0]?.arguments, [
      'phc_project',
      {
        host: 'https://us.i.posthog.com',
        disableGeoip: true,
        flushAt: 5,
        flushInterval: 10_000,
      },
    ]);
    assert.equal(instrumentServer.mock.calls[0]?.arguments[0], server);
    assert.equal(instrumentServer.mock.calls[0]?.arguments[1], posthog);

    const options = instrumentServer.mock.calls[0]?.arguments[2] as {
      beforeSend: BeforeSendFn;
      context: boolean;
      enableExceptionAutocapture: boolean;
    };
    assert.equal(options.beforeSend, keepMetadataOnlyMcpEvent);
    assert.equal(options.context, true);
    assert.equal(options.enableExceptionAutocapture, false);

    await analytics.shutdown();
    assert.deepEqual(shutdown.mock.calls[0]?.arguments, [5_000]);
  });
});
