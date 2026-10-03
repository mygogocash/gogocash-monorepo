import { isStrictBase58 } from './solana-base58';

/**
 * Dependency-free Solana JSON-RPC client over global fetch, for the rail's
 * read-only config checks (contract v0 §2.1, §7.7) and its raw account reads:
 * the challenge (§7.1), the sender and reconciler (§9.1, §9.2, whose send
 * path extends this in `solana-send-rpc.client.ts`) and the watcher (§9.3).
 *
 * - One attempt per call with a 5 s `AbortSignal` timeout. No retry: the
 *   callers already re-check on a cadence, and a retry loop against a sick
 *   provider is how a degraded RPC becomes a self-inflicted outage.
 * - The URL is a secret (providers embed their API key in it). It is used for
 *   the request and nothing else: never logged, and no error raised here
 *   carries it, the provider's error text, or the underlying fetch error
 *   (whose message can echo the host).
 * - Replies are validated strictly. Anything off-shape is a `malformed` error,
 *   never a best-effort parse, because every caller fails closed on errors.
 */

export const SOLANA_RPC_TIMEOUT_MS = 5000;

export type SolanaRpcErrorKind =
  'timeout' | 'transport' | 'http' | 'rpc' | 'malformed';

/**
 * The parts of a JSON-RPC error object a caller may classify (`kind: 'rpc'`
 * only): the numeric code and, for a failed send preflight, the transaction
 * error and its logs. Never the provider's message text.
 */
export interface SolanaRpcErrorDetail {
  readonly code?: number;
  /** `error.data.err` of a preflight failure (`-32002`), as returned. */
  readonly transactionError?: unknown;
  readonly logs?: readonly string[];
}

export class SolanaRpcError extends Error {
  constructor(
    readonly kind: SolanaRpcErrorKind,
    message: string,
    readonly detail: SolanaRpcErrorDetail = {},
  ) {
    super(message);
    this.name = 'SolanaRpcError';
  }
}

/** A `jsonParsed` account, reduced to what the config checks read. */
export interface SolanaParsedAccount {
  readonly executable: boolean;
  readonly owner: string;
  /** Null when the node returned raw bytes rather than a parsed form. */
  readonly parsed: {
    readonly program: string;
    readonly type: string;
    readonly info: Readonly<Record<string, unknown>>;
  } | null;
}

export interface SolanaProgramAccount {
  readonly pubkey: string;
  readonly data: Uint8Array;
}

export type SolanaProgramAccountsFilter =
  | { readonly dataSize: number }
  | { readonly memcmp: { readonly offset: number; readonly bytes: string } };

/** The read-only surface the rail needs. Specs inject fakes of this. */
export interface SolanaRpc {
  getGenesisHash(): Promise<string>;
  getParsedAccountInfo(address: string): Promise<SolanaParsedAccount | null>;
  getProgramAccounts(
    programId: string,
    filters: readonly SolanaProgramAccountsFilter[],
  ): Promise<readonly SolanaProgramAccount[]>;
}

/** "getMultipleAccounts" accepts at most 100 addresses per request. */
export const SOLANA_MULTIPLE_ACCOUNTS_MAX = 100;

/** One raw account (`encoding: 'base64'`), for the rail's own decoders. */
export interface SolanaRawAccount {
  readonly owner: string;
  readonly executable: boolean;
  readonly lamports: bigint;
  readonly data: Uint8Array;
}

export type SolanaReadCommitment = 'confirmed' | 'finalized';

export interface SolanaMultipleAccountsOptions {
  readonly commitment: SolanaReadCommitment;
  /**
   * The oldest slot the node may answer from, so a read is never older than
   * one made before it (§9.1 step 4, §9.2 step 2).
   */
  readonly minContextSlot?: bigint;
}

export interface SolanaMultipleAccountsRead {
  /** The slot the node answered from; every account is as of this slot. */
  readonly contextSlot: bigint;
  /** One entry per requested address, in order; null for a missing account. */
  readonly accounts: readonly (SolanaRawAccount | null)[];
}

