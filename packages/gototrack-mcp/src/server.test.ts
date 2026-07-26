import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it, mock } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { PublicConcept } from './resources.js';
import { loadPublicConcepts } from './resources.js';
import { createGototrackMcpServer } from './server.js';

// A knowledge tree holding a public, an explicitly internal, and an untagged
// concept. The leak test runs the real loader over it, so both a broken
// allowlist and a filter downgraded to a denylist fail here.
async function writeMixedKnowledgeTree() {
  const root = await mkdtemp(path.join(tmpdir(), 'okf-server-'));
  await mkdir(path.join(root, 'cashback'), { recursive: true });
  await mkdir(path.join(root, 'delivery'), { recursive: true });
  await mkdir(path.join(root, 'surfaces'), { recursive: true });
  await writeFile(
    path.join(root, 'cashback', 'offer.md'),
    '---\ntype: Policy\ntitle: Offer\ndescription: Cashback offer shape.\ntags: [audience:public]\n---\n# Offer\n\npublic body\n',
    'utf8',
  );
  await writeFile(
    path.join(root, 'delivery', 'legacy-gcp.md'),
    '---\ntype: Environment\ntitle: Legacy GCP\ndescription: Internal only.\ntags: [audience:internal]\n---\n# Legacy\n\nsecret body\n',
    'utf8',
  );
  await writeFile(
    path.join(root, 'surfaces', 'theme-scope.md'),
    '---\ntype: Surface\ntitle: Theme scope\ndescription: No audience tag.\n---\n# Theme\n\nuntagged body\n',
    'utf8',
  );
  return root;
}

function createClientStub() {
  return {
    searchMerchants: mock.fn(async (query?: string) => ({ query })),
    matchMerchant: mock.fn(async (input: unknown) => input),
    activateCashback: mock.fn(async (input: unknown) => input),
    getTimeline: mock.fn(async () => ({ events: [] })),
  };
}

