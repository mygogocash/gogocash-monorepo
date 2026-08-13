import {
  instrument,
  type BeforeSendFn,
  type PostHog,
} from '@posthog/mcp';
import { PostHog as PostHogClient } from 'posthog-node';

export type EnvLike = Readonly<Record<string, string | undefined>>;

export type GototrackMcpAnalyticsConfig = {
  projectToken: string;
  host: string;
};

export type GototrackMcpAnalytics = {
  shutdown(): Promise<void>;
};

const DEFAULT_POSTHOG_HOST = 'https://us.i.posthog.com';
const SHUTDOWN_TIMEOUT_MS = 5_000;

// Metadata that is useful for availability/quality decisions without copying
// customer prompts, tool arguments, tool responses, resource names, or error
// messages into PostHog. $mcp_intent is the one deliberate exception: it is
// the agent's own stated goal (via the injected `context` tool parameter),
// not customer prompt content — kept so PostHog intent clustering works.
const SAFE_MCP_PROPERTIES = new Set([
  '$lib',
  '$lib_version',
  '$mcp_client_name',
  '$mcp_client_version',
  '$mcp_duration_ms',
  '$mcp_error_type',
  '$mcp_intent',
  '$mcp_intent_source',
  '$mcp_is_error',
  '$mcp_protocol_version',
  '$mcp_server_name',
  '$mcp_server_version',
  '$mcp_source',
  '$mcp_tool_category',
  '$mcp_tool_name',
  '$session_id',
  // Added by @posthog/mcp for anonymous MCP sessions. Keeping this explicit
  // false prevents metadata-only tool calls from creating person profiles.
  '$process_person_profile',
]);

export function resolveGototrackMcpAnalyticsConfig(
  env: EnvLike,
): GototrackMcpAnalyticsConfig | null {
  if (env.GOGOCASH_MCP_ANALYTICS_ENABLED !== '1') {
    return null;
  }

  const projectToken = env.POSTHOG_PROJECT_TOKEN?.trim();
  if (!projectToken) {
    throw new Error(
      'GOGOCASH_MCP_ANALYTICS_ENABLED=1 requires POSTHOG_PROJECT_TOKEN.',
    );
  }

  // A personal API key is a control-plane credential and must never be
  // accepted by this ingestion-only runtime.
  if (projectToken.startsWith('phx_')) {
    throw new Error(
      'POSTHOG_PROJECT_TOKEN must be a project ingestion token, not a personal API key.',
    );
  }

  const host = (env.POSTHOG_HOST?.trim() || DEFAULT_POSTHOG_HOST).replace(
    /\/$/,
    '',
  );
  let parsedHost: URL;
  try {
    parsedHost = new URL(host);
  } catch {
    throw new Error('POSTHOG_HOST must be a valid HTTPS URL.');
  }
  if (parsedHost.protocol !== 'https:') {
    throw new Error('POSTHOG_HOST must be a valid HTTPS URL.');
  }

  return { projectToken, host };
}

export const keepMetadataOnlyMcpEvent: BeforeSendFn = (event) => {
  const properties = Object.fromEntries(
    Object.entries(event.properties).filter(([key]) =>
      SAFE_MCP_PROPERTIES.has(key),
    ),
  );

  return {
    ...event,
    properties,
  };
};

type AnalyticsDependencies = {
  createPostHog?: (
    projectToken: string,
    options: {
      host: string;
      disableGeoip: boolean;
      flushAt: number;
      flushInterval: number;
    },
  ) => PostHog;
  instrumentServer?: typeof instrument;
};

export function setupGototrackMcpAnalytics(
  server: unknown,
  env: EnvLike = process.env,
  dependencies: AnalyticsDependencies = {},
): GototrackMcpAnalytics | null {
  const config = resolveGototrackMcpAnalyticsConfig(env);
  if (!config) {
    return null;
  }

  const posthog =
    dependencies.createPostHog?.(config.projectToken, {
      host: config.host,
      disableGeoip: true,
      flushAt: 5,
      flushInterval: 10_000,
    }) ??
    new PostHogClient(config.projectToken, {
      host: config.host,
      disableGeoip: true,
      flushAt: 5,
      flushInterval: 10_000,
    });

  const instrumentServer = dependencies.instrumentServer ?? instrument;
  instrumentServer(server, posthog, {
    beforeSend: keepMetadataOnlyMcpEvent,
    // `$mcp_tool_call.$mcp_is_error` remains available. Exception siblings can
    // carry stack frames/messages, so they are not part of this privacy lane.
    enableExceptionAutocapture: false,
    // Context injection adds a `context` parameter to every tool so agents
    // state their goal; it lands as $mcp_intent / $mcp_intent_source and
    // feeds intent clustering. Intent is the agent's stated purpose — tool
    // arguments and responses stay excluded by the allowlist above.
    context: true,
  });

  return {
    async shutdown(): Promise<void> {
      // posthog-node's public declaration is `void`, while current runtimes
      // return the shutdown promise. Promise.resolve handles both contracts.
      await Promise.resolve(posthog.shutdown(SHUTDOWN_TIMEOUT_MS));
    },
  };
}
