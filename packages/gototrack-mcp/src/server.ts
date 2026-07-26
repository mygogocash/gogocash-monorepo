import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AnySchema } from '@modelcontextprotocol/sdk/server/zod-compat.js';
import type {
  ActivateCashbackInput,
  MatchMerchantInput,
} from './client.js';
import {
  advertisedActivateCashbackSchema,
  advertisedEmptyInputSchema,
  advertisedMatchMerchantSchema,
  advertisedSearchMerchantsSchema,
} from './advertisedToolSchemas.js';
import type { PublicConcept } from './resources.js';
import {
  activateCashbackSchema,
  emptyInputSchema,
  matchMerchantSchema,
  searchMerchantsSchema,
} from './toolSchemas.js';

export type GototrackToolClient = {
  searchMerchants(query?: string): Promise<unknown>;
  matchMerchant(input: MatchMerchantInput): Promise<unknown>;
  activateCashback(input: ActivateCashbackInput): Promise<unknown>;
  getTimeline(): Promise<unknown>;
};

type CreateGototrackMcpServerOptions = {
  client: GototrackToolClient;
  authToken?: string;
  concepts?: PublicConcept[];
};

function asMcpSchema(schema: unknown): AnySchema {
  // npm hoists the SDK beside a different Zod package instance. The SDK
  // supports this compatibility schema at runtime, but the copies' private
  // types are nominally incompatible. Keep the cast at this one boundary and
  // parse again with the workspace's Zod 4 schema in every typed handler.
  return schema as AnySchema;
}

function authRequiredResponse(toolName: string) {
  return {
    content: [
      {
        type: 'text' as const,
        text: `GOGOTRACK_AUTH_TOKEN is required for ${toolName}.`,
      },
    ],
    isError: true as const,
  };
}

function jsonToolResponse(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
  };
}

export function createGototrackMcpServer({
  client,
  authToken,
  concepts,
}: CreateGototrackMcpServerOptions) {
  async function withAuthTool<T>(toolName: string, run: () => Promise<T>) {
    if (!authToken) {
      return authRequiredResponse(toolName);
    }
    return jsonToolResponse(await run());
  }

  const server = new McpServer(
    {
      name: 'gogocash-gototrack',
      version: '0.1.0',
    },
    {
      instructions:
        'GoGoTrack agent tools for GoGoCash cashback activation. Use search_merchants to browse brands, match_merchant before activate_cashback, then share the tracked deeplink with the user before checkout.',
    },
  );

  server.registerTool(
    'search_merchants',
    {
      description:
        'Search enabled GoGoTrack merchants and return structured cashback option cards.',
      inputSchema: asMcpSchema(advertisedSearchMerchantsSchema),
    },
    async (input: unknown) => {
      const { query } = searchMerchantsSchema.parse(input);
      return jsonToolResponse(await client.searchMerchants(query));
    },
  );

  server.registerTool(
    'match_merchant',
    {
      description:
        'Match a merchant from chat context and record a GoGoTrack detection event.',
      inputSchema: asMcpSchema(advertisedMatchMerchantSchema),
    },
    async (input: unknown) => {
      const parsedInput = matchMerchantSchema.parse(input);
      return withAuthTool('match_merchant', () =>
        client.matchMerchant(parsedInput),
      );
    },
  );

  server.registerTool(
    'activate_cashback',
    {
      description:
        'Activate GoGoTrack cashback tracking and return affiliate + app deeplinks.',
      inputSchema: asMcpSchema(advertisedActivateCashbackSchema),
    },
    async (input: unknown) => {
      const parsedInput = activateCashbackSchema.parse(input);
      return withAuthTool('activate_cashback', () =>
        client.activateCashback(parsedInput),
      );
    },
  );

  server.registerTool(
    'get_timeline',
    {
      description:
        'Fetch the authenticated user GoGoTrack detection and activation history.',
      inputSchema: asMcpSchema(advertisedEmptyInputSchema),
    },
    async (input: unknown) => {
      emptyInputSchema.parse(input);
      return withAuthTool('get_timeline', () => client.getTimeline());
    },
  );

  // Callers pass concepts that already cleared the audience gate in
  // resources.ts. An empty list registers nothing, so the server never even
  // advertises a resources capability.
  for (const concept of concepts ?? []) {
    server.registerResource(
      // Name comes from the root-relative URI, never `concept.file`. With an
      // absolute GOGOCASH_OKF_ROOT, `file` escapes to `../../Users/...` and
      // would publish host filesystem layout to third-party agents.
      concept.uri.replace(/^okf:\/\/\//, ''),
      concept.uri,
      {
        title: concept.title,
        description: concept.description,
        mimeType: 'text/markdown',
      },
      async (uri) => ({
        contents: [
          {
            uri: uri.href,
            mimeType: 'text/markdown',
            text: concept.source,
          },
        ],
      }),
    );
  }

  return server;
}
