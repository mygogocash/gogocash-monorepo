import {
  createSolanaRpcClient,
  SOLANA_RPC_TIMEOUT_MS,
  SolanaRpcError,
} from './solana-rpc.client';

const URL_WITH_KEY = 'https://rpc.example.invalid/v1/key-abc123?api-key=zzz';
const GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111';
const PROGRAM = 'HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje';

type FetchArgs = [string, RequestInit];

/** A fetch stand-in that answers each JSON-RPC call with `reply(body)`. */
function fakeFetch(reply: (body: { id: number; method: string }) => unknown) {
  const calls: FetchArgs[] = [];
  const fetch = jest.fn(async (url: string, init: RequestInit) => {
    calls.push([url, init]);
    const body = JSON.parse(String(init.body)) as {
      id: number;
      method: string;
    };
    const payload = reply(body);
    return new Response(
      typeof payload === 'string' ? payload : JSON.stringify(payload),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls };
}

const ok = (result: unknown) => (body: { id: number }) => ({
  jsonrpc: '2.0',
  id: body.id,
  result,
});

async function rpcError(promise: Promise<unknown>): Promise<SolanaRpcError> {
  const error = await promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(SolanaRpcError);
  // No error the client raises may carry the URL or its key.
  expect(String((error as Error).message)).not.toMatch(
    /rpc\.example|key-abc123|zzz/,
  );
  expect((error as Error & { cause?: unknown }).cause).toBeUndefined();
  return error as SolanaRpcError;
}

describe('createSolanaRpcClient', () => {
  it('times out after 5 s by default', () => {
    expect(SOLANA_RPC_TIMEOUT_MS).toBe(5000);
  });

  it('POSTs one JSON-RPC 2.0 request with an abort signal and parses getGenesisHash', async () => {
    const { fetch, calls } = fakeFetch(ok(GENESIS));
    const rpc = createSolanaRpcClient(URL_WITH_KEY, { fetch });

    await expect(rpc.getGenesisHash()).resolves.toBe(GENESIS);

    expect(calls).toHaveLength(1);
    const [url, init] = calls[0];
    expect(url).toBe(URL_WITH_KEY);
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init.body))).toEqual({
      jsonrpc: '2.0',
      id: expect.any(Number),
      method: 'getGenesisHash',
      params: [],
    });
  });

  it('aborts a hung request at the timeout, once, with no retry and no URL in the error', async () => {
    const fetch = jest.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal!.addEventListener('abort', () =>
            reject(init.signal!.reason),
          );
        }),
    );
    const rpc = createSolanaRpcClient(URL_WITH_KEY, {
      fetch: fetch as unknown as typeof globalThis.fetch,
      timeoutMs: 10,
    });

    const error = await rpcError(rpc.getGenesisHash());
    expect(error.kind).toBe('timeout');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('classifies a timeout while reading the body as a timeout, not a malformed reply', async () => {
    const fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw Object.assign(new Error('The operation was aborted'), {
          name: 'TimeoutError',
        });
      },
    }));
    const rpc = createSolanaRpcClient(URL_WITH_KEY, {
      fetch: fetch as unknown as typeof globalThis.fetch,
    });

    expect((await rpcError(rpc.getGenesisHash())).kind).toBe('timeout');
  });

  it('maps a transport failure that echoes the URL to a URL-free error', async () => {
    const fetch = jest.fn(async () => {
      throw new TypeError(`fetch failed: connect ECONNREFUSED ${URL_WITH_KEY}`);
    });
    const rpc = createSolanaRpcClient(URL_WITH_KEY, {
      fetch: fetch as unknown as typeof globalThis.fetch,
    });

    expect((await rpcError(rpc.getGenesisHash())).kind).toBe('transport');
  });

  it('maps a non-2xx reply to an http error carrying only the status', async () => {
    const fetch = jest.fn(
      async () => new Response(`denied for ${URL_WITH_KEY}`, { status: 429 }),
    );
    const rpc = createSolanaRpcClient(URL_WITH_KEY, {
      fetch: fetch as unknown as typeof globalThis.fetch,
    });

    const error = await rpcError(rpc.getGenesisHash());
    expect(error.kind).toBe('http');
    expect(error.message).toContain('429');
  });

  it('maps a JSON-RPC error to its numeric code, never the provider text', async () => {
    const { fetch } = fakeFetch((body) => ({
      jsonrpc: '2.0',
      id: body.id,
      error: { code: -32005, message: `node behind; see ${URL_WITH_KEY}` },
    }));
    const error = await rpcError(
      createSolanaRpcClient(URL_WITH_KEY, { fetch }).getGenesisHash(),
    );
    expect(error.kind).toBe('rpc');
    expect(error.message).toContain('-32005');
  });

  it.each([
    ['not JSON', () => '<html>gateway</html>'],
    ['a JSON array', () => []],
    [
      'the wrong jsonrpc version',
      (b: { id: number }) => ({ jsonrpc: '1.0', id: b.id, result: GENESIS }),
    ],
    [
      'another request id',
      (b: { id: number }) => ({
        jsonrpc: '2.0',
        id: b.id + 1,
        result: GENESIS,
      }),
    ],
    ['no result', (b: { id: number }) => ({ jsonrpc: '2.0', id: b.id })],
    ['a non-base58 genesis', ok('not-a-hash!')],
    ['a lower-cased genesis', ok(GENESIS.toLowerCase())],
    ['a numeric genesis', ok(12345)],
  ])('treats %s as malformed', async (_label, reply) => {
    const { fetch } = fakeFetch(reply as (b: { id: number }) => unknown);
    const error = await rpcError(
      createSolanaRpcClient(URL_WITH_KEY, { fetch }).getGenesisHash(),
    );
    expect(error.kind).toBe('malformed');
  });

  describe('getParsedAccountInfo', () => {
    it('asks for jsonParsed at finalized and returns null for a missing account', async () => {
      const { fetch, calls } = fakeFetch(
        ok({ context: { slot: 1 }, value: null }),
      );
      const rpc = createSolanaRpcClient(URL_WITH_KEY, { fetch });

      await expect(rpc.getParsedAccountInfo(PROGRAM)).resolves.toBeNull();
      expect(JSON.parse(String(calls[0][1].body)).params).toEqual([
        PROGRAM,
        { encoding: 'jsonParsed', commitment: 'finalized' },
      ]);
    });

    it('normalizes a parsed account and an unparsed one', async () => {
      const parsed = {
        program: 'bpf-upgradeable-loader',
        parsed: { type: 'program', info: { programData: GENESIS } },
        space: 36,
      };
      const { fetch } = fakeFetch(
        ok({
          context: { slot: 1 },
          value: { executable: true, owner: LOADER, lamports: 1, data: parsed },
        }),
      );
      await expect(
        createSolanaRpcClient(URL_WITH_KEY, { fetch }).getParsedAccountInfo(
          PROGRAM,
        ),
      ).resolves.toEqual({
        executable: true,
        owner: LOADER,
        parsed: {
          program: 'bpf-upgradeable-loader',
          type: 'program',
          info: { programData: GENESIS },
        },
      });

      const raw = fakeFetch(
        ok({
          context: { slot: 1 },
          value: {
            executable: false,
            owner: LOADER,
            lamports: 1,
            data: ['AAAA', 'base64'],
          },
        }),
      );
      await expect(
        createSolanaRpcClient(URL_WITH_KEY, {
          fetch: raw.fetch,
        }).getParsedAccountInfo(PROGRAM),
      ).resolves.toEqual({ executable: false, owner: LOADER, parsed: null });
    });

    it.each([
      ['no value key', { context: { slot: 1 } }],
      ['a string value', { context: {}, value: 'x' }],
      [
        'executable not boolean',
        {
          context: {},
          value: { executable: 'true', owner: LOADER, data: ['', 'base64'] },
        },
      ],
      [
        'a lower-cased owner',
        {
          context: {},
          value: {
            executable: true,
            owner: LOADER.toLowerCase(),
            data: ['', 'base64'],
          },
        },
      ],
      [
        'data neither array nor object',
        { context: {}, value: { executable: true, owner: LOADER, data: 7 } },
      ],
      [
        'parsed info not an object',
        {
          context: {},
          value: {
            executable: true,
            owner: LOADER,
            data: { program: 'p', parsed: { type: 'program', info: 'x' } },
          },
        },
      ],
    ])('treats %s as malformed', async (_label, result) => {
      const { fetch } = fakeFetch(ok(result));
      const error = await rpcError(
        createSolanaRpcClient(URL_WITH_KEY, { fetch }).getParsedAccountInfo(
          PROGRAM,
        ),
      );
      expect(error.kind).toBe('malformed');
    });
  });

  describe('getProgramAccounts', () => {
    const filters = [
      { dataSize: 324 },
      { memcmp: { offset: 172, bytes: GENESIS } },
    ];

    it('sends base64 + finalized + the filters and decodes each account', async () => {
      const { fetch, calls } = fakeFetch(
        ok([
          {
            pubkey: PROGRAM,
            account: {
              data: [Buffer.from([1, 2, 3]).toString('base64'), 'base64'],
              executable: false,
              owner: PROGRAM,
              lamports: 1,
            },
          },
        ]),
      );
      const accounts = await createSolanaRpcClient(URL_WITH_KEY, {
        fetch,
      }).getProgramAccounts(PROGRAM, filters);

      expect(accounts).toEqual([
        { pubkey: PROGRAM, data: Uint8Array.of(1, 2, 3) },
      ]);
      expect(JSON.parse(String(calls[0][1].body)).params).toEqual([
        PROGRAM,
        { encoding: 'base64', commitment: 'finalized', filters },
      ]);
    });

    it.each([
      ['an object instead of a list', { value: [] }],
      ['a bad pubkey', [{ pubkey: 'O0', account: { data: ['', 'base64'] } }]],
      [
        'a non-base64 encoding tag',
        [{ pubkey: PROGRAM, account: { data: ['AAAA', 'base58'] } }],
      ],
      [
        'invalid base64',
        [{ pubkey: PROGRAM, account: { data: ['@@@@', 'base64'] } }],
      ],
      ['no account', [{ pubkey: PROGRAM }]],
    ])('treats %s as malformed', async (_label, result) => {
      const { fetch } = fakeFetch(ok(result));
      const error = await rpcError(
        createSolanaRpcClient(URL_WITH_KEY, { fetch }).getProgramAccounts(
          PROGRAM,
          filters,
        ),
      );
      expect(error.kind).toBe('malformed');
    });
  });

  /**
   * #2990 (A6): the watcher reads the vault, its token account and the fee
   * payer in ONE finalized call, so every value it compares comes from the
   * same slot, then the receipt PDAs with `minContextSlot` at that slot. The
   * same method serves the challenge (#2988) and the loops (#2989).
   */
  describe('getMultipleAccounts', () => {
    const OWNER = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';

    it('sends base64 + finalized, decodes each account in order and keeps null for a missing one', async () => {
      const { fetch, calls } = fakeFetch(
        ok({
          context: { slot: 412_345_678, apiVersion: '4.3.0' },
          value: [
            {
              data: [Buffer.from([9, 8, 7]).toString('base64'), 'base64'],
              executable: false,
              owner: PROGRAM,
              lamports: 2_296_160,
              rentEpoch: 0,
              space: 3,
            },
            null,
            {
              data: ['', 'base64'],
              executable: false,
              owner: OWNER,
              lamports: 0,
            },
          ],
        }),
      );

      const read = await createSolanaRpcClient(URL_WITH_KEY, {
        fetch,
      }).getMultipleAccounts([PROGRAM, GENESIS, LOADER], {
        commitment: 'finalized',
      });

      expect(read).toEqual({
        contextSlot: 412_345_678n,
        accounts: [
          {
            owner: PROGRAM,
            executable: false,
            lamports: 2_296_160n,
            data: Uint8Array.of(9, 8, 7),
          },
          null,
          {
            owner: OWNER,
            executable: false,
            lamports: 0n,
            data: new Uint8Array(),
          },
        ],
      });
      expect(JSON.parse(String(calls[0][1].body)).params).toEqual([
        [PROGRAM, GENESIS, LOADER],
        { encoding: 'base64', commitment: 'finalized' },
      ]);
    });

    it('passes minContextSlot when given, as a JSON number', async () => {
      const { fetch, calls } = fakeFetch(
        ok({ context: { slot: 7 }, value: [null] }),
      );
      await createSolanaRpcClient(URL_WITH_KEY, { fetch }).getMultipleAccounts(
        [PROGRAM],
        { commitment: 'finalized', minContextSlot: 5n },
      );
      expect(JSON.parse(String(calls[0][1].body)).params[1]).toEqual({
        encoding: 'base64',
        commitment: 'finalized',
        minContextSlot: 5,
      });
    });

    it.each([
      ['no address', []],
      ['more than 100 addresses', Array.from({ length: 101 }, () => PROGRAM)],
    ])('refuses %s before any request', async (_label, addresses) => {
      const { fetch, calls } = fakeFetch(ok(null));
      await expect(
        createSolanaRpcClient(URL_WITH_KEY, { fetch }).getMultipleAccounts(
          addresses,
          { commitment: 'finalized' },
        ),
      ).rejects.toBeInstanceOf(RangeError);
      expect(calls).toHaveLength(0);
    });

    it('refuses a minContextSlot JSON cannot carry exactly', async () => {
      const { fetch, calls } = fakeFetch(ok(null));
      await expect(
        createSolanaRpcClient(URL_WITH_KEY, { fetch }).getMultipleAccounts(
          [PROGRAM],
          { commitment: 'finalized', minContextSlot: 2n ** 53n },
        ),
      ).rejects.toBeInstanceOf(RangeError);
      expect(calls).toHaveLength(0);
    });

    const account = {
      data: ['', 'base64'],
      executable: false,
      owner: PROGRAM,
      lamports: 1,
    };
    it.each([
      ['no context', { value: [account] }],
      ['a fractional slot', { context: { slot: 1.5 }, value: [account] }],
      ['a negative slot', { context: { slot: -1 }, value: [account] }],
      ['a value that is not a list', { context: { slot: 1 }, value: account }],
      [
        'one account too many',
        { context: { slot: 1 }, value: [account, null] },
      ],
      [
        'a lower-cased owner',
        {
          context: { slot: 1 },
          value: [{ ...account, owner: PROGRAM.toLowerCase() }],
        },
      ],
      [
        'lamports beyond a safe integer',
        { context: { slot: 1 }, value: [{ ...account, lamports: 2 ** 53 }] },
      ],
      [
        'string lamports',
        { context: { slot: 1 }, value: [{ ...account, lamports: '1' }] },
      ],
      [
        'jsonParsed data',
        {
          context: { slot: 1 },
          value: [{ ...account, data: { program: 'spl-token', parsed: {} } }],
        },
      ],
      [
        'invalid base64',
        {
          context: { slot: 1 },
          value: [{ ...account, data: ['@@', 'base64'] }],
        },
      ],
    ])('treats %s as malformed', async (_label, result) => {
      const { fetch } = fakeFetch(ok(result));
      const error = await rpcError(
        createSolanaRpcClient(URL_WITH_KEY, { fetch }).getMultipleAccounts(
          [PROGRAM],
          { commitment: 'finalized' },
        ),
      );
      expect(error.kind).toBe('malformed');
    });
  });
});

