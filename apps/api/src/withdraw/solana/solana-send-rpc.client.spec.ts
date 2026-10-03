import { SolanaRpcError } from './solana-rpc.client';
import {
  createSolanaSendRpcClient,
  isAlreadyProcessedError,
  isPreflightFailure,
  SOLANA_SEND_RPC_TIMEOUT_MS,
} from './solana-send-rpc.client';

const URL_WITH_KEY = 'https://rpc.example.invalid/v1/key-abc123?api-key=zzz';
const GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const PROGRAM = 'HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje';
const BLOCKHASH = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const SIGNATURE =
  '5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW';

type Request = { id: number; method: string; params: unknown[] };

function fakeFetch(reply: (body: Request) => unknown) {
  const requests: Request[] = [];
  const fetch = jest.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Request;
    requests.push(body);
    return new Response(JSON.stringify(reply(body)), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, requests };
}

const ok = (result: unknown) => (body: Request) => ({
  jsonrpc: '2.0',
  id: body.id,
  result,
});

async function rejection(promise: Promise<unknown>): Promise<SolanaRpcError> {
  const error = await promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(SolanaRpcError);
  // The URL embeds the provider key: no error may carry it, nor the
  // provider's own message text.
  expect(JSON.stringify(error)).not.toMatch(/rpc\.example|key-abc123|zzz/);
  expect(String((error as Error).message)).not.toMatch(
    /rpc\.example|key-abc123|zzz|simulation failed/i,
  );
  return error as SolanaRpcError;
}

