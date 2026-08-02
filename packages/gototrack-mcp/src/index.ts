#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  createGototrackClient,
  resolveGototrackMcpConfig,
} from './client.js';
import { loadPublicConcepts } from './resources.js';
import { createGototrackMcpServer } from './server.js';
import { setupGototrackMcpAnalytics } from './telemetry.js';

const config = resolveGototrackMcpConfig();
const client = createGototrackClient(config);

// OKF resources are OFF unless explicitly enabled. This surface publishes
// curated knowledge to third-party agents, so it opts in rather than out —
// a misconfigured deployment exposes nothing.
const concepts =
  process.env.GOGOCASH_OKF_RESOURCES === '1'
    ? await loadPublicConcepts(process.env.GOGOCASH_OKF_ROOT ?? 'knowledge')
    : [];

const server = createGototrackMcpServer({
  client,
  authToken: config.authToken,
  concepts,
});
const analytics = setupGototrackMcpAnalytics(server);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

let shutdownPromise: Promise<void> | null = null;

function shutdown(): Promise<void> {
  shutdownPromise ??= Promise.allSettled([
    server.close(),
    analytics?.shutdown() ?? Promise.resolve(),
  ]).then((results) => {
    const failures = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    );
    if (failures.length > 0) {
      throw new AggregateError(failures, 'GoGoTrack MCP shutdown failed');
    }
  });
  return shutdownPromise;
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void shutdown().catch((error: unknown) => {
      console.error('GoGoTrack MCP shutdown failed:', error);
      process.exitCode = 1;
    });
  });
}

main().catch((error) => {
  console.error('GoGoTrack MCP server failed:', error);
  process.exitCode = 1;
  void shutdown().catch((shutdownError: unknown) => {
    console.error('GoGoTrack MCP shutdown failed:', shutdownError);
  });
});