/**
 * Several raw accounts in one request, so the values a caller compares share
 * one slot: the challenge's vault, token account, recipient and ATA at
 * `confirmed` (#2988, §7.1 steps 5 and 6), the sender's and reconciler's
 * reads (#2989, §9.1, §9.2) and the watcher's `finalized` reads (#2990,
 * §9.3). One to `SOLANA_MULTIPLE_ACCOUNTS_MAX` addresses. Kept apart from
 * `SolanaRpc` so the config checks' fakes stay as they are.
 */
export interface SolanaAccountsRpc {
  getMultipleAccounts(
    addresses: readonly string[],
    options: SolanaMultipleAccountsOptions,
  ): Promise<SolanaMultipleAccountsRead>;
}

/**
 * The read client factory behind `SOLANA_RPC_FACTORY`: one token for the
 * status check (which uses only `SolanaRpc`), the challenge reads and the
 * watcher. Specs inject fakes.
 */
export type SolanaReadRpcFactory = (
  url: string,
) => SolanaRpc & SolanaAccountsRpc;

export interface SolanaRpcClientOptions {
  readonly fetch?: typeof globalThis.fetch;
  readonly timeoutMs?: number;
}

const BASE64 =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * A DOMException is not always `instanceof Error` (realms differ), so the
 * abort is recognised by name.
 */
const isAbort = (error: unknown) =>
  isRecord(error) &&
  (error.name === 'TimeoutError' || error.name === 'AbortError');

const malformed = (what: string) =>
  new SolanaRpcError('malformed', `Solana RPC returned a malformed ${what}`);

/** One JSON-RPC call: resolves with `result`, rejects with a SolanaRpcError. */
export type SolanaJsonRpcCall = (
  method: string,
  params: unknown[],
) => Promise<unknown>;

/**
 * The transport every rail RPC client shares: one POST per call, a 5 s
 * timeout, no retry, no redirect, and errors that never carry the URL.
 */
export function createSolanaJsonRpcCall(
  url: string,
  options: SolanaRpcClientOptions = {},
): SolanaJsonRpcCall {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? SOLANA_RPC_TIMEOUT_MS;
  let nextId = 1;

  async function call(method: string, params: unknown[]): Promise<unknown> {
    const id = nextId++;
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        signal: AbortSignal.timeout(timeoutMs),
        // A redirect could hand the request (and its key) to another host.
        redirect: 'error',
      });
    } catch (error) {
      throw isAbort(error)
        ? new SolanaRpcError('timeout', `Solana RPC ${method} timed out`)
        : new SolanaRpcError('transport', `Solana RPC ${method} failed`);
    }
    if (!response.ok) {
      throw new SolanaRpcError(
        'http',
        `Solana RPC ${method} answered HTTP ${response.status}`,
      );
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      // The timeout signal also covers reading the body.
      throw isAbort(error)
        ? new SolanaRpcError('timeout', `Solana RPC ${method} timed out`)
        : malformed(`${method} reply`);
    }
    if (!isRecord(body) || body.jsonrpc !== '2.0' || body.id !== id) {
      throw malformed(`${method} reply`);
    }
    if (body.error !== undefined) {
      const rawCode = isRecord(body.error) ? body.error.code : undefined;
      const code =
        typeof rawCode === 'number' && Number.isInteger(rawCode)
          ? rawCode
          : undefined;
      throw new SolanaRpcError(
        'rpc',
        `Solana RPC ${method} error ${code ?? 'unknown'}`,
        { ...(code === undefined ? {} : { code }), ...errorData(body.error) },
      );
    }
    if (!('result' in body)) throw malformed(`${method} reply`);
    return body.result;
  }

  return call;
}

/**
 * `error.data.err` and `error.data.logs` of a JSON-RPC error, when present.
 * The provider's `message` is never kept: it can echo request details.
 */
function errorData(error: unknown): SolanaRpcErrorDetail {
  if (!isRecord(error) || !isRecord(error.data)) return {};
  const { err, logs } = error.data;
  return {
    ...(err === undefined ? {} : { transactionError: err }),
    ...(Array.isArray(logs) && logs.every((line) => typeof line === 'string')
      ? { logs: logs as string[] }
      : {}),
  };
}

export function createSolanaRpcClient(
  url: string,
  options: SolanaRpcClientOptions = {},
): SolanaRpc & SolanaAccountsRpc {
  return solanaReadRpcFromCall(createSolanaJsonRpcCall(url, options));
}