describe('createSolanaSendRpcClient (contract v0 §9.1, §9.2)', () => {
  it('uses the 5 s timeout of the read client', () => {
    expect(SOLANA_SEND_RPC_TIMEOUT_MS).toBe(5000);
  });

  it('broadcasts a new attempt with preflight at confirmed, minContextSlot and maxRetries 0', async () => {
    const { fetch, requests } = fakeFetch(ok(SIGNATURE));
    const rpc = createSolanaSendRpcClient(URL_WITH_KEY, { fetch });

    await expect(
      rpc.sendTransaction('AQID', {
        skipPreflight: false,
        minContextSlot: 321n,
      }),
    ).resolves.toBe(SIGNATURE);

    expect(requests[0]).toMatchObject({
      method: 'sendTransaction',
      params: [
        'AQID',
        {
          encoding: 'base64',
          skipPreflight: false,
          preflightCommitment: 'confirmed',
          maxRetries: 0,
          minContextSlot: 321,
        },
      ],
    });
  });

  it('rebroadcasts with skipPreflight true and maxRetries 0', async () => {
    const { fetch, requests } = fakeFetch(ok(SIGNATURE));
    const rpc = createSolanaSendRpcClient(URL_WITH_KEY, { fetch });

    await rpc.sendTransaction('AQID', { skipPreflight: true });

    expect(requests[0].params[1]).toEqual({
      encoding: 'base64',
      skipPreflight: true,
      preflightCommitment: 'confirmed',
      maxRetries: 0,
    });
  });

  it('keeps a preflight failure classifiable by its transaction error and logs, never its message', async () => {
    const { fetch } = fakeFetch((body) => ({
      jsonrpc: '2.0',
      id: body.id,
      error: {
        code: -32002,
        message: 'Transaction simulation failed: rpc.example key-abc123',
        data: {
          err: { InstructionError: [3, { Custom: 6012 }] },
          logs: ['Program log: Claim has expired'],
        },
      },
    }));
    const rpc = createSolanaSendRpcClient(URL_WITH_KEY, { fetch });

    const error = await rejection(
      rpc.sendTransaction('AQID', { skipPreflight: false }),
    );

    expect(isPreflightFailure(error)).toBe(true);
    expect(error.detail).toEqual({
      code: -32002,
      transactionError: { InstructionError: [3, { Custom: 6012 }] },
      logs: ['Program log: Claim has expired'],
    });
  });

  it('recognises AlreadyProcessed, which a rebroadcast ignores', async () => {
    const { fetch } = fakeFetch((body) => ({
      jsonrpc: '2.0',
      id: body.id,
      error: { code: -32002, message: 'x', data: { err: 'AlreadyProcessed' } },
    }));
    const rpc = createSolanaSendRpcClient(URL_WITH_KEY, { fetch });

    const error = await rejection(
      rpc.sendTransaction('AQID', { skipPreflight: true }),
    );
    expect(isAlreadyProcessedError(error)).toBe(true);
    expect(isAlreadyProcessedError(new Error('AlreadyProcessed'))).toBe(false);
  });

  it('reads the latest blockhash at confirmed with its context slot', async () => {
    const { fetch, requests } = fakeFetch(
      ok({
        context: { slot: 400 },
        value: { blockhash: BLOCKHASH, lastValidBlockHeight: 350 },
      }),
    );
    const rpc = createSolanaSendRpcClient(URL_WITH_KEY, { fetch });

    await expect(rpc.getLatestBlockhash()).resolves.toEqual({
      blockhash: BLOCKHASH,
      lastValidBlockHeight: 350n,
      contextSlot: 400n,
    });
    expect(requests[0].params).toEqual([{ commitment: 'confirmed' }]);
  });

  it('reads several accounts as base64 at a commitment with minContextSlot', async () => {
    const { fetch, requests } = fakeFetch(
      ok({
        context: { slot: 77 },
        value: [
          {
            data: ['AQID', 'base64'],
            executable: false,
            lamports: 5000,
            owner: PROGRAM,
          },
          null,
        ],
      }),
    );
    const rpc = createSolanaSendRpcClient(URL_WITH_KEY, { fetch });

    const read = await rpc.getMultipleAccounts([PROGRAM, GENESIS], {
      commitment: 'finalized',
      minContextSlot: 70n,
    });

    expect(read.contextSlot).toBe(77n);
    expect(read.accounts[0]).toEqual({
      owner: PROGRAM,
      lamports: 5000n,
      executable: false,
      data: Uint8Array.from([1, 2, 3]),
    });
    expect(read.accounts[1]).toBeNull();
    expect(requests[0].params).toEqual([
      [PROGRAM, GENESIS],
      { encoding: 'base64', commitment: 'finalized', minContextSlot: 70 },
    ]);
  });

  it('simulates the unsigned transaction with sigVerify false and replaceRecentBlockhash true', async () => {
    const { fetch, requests } = fakeFetch(
      ok({
        context: { slot: 1 },
        value: { err: null, logs: ['a'], unitsConsumed: 31000 },
      }),
    );
    const rpc = createSolanaSendRpcClient(URL_WITH_KEY, { fetch });

    await expect(rpc.simulateUnsignedTransaction('AQID')).resolves.toEqual({
      err: null,
      logs: ['a'],
      unitsConsumed: 31000n,
    });
    expect(requests[0]).toMatchObject({
      method: 'simulateTransaction',
      params: [
        'AQID',
        {
          encoding: 'base64',
          sigVerify: false,
          replaceRecentBlockhash: true,
          commitment: 'confirmed',
        },
      ],
    });
  });

  it('reads the finalized block height and slot from getEpochInfo', async () => {
    const { fetch, requests } = fakeFetch(
      ok({ absoluteSlot: 900, blockHeight: 800, epoch: 1 }),
    );
    const rpc = createSolanaSendRpcClient(URL_WITH_KEY, { fetch });

    await expect(rpc.getEpochInfo()).resolves.toEqual({
      blockHeight: 800n,
      absoluteSlot: 900n,
    });
    expect(requests[0].params).toEqual([{ commitment: 'finalized' }]);
  });

  it('reads signature statuses with history, and the slot they answer from', async () => {
    const { fetch, requests } = fakeFetch(
      ok({
        context: { slot: 1 },
        value: [
          { slot: 10, confirmationStatus: 'finalized', err: null },
          null,
          {
            slot: 11,
            confirmationStatus: 'confirmed',
            err: { InstructionError: [3, { Custom: 6000 }] },
          },
        ],
      }),
    );
    const rpc = createSolanaSendRpcClient(URL_WITH_KEY, { fetch });

    await expect(
      rpc.getSignatureStatuses([SIGNATURE, SIGNATURE, SIGNATURE]),
    ).resolves.toEqual({
      contextSlot: 1n,
      statuses: [
        { slot: 10n, confirmationStatus: 'finalized', err: null },
        null,
        {
          slot: 11n,
          confirmationStatus: 'confirmed',
          err: { InstructionError: [3, { Custom: 6000 }] },
        },
      ],
    });
    expect(requests[0].params[1]).toEqual({ searchTransactionHistory: true });
  });

  it('refuses signature statuses without a context slot as malformed', async () => {
    const { fetch } = fakeFetch(ok({ value: [null] }));
    const rpc = createSolanaSendRpcClient(URL_WITH_KEY, { fetch });

    const error = await rejection(rpc.getSignatureStatuses([SIGNATURE]));
    expect(error.kind).toBe('malformed');
  });

  it('reads recent prioritization fees for the given accounts', async () => {
    const { fetch, requests } = fakeFetch(
      ok([
        { slot: 1, prioritizationFee: 10 },
        { slot: 2, prioritizationFee: 0 },
      ]),
    );
    const rpc = createSolanaSendRpcClient(URL_WITH_KEY, { fetch });

    await expect(rpc.getRecentPrioritizationFees([PROGRAM])).resolves.toEqual([
      { prioritizationFee: 10n },
      { prioritizationFee: 0n },
    ]);
    expect(requests[0].params).toEqual([[PROGRAM]]);
  });

  it('refuses off-shape replies as malformed instead of guessing', async () => {
    const { fetch } = fakeFetch(ok({ blockHeight: -1, absoluteSlot: 'x' }));
    const rpc = createSolanaSendRpcClient(URL_WITH_KEY, { fetch });

    const error = await rejection(rpc.getEpochInfo());
    expect(error.kind).toBe('malformed');
  });

  it('keeps the read-only config surface on the same transport', async () => {
    const { fetch } = fakeFetch(ok(GENESIS));
    const rpc = createSolanaSendRpcClient(URL_WITH_KEY, { fetch });

    await expect(rpc.getGenesisHash()).resolves.toBe(GENESIS);
  });
});
