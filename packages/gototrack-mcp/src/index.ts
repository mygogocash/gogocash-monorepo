#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  createGototrackClient,
  resolveGototrackMcpConfig,
} from './client.js';
import { loadPublicConcepts } from './resources.js';
import { createGototrackMcpServer } from './server.js';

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

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error) => {
  console.error('GoGoTrack MCP server failed:', error);
  process.exit(1);
});