// #2988 — the challenge's chain reads (contract v0 §7.1 steps 5 and 6): raw
// accounts at `confirmed`, decoded by the rail, never a best-effort parse.
describe('createSolanaRpcClient getMultipleAccounts', () => {
  const VAULT = 'GhFLZ5Fk7rRaz4ZyCyFz7bEqUfK3UrwLB2PoAYoC6gAF';
  const OWNER = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';

  it('asks for base64 at the given commitment and returns owner, lamports and bytes; null stays null', async () => {
    const data = Buffer.from([1, 2, 3, 4]).toString('base64');
    const { fetch, calls } = fakeFetch(
      ok({
        context: { slot: 42 },
        value: [
          {
            data: [data, 'base64'],
            executable: false,
            lamports: 2039280,
            owner: OWNER,
            rentEpoch: 0,
            space: 4,
          },
          null,
        ],
      }),
    );
    const rpc = createSolanaRpcClient(URL_WITH_KEY, { fetch });

    const { contextSlot, accounts } = await rpc.getMultipleAccounts(
      [VAULT, PROGRAM],
      { commitment: 'confirmed' },
    );

    const body = JSON.parse(String(calls[0][1].body));
    expect(body).toMatchObject({
      method: 'getMultipleAccounts',
      params: [
        [VAULT, PROGRAM],
        { encoding: 'base64', commitment: 'confirmed' },
      ],
    });
    // No minContextSlot unless the caller asks for one.
    expect(body.params[1]).not.toHaveProperty('minContextSlot');
    expect(contextSlot).toBe(42n);
    expect(accounts).toHaveLength(2);
    expect(accounts[0]).toEqual({
      owner: OWNER,
      executable: false,
      lamports: 2039280n,
      data: new Uint8Array([1, 2, 3, 4]),
    });
    expect(accounts[1]).toBeNull();
  });

  it.each([
    [
      'a value list of the wrong length',
      { context: { slot: 1 }, value: [null] },
    ],
    ['a missing value list', { context: { slot: 1 } }],
    ['a missing context', { value: [null, null] }],
    ['an unsafe context slot', { context: { slot: -1 }, value: [null, null] }],
    [
      'a non-base58 owner',
      {
        context: { slot: 1 },
        value: [
          {
            data: ['AA==', 'base64'],
            executable: false,
            lamports: 1,
            owner: 'not base58!',
          },
          null,
        ],
      },
    ],
    [
      'unsafe lamports',
      {
        context: { slot: 1 },
        value: [
          {
            data: ['AA==', 'base64'],
            executable: false,
            lamports: 2 ** 60,
            owner: OWNER,
          },
          null,
        ],
      },
    ],
    [
      'non-base64 data',
      {
        context: { slot: 1 },
        value: [
          {
            data: ['%%%', 'base64'],
            executable: false,
            lamports: 1,
            owner: OWNER,
          },
          null,
        ],
      },
    ],
  ])('rejects %s as malformed', async (_label, result) => {
    const { fetch } = fakeFetch(ok(result));
    const rpc = createSolanaRpcClient(URL_WITH_KEY, { fetch });
    const error = await rpcError(
      rpc.getMultipleAccounts([VAULT, PROGRAM], { commitment: 'confirmed' }),
    );
    expect(error.kind).toBe('malformed');
  });
});