/** The read-only surface (config checks and raw accounts) over a transport. */
export function solanaReadRpcFromCall(
  call: SolanaJsonRpcCall,
): SolanaRpc & SolanaAccountsRpc {
  return {
    async getGenesisHash() {
      const result = await call('getGenesisHash', []);
      if (!isStrictBase58(result, 32)) throw malformed('genesis hash');
      return result;
    },

    async getParsedAccountInfo(address) {
      const result = await call('getAccountInfo', [
        address,
        { encoding: 'jsonParsed', commitment: 'finalized' },
      ]);
      if (!isRecord(result) || !('value' in result)) {
        throw malformed('account');
      }
      const { value } = result;
      if (value === null) return null;
      if (
        !isRecord(value) ||
        typeof value.executable !== 'boolean' ||
        !isStrictBase58(value.owner, 32)
      ) {
        throw malformed('account');
      }
      return {
        executable: value.executable,
        owner: value.owner,
        parsed: parseAccountData(value.data),
      };
    },

    async getMultipleAccounts(addresses, { commitment, minContextSlot }) {
      if (
        addresses.length === 0 ||
        addresses.length > SOLANA_MULTIPLE_ACCOUNTS_MAX
      ) {
        throw new RangeError(
          `getMultipleAccounts takes 1 to ${SOLANA_MULTIPLE_ACCOUNTS_MAX} addresses`,
        );
      }
      const result = await call('getMultipleAccounts', [
        [...addresses],
        {
          encoding: 'base64',
          commitment,
          ...(minContextSlot === undefined
            ? {}
            : { minContextSlot: slotParam(minContextSlot) }),
        },
      ]);
      if (
        !isRecord(result) ||
        !isRecord(result.context) ||
        !Array.isArray(result.value) ||
        result.value.length !== addresses.length
      ) {
        throw malformed('account list');
      }
      return {
        contextSlot: u64(result.context.slot, 'context slot'),
        accounts: result.value.map(parseRawAccount),
      };
    },

    async getProgramAccounts(programId, filters) {
      const result = await call('getProgramAccounts', [
        programId,
        { encoding: 'base64', commitment: 'finalized', filters },
      ]);
      if (!Array.isArray(result)) throw malformed('program account list');
      return result.map((entry: unknown) => {
        if (
          !isRecord(entry) ||
          !isStrictBase58(entry.pubkey, 32) ||
          !isRecord(entry.account)
        ) {
          throw malformed('program account');
        }
        return {
          pubkey: entry.pubkey,
          data: decodeBase64Data(entry.account.data),
        };
      });
    },

  };
}

/** A u64 the RPC sends as a JSON number: a safe non-negative integer. */
function u64(value: unknown, what: string): bigint {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw malformed(what);
  }
  return BigInt(value);
}

/**
 * A slot as the JSON number the RPC expects. Refuse one JSON cannot carry
 * exactly rather than ask for a different slot.
 */
export function slotParam(value: bigint): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('minContextSlot is out of range');
  }
  return Number(value);
}

function parseRawAccount(value: unknown): SolanaRawAccount | null {
  if (value === null) return null;
  if (
    !isRecord(value) ||
    typeof value.executable !== 'boolean' ||
    !isStrictBase58(value.owner, 32)
  ) {
    throw malformed('account');
  }
  return {
    owner: value.owner,
    executable: value.executable,
    lamports: u64(value.lamports, 'account'),
    data: decodeBase64Data(value.data),
  };
}

function parseAccountData(data: unknown): SolanaParsedAccount['parsed'] {
  if (Array.isArray(data)) return null;
  if (
    !isRecord(data) ||
    typeof data.program !== 'string' ||
    !isRecord(data.parsed) ||
    typeof data.parsed.type !== 'string' ||
    !isRecord(data.parsed.info)
  ) {
    throw malformed('account data');
  }
  return {
    program: data.program,
    type: data.parsed.type,
    info: data.parsed.info,
  };
}

export function decodeBase64Data(data: unknown): Uint8Array {
  if (
    !Array.isArray(data) ||
    data.length !== 2 ||
    data[1] !== 'base64' ||
    typeof data[0] !== 'string' ||
    !BASE64.test(data[0])
  ) {
    throw malformed('account data');
  }
  return new Uint8Array(Buffer.from(data[0], 'base64'));
}
