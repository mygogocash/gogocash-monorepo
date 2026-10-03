import { isStrictBase58 } from './solana-base58';

/**
 * Dependency-free Solana JSON-RPC client over global fetch, for the rail's
 * read-only config checks (contract v0 §2.1, §7.7).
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

export class SolanaRpcError extends Error {
  constructor(
    readonly kind: SolanaRpcErrorKind,
    message: string,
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

/** One raw account (`encoding: 'base64'`), for the rail's own decoders. */
export interface SolanaRawAccount {
  readonly owner: string;
  readonly executable: boolean;
  readonly lamports: bigint;
  readonly data: Uint8Array;
}

export type SolanaReadCommitment = 'confirmed' | 'finalized';

/**
 * #2988 — the challenge's chain reads (contract v0 §7.1 steps 5 and 6): the
 * vault, its token account, the recipient and its ATA, in one call at
 * `confirmed`. Kept apart from `SolanaRpc` so the config checks' fakes stay
 * as they are.
 */
export interface SolanaAccountsRpc {
  getMultipleAccounts(
    addresses: readonly string[],
    commitment: SolanaReadCommitment,
  ): Promise<readonly (SolanaRawAccount | null)[]>;
}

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

export function createSolanaRpcClient(
  url: string,
  options: SolanaRpcClientOptions = {},
): SolanaRpc & SolanaAccountsRpc {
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
      const code = isRecord(body.error) ? body.error.code : undefined;
      throw new SolanaRpcError(
        'rpc',
        `Solana RPC ${method} error ${
          typeof code === 'number' && Number.isInteger(code) ? code : 'unknown'
        }`,
      );
    }
    if (!('result' in body)) throw malformed(`${method} reply`);
    return body.result;
  }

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

    async getMultipleAccounts(addresses, commitment) {
      const result = await call('getMultipleAccounts', [
        addresses,
        { encoding: 'base64', commitment },
      ]);
      if (
        !isRecord(result) ||
        !Array.isArray(result.value) ||
        result.value.length !== addresses.length
      ) {
        throw malformed('account list');
      }
      return result.value.map((value: unknown) => {
        if (value === null) return null;
        if (
          !isRecord(value) ||
          typeof value.executable !== 'boolean' ||
          !isStrictBase58(value.owner, 32) ||
          typeof value.lamports !== 'number' ||
          !Number.isSafeInteger(value.lamports) ||
          value.lamports < 0
        ) {
          throw malformed('account');
        }
        return {
          owner: value.owner,
          executable: value.executable,
          lamports: BigInt(value.lamports),
          data: decodeBase64Data(value.data),
        };
      });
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

function decodeBase64Data(data: unknown): Uint8Array {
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