async function createTestPair(
  authToken = 'customer-jwt',
  concepts?: PublicConcept[],
) {
  const gototrackClient = createClientStub();
  const server = createGototrackMcpServer({
    client: gototrackClient,
    authToken,
    concepts,
  });
  const client = new Client({ name: 'gototrack-test-client', version: '1.0.0' });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();

  await server.connect(serverTransport);
  await client.connect(clientTransport);

  return {
    client,
    gototrackClient,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

describe('createGototrackMcpServer', () => {
  it('lists the four GoGoTrack tools with input schemas', async () => {
    const pair = await createTestPair();
    try {
      const result = await pair.client.listTools();
      assert.deepEqual(
        result.tools.map((tool) => tool.name),
        [
          'search_merchants',
          'match_merchant',
          'activate_cashback',
          'get_timeline',
        ],
      );
      const schemas = Object.fromEntries(
        result.tools.map((tool) => [tool.name, tool.inputSchema]),
      );
      assert.deepEqual(schemas.search_merchants, {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Merchant name filter, e.g. "Shopee"',
          },
        },
        additionalProperties: false,
        $schema: 'http://json-schema.org/draft-07/schema#',
      });
      assert.deepEqual(schemas.match_merchant, {
        type: 'object',
        properties: {
          merchantHint: {
            type: 'string',
            description: 'Natural-language merchant name',
          },
          url: { type: 'string', description: 'Merchant URL if known' },
          packageName: {
            type: 'string',
            description: 'Android package name if known',
          },
          platform: {
            type: 'string',
            enum: ['android', 'ios', 'web', 'line'],
            description: 'Customer platform (default web)',
          },
          conversationId: {
            type: 'string',
            description: 'Optional agent conversation id for analytics',
          },
        },
        additionalProperties: false,
        $schema: 'http://json-schema.org/draft-07/schema#',
      });
      assert.deepEqual(schemas.activate_cashback, {
        type: 'object',
        properties: {
          detectionEventId: {
            type: 'string',
            description: 'Detection event id from match_merchant',
          },
          merchantId: { type: 'string' },
          offerId: { type: 'number' },
          networkMerchantId: { type: 'number' },
          merchantName: { type: 'string' },
          packageName: { type: 'string' },
          conversationId: { type: 'string' },
        },
        required: [
          'detectionEventId',
          'merchantId',
          'offerId',
          'networkMerchantId',
        ],
        additionalProperties: false,
        $schema: 'http://json-schema.org/draft-07/schema#',
      });
      assert.deepEqual(schemas.get_timeline, {
        type: 'object',
        properties: {},
        additionalProperties: false,
        $schema: 'http://json-schema.org/draft-07/schema#',
      });
    } finally {
      await pair.close();
    }
  });

  it('calls a valid tool input through the MCP transport', async () => {
    const pair = await createTestPair();
    try {
      const result = await pair.client.callTool({
        name: 'search_merchants',
        arguments: { query: 'Shopee' },
      });

      assert.equal(pair.gototrackClient.searchMerchants.mock.calls.length, 1);
      assert.equal(
        pair.gototrackClient.searchMerchants.mock.calls[0]?.arguments[0],
        'Shopee',
      );
      assert.deepEqual(result.content, [
        {
          type: 'text',
          text: JSON.stringify({ query: 'Shopee' }, null, 2),
        },
      ]);
    } finally {
      await pair.close();
    }
  });

  it('calls the zero-argument timeline tool through the MCP transport', async () => {
    const pair = await createTestPair();
    try {
      const result = await pair.client.callTool({
        name: 'get_timeline',
        arguments: {},
      });

      assert.equal(pair.gototrackClient.getTimeline.mock.calls.length, 1);
      assert.deepEqual(result.content, [
        {
          type: 'text',
          text: JSON.stringify({ events: [] }, null, 2),
        },
      ]);
    } finally {
      await pair.close();
    }
  });

  it('rejects invalid tool input before calling the API client', async () => {
    const pair = await createTestPair();
    try {
      const result = await pair.client.callTool({
        name: 'activate_cashback',
        arguments: {
          detectionEventId: 'detection-1',
          merchantId: 'merchant-1',
          offerId: '101',
          networkMerchantId: 202,
        },
      });

      assert.equal(result.isError, true);
      assert.equal(
        pair.gototrackClient.activateCashback.mock.calls.length,
        0,
      );
    } finally {
      await pair.close();
    }
  });

  it('never lists an audience:internal concept', async () => {
    const root = await writeMixedKnowledgeTree();
    const pair = await createTestPair(
      'customer-jwt',
      await loadPublicConcepts(root),
    );
    try {
      const { resources } = await pair.client.listResources();

      assert.deepEqual(
        resources.map((resource) => resource.uri),
        ['okf:///cashback/offer.md'],
      );
      assert.doesNotMatch(JSON.stringify(resources), /internal/i);
      assert.doesNotMatch(JSON.stringify(resources), /theme.scope/i);

      const contents = await pair.client.readResource({
        uri: 'okf:///cashback/offer.md',
      });
      assert.deepEqual(contents.contents, [
        {
          uri: 'okf:///cashback/offer.md',
          mimeType: 'text/markdown',
          text: '# Offer\n\npublic body\n',
        },
      ]);

      await assert.rejects(() =>
        pair.client.readResource({ uri: 'okf:///delivery/legacy-gcp.md' }),
      );
    } finally {
      await pair.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('registers no resources when none are supplied', async () => {
    const pair = await createTestPair();
    try {
      // No concepts means no resource capability is advertised at all, and
      // resources/list is not routed — the strongest form of "lists nothing".
      assert.equal(pair.client.getServerCapabilities()?.resources, undefined);
      await assert.rejects(
        () => pair.client.listResources(),
        /Method not found/,
      );
    } finally {
      await pair.close();
    }
  });

  it('never exposes host filesystem layout in a resource name', async () => {
    // GOGOCASH_OKF_ROOT may be absolute, which makes the cwd-relative `file`
    // escape into `../../Users/...`. Third-party agents read resource names, so
    // the name must come from the root-relative URI, never from `file`.
    const pair = await createTestPair('customer-jwt', [
      {
        uri: 'okf:///cashback/offer.md',
        file: '../../Users/someone/private/knowledge/cashback/offer.md',
        title: 'Offer',
        description: 'public',
        source: '# Offer',
      },
    ]);
    try {
      const { resources } = await pair.client.listResources();
      assert.equal(resources.length, 1);
      assert.equal(resources[0].name, 'cashback/offer.md');
      const serialized = JSON.stringify(resources);
      assert.doesNotMatch(serialized, /\.\./);
      assert.doesNotMatch(serialized, /Users/);
    } finally {
      await pair.close();
    }
  });

  it('registers no resources when an empty concept list is supplied', async () => {
    const pair = await createTestPair('customer-jwt', []);
    try {
      assert.equal(pair.client.getServerCapabilities()?.resources, undefined);
    } finally {
      await pair.close();
    }
  });
});
