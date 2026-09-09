#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createAdminMcpClient } from "./client.js";
import { resolveAdminMcpConfig } from "./config.js";
import { createAdminMcpServer } from "./server.js";
import { resolveStdioAdminToken } from "./stdio-auth.js";

async function main() {
  const config = resolveAdminMcpConfig();
  const accessToken = await resolveStdioAdminToken(config);
  const client = createAdminMcpClient({
    apiUrl: config.apiUrl,
    accessToken,
  });
  const server = createAdminMcpServer({
    client,
    writesEnabled: config.writesEnabled,
  });
  await server.connect(new StdioServerTransport());
}

main().catch((error: unknown) => {
  const name = error instanceof Error ? error.name : "unknown";
  console.error(`Admin MCP server failed (${name}).`);
  process.exitCode = 1;
});
