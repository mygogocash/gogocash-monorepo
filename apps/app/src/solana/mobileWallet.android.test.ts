import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import {
  base58Decode,
  base58Encode,
} from "@mobile/test-support/base58Reference";

import { createMobileWalletPlatformClient } from "./mobileWallet.android";
import type {
  MobileWalletProtocol,
  MobileWalletSdk,
} from "./mobileWallet.nativeFactory";
import {
  createMobileWalletTokenStore,
  type MobileWalletSecureStore,
} from "./mobileWallet.tokenStore";
import { MobileWalletError } from "./mobileWallet.types";

/*
 * Contract v0 §10.3 (two sessions), §10.4 (single-session fallback), §10.6
 * (auth_token), §10.7 (never keep the wallet) and §10.8 (errors), driven
 * through a fake that reproduces MWA 2.3.0 `transact` on React Native Android:
 * the wallet is a Proxy whose every property read except `then` becomes an
 * RPC, RPC rejections inside the callback are raw React Native errors, and
 * `transact` re-throws them through handleError.
 */

const USER = "64b000000000000000000001";
const NOW = Date.UTC(2026, 9, 2, 3, 4, 5);
const STAGING = "https://app-staging.gogocash.co";
const CTX = { userId: USER, cluster: "devnet", siwsUri: STAGING } as const;
const TOKEN_KEY = `gogocash.solana.mwa.v0.${USER}.devnet`;
const WALLET_BASE = "https://phantom.app/ul/v1";

// Contract §4.6 worked example (fixture consent_devnet_thb_with_fee).
const SIGNER_B58 = "HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4";
const SIGNER_B64 = Buffer.from(base58Decode(SIGNER_B58)).toString("base64");
const MESSAGE_TEXT = [
  "app-staging.gogocash.co wants you to sign in with your Solana account:",
  SIGNER_B58,
  "",
  "Withdraw 3.972030 USDC to this wallet on Solana devnet (test network, no real value). GoGoCash deducts THB 150.00 from your cashback balance, including a THB 15.00 fee. Sign only if you started this withdrawal in the GoGoCash app.",
  "",
  "URI: https://app-staging.gogocash.co",
  "Version: 1",
  "Chain ID: solana:devnet",
  "Nonce: 75443685f715416cc93848184b356559",
  "Issued At: 2026-10-02T03:04:05.678Z",
  "Expiration Time: 2026-10-02T03:09:05.678Z",
  "Request ID: cddbbad6db231771bc0060be",
  "Resources:",
  "- gogocash:payout:c6a87a9e170995438a78874587cb95773a9fa752c5b1633c9e7ae23928c88021",
  "- gogocash:amount:3972030",
  "- solana:devnet:HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje",
].join("\n");
const MESSAGE = Buffer.from(MESSAGE_TEXT, "latin1");
const MESSAGE_B64 = MESSAGE.toString("base64");
const SIGNATURE = Buffer.from(
  "d3956b1a12bf7219756157f7e32aea85bd2af06eeb825488bee7e3fed442872ec05bc374d28a46cbea4728a9884e39677e82bd7151159e8af16b116313ee430c",
  "hex",
);
const SIGNATURE_B58 =
  "5EMWeLtCM3Bofpf5DHDq3fKbgWPk2C4SZYFq6vCkPd4kYXWJWeePWvJyvJ3yfrC1tSEGMNcPDiRdUHD4RVYfg5Ru";
const SHAPE_A = Buffer.concat([MESSAGE, SIGNATURE]).toString("base64");
const SHAPE_B = SIGNATURE.toString("base64");

const OTHER_B64 = Buffer.alloc(32, 7).toString("base64");

type AuthorizationResultLike = {
  accounts: Array<{ address: string; label?: string }>;
  auth_token: string;
  wallet_uri_base: string | null;
};

function authorization(
  overrides: Partial<AuthorizationResultLike> = {},
): AuthorizationResultLike {
  return {
    accounts: [{ address: SIGNER_B64, label: "Phantom" }],
    auth_token: "token-A",
    wallet_uri_base: WALLET_BASE,
    ...overrides,
  };
}

/** Raw React Native rejection of `invoke` (what the callback sees). */
function rawJsonRpc(jsonRpcErrorCode: number) {
  return Object.assign(new Error("remote error"), {
    code: "JSON_RPC_ERROR",
    userInfo: { jsonRpcErrorCode },
  });
}

/** Native rejection string, as startSession / endSession produce. */
function nativeReject(code: string) {
  return Object.assign(new Error(code), { code });
}

/** MWA 2.3.0 handleError, applied by transact to anything the callback throws. */
function mimicHandleError(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const raw = error as Error & {
    code?: unknown;
    userInfo?: { jsonRpcErrorCode?: unknown };
  };
  if (raw.code === undefined) return error;
  if (raw.code === "JSON_RPC_ERROR") {
    return Object.assign(new Error(error.message), {
      name: "SolanaMobileWalletAdapterProtocolError",
      code: raw.userInfo?.jsonRpcErrorCode,
      jsonRpcMessageId: 0,
    });
  }
  return Object.assign(new Error(error.message), {
    name: "SolanaMobileWalletAdapterError",
    code: raw.code,
  });
}

type Step<T> = { result: T } | { error: unknown };

type SessionScript = {
  startError?: unknown;
  authorize?: Array<Step<AuthorizationResultLike>>;
  signMessages?: Step<{ signed_payloads: string[] }>;
  endSessionError?: unknown;
};

type SessionRecord = {
  baseUri: string | null;
  rpc: Array<{ method: string; params: Record<string, unknown> }>;
  lateAccess: string[];
  openWhileChallenge: boolean[];
  isOpen: () => boolean;
};

function createFakeSdk(scripts: SessionScript[]) {
  const sessions: SessionRecord[] = [];
  let next = 0;

  const transact: MobileWalletProtocol["transact"] = async (
    callback,
    config,
  ) => {
    const script = scripts[next];
    next += 1;
    if (!script) throw new Error(`unexpected wallet session #${next}`);
    let open = true;
    const record: SessionRecord = {
      baseUri: config?.baseUri ?? null,
      rpc: [],
      lateAccess: [],
      openWhileChallenge: [],
      isOpen: () => open,
    };
    sessions.push(record);
    if (script.startError) throw script.startError;
    const authorizeQueue = [...(script.authorize ?? [])];

    const proxy = new Proxy(
      {},
      {
        get(_target, property) {
          if (property === "then") return null;
          if (typeof property === "symbol" || property === "toJSON") {
            throw new Error(
              `wallet proxy inspected via ${String(property)}: the real Proxy would send RPC to_j_s_o_n`,
            );
          }
          if (!open) {
            record.lateAccess.push(property);
            throw new Error("the wallet session is gone");
          }
          return async (params: Record<string, unknown>) => {
            if (!open) {
              record.lateAccess.push(property);
              throw new Error("the wallet session is gone");
            }
            const method = property.replace(
              /[A-Z]/g,
              (letter) => `_${letter.toLowerCase()}`,
            );
            // structuredClone throws on a Proxy or function, so a leaked
            // wallet object inside params fails the test here.
            record.rpc.push({ method, params: structuredClone(params) });
            if (method === "authorize") {
              const step = authorizeQueue.shift();
              if (!step) throw new Error("unexpected authorize");
              if ("error" in step) throw step.error;
              return structuredClone(step.result);
            }
            if (method === "sign_messages") {
              const step = script.signMessages;
              if (!step) throw new Error("unexpected signMessages");
              if ("error" in step) throw step.error;
              return structuredClone(step.result);
            }
            throw new Error(`unexpected RPC ${method}`);
          };
        },
      },
    );

    try {
      return await callback(proxy as never);
    } catch (error) {
      throw mimicHandleError(error);
    } finally {
      open = false;
      if (script.endSessionError) {
        throw script.endSessionError;
      }
    }
  };

  const sdk: MobileWalletSdk = {
    protocol: { transact },
    encoding: {
      base64ToBase58: (value) => base58Encode(Buffer.from(value, "base64")),
      base58FromUint8Array: (bytes) => base58Encode(bytes),
      base64ToUint8Array: (value) =>
        new Uint8Array(Buffer.from(value, "base64")),
      base64FromUint8Array: (bytes) => Buffer.from(bytes).toString("base64"),
    },
  };
  return { sdk, sessions, sessionCount: () => next };
}

function setup(
  scripts: SessionScript[],
  options: {
    stored?: Record<string, unknown>;
    enabled?: boolean;
    buildCluster?: "devnet" | "mainnet" | null;
    challengeTimeoutMs?: number;
    loadSdk?: () => Promise<MobileWalletSdk>;
    waitForWalletHandBack?: () => Promise<void>;
  } = {},
) {
  const fake = createFakeSdk(scripts);
  const values = new Map<string, string>();
  if (options.stored) {
    values.set(
      TOKEN_KEY,
      JSON.stringify({
        v: 0,
        auth_token: "cached-token",
        authorized_chain: "solana:devnet",
        wallet_uri_base: WALLET_BASE,
        stored_at_ms: NOW - 1000,
        ...options.stored,
      }),
    );
  }
  const secureStore: MobileWalletSecureStore = {
    getItemAsync: vi.fn(async (key: string) => values.get(key) ?? null),
    setItemAsync: vi.fn(async (key: string, value: string) => {
      values.set(key, value);
    }),
    deleteItemAsync: vi.fn(async (key: string) => {
      values.delete(key);
    }),
  };
  const tokenStore = createMobileWalletTokenStore({
    loadSecureStore: async () => secureStore,
    now: () => NOW,
  });
  const report = vi.fn();
  const loadSdk = vi.fn(options.loadSdk ?? (async () => fake.sdk));
  const client = createMobileWalletPlatformClient({
    loadSdk,
    tokenStore,
    buildCluster:
      options.buildCluster === undefined ? "devnet" : options.buildCluster,
    isEnabled: () => options.enabled ?? true,
    report,
    challengeTimeoutMs: options.challengeTimeoutMs ?? 15_000,
    waitForWalletHandBack:
      options.waitForWalletHandBack ?? (async () => undefined),
  });
  const storedEntry = () => {
    const raw = values.get(TOKEN_KEY);
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
  };
  return { client, fake, values, secureStore, report, loadSdk, storedEntry };
}

const CONNECTION = {
  address: SIGNER_B58,
  addressBase64: SIGNER_B64,
  walletLabel: "Phantom",
  authToken: "token-A",
  authorizedChain: "solana:devnet",
  walletUriBase: WALLET_BASE,
} as const;

async function rejection(
  promise: Promise<unknown>,
): Promise<MobileWalletError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(MobileWalletError);
    return error as MobileWalletError;
  }
  throw new Error("expected a MobileWalletError");
}

describe("contract §4.6 fixture used by these specs", () => {
  it("reproduces the frozen byte length and sha256", () => {
    expect(MESSAGE.length).toBe(756);
    expect(createHash("sha256").update(MESSAGE).digest("hex")).toBe(
      "bfe513dd2f04a2b297170eaf366ef06710189d1a778e94230634979a4db7ac36",
    );
    expect(base58Encode(SIGNATURE)).toBe(SIGNATURE_B58);
  });
});

describe("Android MWA client: availability (fail closed)", () => {
  it("is available only when the Solana wallet mode is enabled", () => {
    expect(setup([]).client.isAvailable()).toBe(true);
    expect(setup([], { enabled: false }).client.isAvailable()).toBe(false);
    expect(setup([], { buildCluster: null }).client.isAvailable()).toBe(false);
    expect(setup([]).client.supportsMobileWallet).toBe(true);
  });

  it("never loads the package while the mode is hidden", async () => {
    const { client, loadSdk } = setup([], { enabled: false });
    const error = await rejection(client.connect(CTX));
    expect(error).toMatchObject({
      kind: "unavailable",
      copyKey: "unavailable",
    });
    expect(loadSdk).not.toHaveBeenCalled();
  });

  it("makes no MWA call when GET config siws_uri differs from the build identity", async () => {
    const { client, loadSdk, report } = setup([]);
    const error = await rejection(
      client.connect({ ...CTX, siwsUri: "https://app.gogocash.co" }),
    );
    expect(error.kind).toBe("unavailable");
    expect(loadSdk).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledOnce();
  });

  it("makes no MWA call when GET config cluster differs from the build cluster", async () => {
    const { client, loadSdk } = setup([]);
    const error = await rejection(
      client.connect({
        ...CTX,
        cluster: "mainnet",
        siwsUri: "https://app.gogocash.co",
      }),
    );
    expect(error.kind).toBe("unavailable");
    expect(loadSdk).not.toHaveBeenCalled();
  });

  it("refuses a user id that cannot scope the token key", async () => {
    const { client, loadSdk } = setup([]);
    const error = await rejection(
      client.connect({ ...CTX, userId: "jwt-sub:abc" }),
    );
    expect(error.kind).toBe("unavailable");
    expect(loadSdk).not.toHaveBeenCalled();
  });

  it("maps a package that fails to load (binary without the module) to unavailable", async () => {
    const { client, report } = setup([], {
      loadSdk: async () => {
        throw new Error(
          "TurboModuleRegistry.getEnforcing(...): 'SolanaMobileWalletAdapter' could not be found",
        );
      },
    });
    const error = await rejection(client.connect(CTX));
    expect(error).toMatchObject({ kind: "unavailable", report: true });
    expect(report).toHaveBeenCalledWith(error);
  });
});

describe("Android MWA client: Session A (connect)", () => {
  it("authorizes on solana:devnet with the staging identity and returns plain values", async () => {
    const { client, fake, storedEntry } = setup([
      { authorize: [{ result: authorization() }] },
    ]);
    const connection = await client.connect(CTX);

    expect(connection).toEqual(CONNECTION);
    expect(Object.getPrototypeOf(connection)).toBe(Object.prototype);
    expect(JSON.parse(JSON.stringify(connection))).toEqual(CONNECTION);
    expect(fake.sessions).toHaveLength(1);
    expect(fake.sessions[0]?.baseUri).toBeNull();
    expect(fake.sessions[0]?.rpc).toEqual([
      {
        method: "authorize",
        params: {
          identity: {
            name: "GoGoCash",
            uri: STAGING,
            icon: "android-chrome-192x192.png",
          },
          chain: "solana:devnet",
        },
      },
    ]);
    expect(storedEntry()).toEqual({
      v: 0,
      auth_token: "token-A",
      authorized_chain: "solana:devnet",
      wallet_uri_base: WALLET_BASE,
      stored_at_ms: NOW,
    });
  });

  it("passes the cached auth_token and the stored wallet_uri_base as baseUri", async () => {
    const { client, fake } = setup(
      [{ authorize: [{ result: authorization() }] }],
      { stored: {} },
    );
    await client.connect(CTX);
    expect(fake.sessions[0]?.baseUri).toBe(WALLET_BASE);
    expect(fake.sessions[0]?.rpc[0]?.params).toMatchObject({
      auth_token: "cached-token",
      chain: "solana:devnet",
    });
  });

  it("-1 with a cached token: clears it and runs one fresh Session A without a token", async () => {
    const { client, fake, storedEntry } = setup(
      [
        { authorize: [{ error: rawJsonRpc(-1) }] },
        { authorize: [{ result: authorization({ auth_token: "token-B" }) }] },
      ],
      { stored: {} },
    );
    const connection = await client.connect(CTX);
    expect(connection.authToken).toBe("token-B");
    expect(fake.sessions).toHaveLength(2);
    expect(fake.sessions[1]?.rpc[0]?.params).not.toHaveProperty("auth_token");
    expect(storedEntry()).toMatchObject({ auth_token: "token-B" });
  });

  // B0 device capture (#2993): MWA 2.3.0 keeps one associationResultCallback.
  // The first wallet activity's late RESULT_CANCELED rejected a back-to-back
  // retry as "Local association cancelled by user". The fresh Session A must
  // wait until the wallet has handed control back to the app.
  it("-1 with a cached token: starts the fresh Session A only after the wallet hands control back", async () => {
    let releaseHandBack: () => void = () => undefined;
    const waitForWalletHandBack = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseHandBack = resolve;
        }),
    );
    const { client, fake } = setup(
      [
        { authorize: [{ error: rawJsonRpc(-1) }] },
        { authorize: [{ result: authorization({ auth_token: "token-B" }) }] },
      ],
      { stored: {}, waitForWalletHandBack },
    );
    const pending = client.connect(CTX);
    await vi.waitFor(() =>
      expect(waitForWalletHandBack).toHaveBeenCalledTimes(1),
    );
    expect(fake.sessions).toHaveLength(1);
    releaseHandBack();
    const connection = await pending;
    expect(connection.authToken).toBe("token-B");
    expect(fake.sessions).toHaveLength(2);
  });

  it("-1 with a cached token: a failing hand-back wait still runs the fresh Session A", async () => {
    const { client, fake } = setup(
      [
        { authorize: [{ error: rawJsonRpc(-1) }] },
        { authorize: [{ result: authorization({ auth_token: "token-B" }) }] },
      ],
      {
        stored: {},
        waitForWalletHandBack: async () => {
          throw new Error("AppState unavailable");
        },
      },
    );
    const connection = await client.connect(CTX);
    expect(connection.authToken).toBe("token-B");
    expect(fake.sessions).toHaveLength(2);
  });

  it("waits for the hand-back only before the automatic fresh Session A", async () => {
    const waitForWalletHandBack = vi.fn(async () => undefined);
    const ok = setup([{ authorize: [{ result: authorization() }] }], {
      stored: {},
      waitForWalletHandBack,
    });
    await ok.client.connect(CTX);
    const declined = setup([{ authorize: [{ error: rawJsonRpc(-1) }] }], {
      waitForWalletHandBack,
    });
    await rejection(declined.client.connect(CTX));
    expect(waitForWalletHandBack).not.toHaveBeenCalled();
  });

  it("-1 without a cached token: declined, token cleared, no retry", async () => {
    const { client, fake, secureStore } = setup([
      { authorize: [{ error: rawJsonRpc(-1) }] },
    ]);
    const error = await rejection(client.connect(CTX));
    expect(error).toMatchObject({
      kind: "authorization_failed",
      copyKey: "declined",
      rawCode: -1,
    });
    expect(fake.sessions).toHaveLength(1);
    expect(secureStore.deleteItemAsync).toHaveBeenCalledWith(TOKEN_KEY);
  });

  it("-7 on solana:devnet: retries authorize once in the same session on solana:mainnet", async () => {
    const { client, fake, storedEntry } = setup([
      {
        authorize: [{ error: rawJsonRpc(-7) }, { result: authorization() }],
      },
    ]);
    const connection = await client.connect(CTX);
    expect(connection.authorizedChain).toBe("solana:mainnet");
    expect(fake.sessions).toHaveLength(1);
    expect(fake.sessions[0]?.rpc.map((call) => call.params.chain)).toEqual([
      "solana:devnet",
      "solana:mainnet",
    ]);
    expect(storedEntry()).toMatchObject({ authorized_chain: "solana:mainnet" });
  });

  it("-7 again on solana:mainnet: wallet-not-supported copy, no further retry", async () => {
    const { client, fake } = setup([
      {
        authorize: [{ error: rawJsonRpc(-7) }, { error: rawJsonRpc(-7) }],
      },
    ]);
    const error = await rejection(client.connect(CTX));
    expect(error).toMatchObject({
      kind: "chain_not_supported",
      copyKey: "wallet_not_supported",
    });
    expect(fake.sessions).toHaveLength(1);
    expect(fake.sessions[0]?.rpc).toHaveLength(2);
  });

  it("ERROR_WALLET_NOT_FOUND with a baseUri: retries once without it", async () => {
    const { client, fake } = setup(
      [
        { startError: nativeReject("ERROR_WALLET_NOT_FOUND") },
        { authorize: [{ result: authorization() }] },
      ],
      { stored: {} },
    );
    await client.connect(CTX);
    expect(fake.sessions.map((session) => session.baseUri)).toEqual([
      WALLET_BASE,
      null,
    ]);
  });

  it("ERROR_WALLET_NOT_FOUND without a baseUri: install-a-wallet copy", async () => {
    const { client, fake } = setup([
      { startError: nativeReject("ERROR_WALLET_NOT_FOUND") },
    ]);
    const error = await rejection(client.connect(CTX));
    expect(error).toMatchObject({
      kind: "wallet_not_found",
      copyKey: "install_wallet",
    });
    expect(fake.sessions).toHaveLength(1);
  });

  it("'Use a different wallet': deletes the token, then no token and no baseUri", async () => {
    const { client, fake, secureStore } = setup(
      [{ authorize: [{ result: authorization() }] }],
      { stored: {} },
    );
    await client.connect(CTX, { useDifferentWallet: true });
    expect(secureStore.deleteItemAsync).toHaveBeenCalledWith(TOKEN_KEY);
    expect(fake.sessions[0]?.baseUri).toBeNull();
    expect(fake.sessions[0]?.rpc[0]?.params).not.toHaveProperty("auth_token");
  });

  it("'Failed to end session' after authorize: uses the captured result", async () => {
    const { client } = setup([
      {
        authorize: [{ result: authorization() }],
        endSessionError: nativeReject("Failed to end session"),
      },
    ]);
    await expect(client.connect(CTX)).resolves.toEqual(CONNECTION);
  });

  it("association cancelled: cancelled copy and the cached token is kept", async () => {
    const { client, values } = setup(
      [
        {
          startError: nativeReject(
            "Session not established: Local association cancelled by user",
          ),
        },
      ],
      { stored: {} },
    );
    const error = await rejection(client.connect(CTX));
    expect(error.copyKey).toBe("cancelled");
    expect(values.has(TOKEN_KEY)).toBe(true);
  });

  it("an authorize result without an account is an invalid wallet response", async () => {
    const { client, report } = setup([
      { authorize: [{ result: authorization({ accounts: [] }) }] },
    ]);
    const error = await rejection(client.connect(CTX));
    expect(error).toMatchObject({ kind: "invalid_response", report: true });
    expect(report).toHaveBeenCalledWith(error);
  });

  it("refuses a second wallet session while one is open", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fake = createFakeSdk([{ authorize: [{ result: authorization() }] }]);
    const slowSdk: MobileWalletSdk = {
      ...fake.sdk,
      protocol: {
        transact: async (callback, config) => {
          await gate;
          return fake.sdk.protocol.transact(callback, config);
        },
      },
    };
    const { client } = setup([], { loadSdk: async () => slowSdk });
    const first = client.connect(CTX);
    const error = await rejection(client.connect(CTX));
    expect(error.kind).toBe("busy");
    release();
    await expect(first).resolves.toEqual(CONNECTION);
  });
});

describe("Android MWA client: Session B (signConsent)", () => {
  it("silently re-authorizes with the token, signs the exact bytes and splits shape A", async () => {
    const { client, fake } = setup([
      {
        authorize: [{ result: authorization({ auth_token: "token-A2" }) }],
        signMessages: { result: { signed_payloads: [SHAPE_A] } },
      },
    ]);
    const signed = await client.signConsent(CTX, {
      connection: CONNECTION,
      message: MESSAGE_B64,
    });

    expect(signed).toEqual({
      address: SIGNER_B58,
      signedMessage: MESSAGE_B64,
      signature: SIGNATURE_B58,
      connection: { ...CONNECTION, authToken: "token-A2" },
    });
    expect(fake.sessions).toHaveLength(1);
    expect(fake.sessions[0]?.baseUri).toBe(WALLET_BASE);
    expect(fake.sessions[0]?.rpc).toEqual([
      {
        method: "authorize",
        params: {
          identity: {
            name: "GoGoCash",
            uri: STAGING,
            icon: "android-chrome-192x192.png",
          },
          chain: "solana:devnet",
          auth_token: "token-A",
        },
      },
      {
        method: "sign_messages",
        params: { addresses: [SIGNER_B64], payloads: [MESSAGE_B64] },
      },
    ]);
  });

  it("stores the token returned by the silent authorize", async () => {
    const { client, storedEntry } = setup([
      {
        authorize: [{ result: authorization({ auth_token: "token-A2" }) }],
        signMessages: { result: { signed_payloads: [SHAPE_A] } },
      },
    ]);
    await client.signConsent(CTX, {
      connection: CONNECTION,
      message: MESSAGE_B64,
    });
    expect(storedEntry()).toMatchObject({ auth_token: "token-A2" });
  });

  it("accepts signature-only payloads (shape B) with an empty signed_message", async () => {
    const { client } = setup([
      {
        authorize: [{ result: authorization() }],
        signMessages: { result: { signed_payloads: [SHAPE_B] } },
      },
    ]);
    const signed = await client.signConsent(CTX, {
      connection: CONNECTION,
      message: MESSAGE_B64,
    });
    expect(signed.signedMessage).toBe("");
    expect(signed.signature).toBe(SIGNATURE_B58);
  });

  it("refuses a payload whose prefix is not the message (wallet altered it)", async () => {
    const altered = Buffer.from(MESSAGE);
    altered[altered.length - 1] = 0x39;
    const { client, report } = setup([
      {
        authorize: [{ result: authorization() }],
        signMessages: {
          result: {
            signed_payloads: [
              Buffer.concat([altered, SIGNATURE]).toString("base64"),
            ],
          },
        },
      },
    ]);
    const error = await rejection(
      client.signConsent(CTX, { connection: CONNECTION, message: MESSAGE_B64 }),
    );
    expect(error).toMatchObject({ kind: "message_altered", report: true });
    expect(report).toHaveBeenCalledWith(error);
  });

  it("refuses a signed payload shorter than 64 bytes", async () => {
    const { client } = setup([
      {
        authorize: [{ result: authorization() }],
        signMessages: {
          result: { signed_payloads: [Buffer.alloc(63).toString("base64")] },
        },
      },
    ]);
    const error = await rejection(
      client.signConsent(CTX, { connection: CONNECTION, message: MESSAGE_B64 }),
    );
    expect(error.kind).toBe("invalid_response");
  });

  it("aborts before signing when the wallet returns a different first account", async () => {
    const { client, fake, secureStore } = setup(
      [
        {
          authorize: [
            {
              result: authorization({ accounts: [{ address: OTHER_B64 }] }),
            },
          ],
        },
      ],
      { stored: {} },
    );
    const error = await rejection(
      client.signConsent(CTX, { connection: CONNECTION, message: MESSAGE_B64 }),
    );
    expect(error).toMatchObject({
      kind: "address_changed",
      copyKey: "address_changed",
    });
    expect(fake.sessions[0]?.rpc.map((call) => call.method)).toEqual([
      "authorize",
    ]);
    expect(secureStore.deleteItemAsync).toHaveBeenCalledWith(TOKEN_KEY);
  });

  it.each([
    [
      "line 2 is another address",
      MESSAGE_TEXT.replace(SIGNER_B58, "11111111111111111111111111111111"),
    ],
    ["a CR byte", MESSAGE_TEXT.replace("\n", "\r\n")],
    ["a TAB byte", MESSAGE_TEXT.replace("Version: 1", "Version:\t1")],
    ["a byte >= 0x80", MESSAGE_TEXT.replace("USDC", "USDÇ")],
    ["more than 1024 bytes", `${MESSAGE_TEXT}${"x".repeat(1024 - 755)}`],
  ])(
    "refuses a challenge message with %s before opening the wallet",
    async (_label, text) => {
      const { client, fake, report } = setup([]);
      const error = await rejection(
        client.signConsent(CTX, {
          connection: CONNECTION,
          message: Buffer.from(text, "latin1").toString("base64"),
        }),
      );
      expect(error).toMatchObject({ kind: "invalid_message", report: true });
      expect(fake.sessionCount()).toBe(0);
      expect(report).toHaveBeenCalledWith(error);
    },
  );

  it("-1 at the silent authorize: marks the wallet single-session, clears the token, no auto retry", async () => {
    const { client, fake, secureStore } = setup(
      [{ authorize: [{ error: rawJsonRpc(-1) }] }],
      { stored: {} },
    );
    expect(client.requiresSingleSession(CONNECTION)).toBe(false);
    const error = await rejection(
      client.signConsent(CTX, { connection: CONNECTION, message: MESSAGE_B64 }),
    );
    expect(error).toMatchObject({
      kind: "single_session_required",
      copyKey: "tap_again",
      rawCode: -1,
    });
    expect(fake.sessions).toHaveLength(1);
    expect(secureStore.deleteItemAsync).toHaveBeenCalledWith(TOKEN_KEY);
    expect(client.requiresSingleSession(CONNECTION)).toBe(true);
    expect(
      client.requiresSingleSession({ ...CONNECTION, walletUriBase: null }),
    ).toBe(false);
  });

  it("refuses the two-session flow for a wallet already marked single-session", async () => {
    const { client, loadSdk } = setup([
      { authorize: [{ error: rawJsonRpc(-1) }] },
    ]);
    await rejection(
      client.signConsent(CTX, { connection: CONNECTION, message: MESSAGE_B64 }),
    );
    loadSdk.mockClear();
    const error = await rejection(
      client.signConsent(CTX, { connection: CONNECTION, message: MESSAGE_B64 }),
    );
    expect(error.kind).toBe("single_session_required");
    expect(loadSdk).not.toHaveBeenCalled();
  });

  it("-3 member declined to sign: keeps the token, not-signed copy", async () => {
    const { client, values } = setup(
      [
        {
          authorize: [{ result: authorization() }],
          signMessages: { error: rawJsonRpc(-3) },
        },
      ],
      { stored: {} },
    );
    const error = await rejection(
      client.signConsent(CTX, { connection: CONNECTION, message: MESSAGE_B64 }),
    );
    expect(error).toMatchObject({ kind: "not_signed", copyKey: "not_signed" });
    expect(values.has(TOKEN_KEY)).toBe(true);
  });

  it("-1 from sign_messages after the silent authorize (B0 E1): clears the token, asks to connect again, not single-session", async () => {
    const { client, values, secureStore } = setup(
      [
        {
          authorize: [{ result: authorization() }],
          signMessages: { error: rawJsonRpc(-1) },
        },
      ],
      { stored: {} },
    );
    const error = await rejection(
      client.signConsent(CTX, { connection: CONNECTION, message: MESSAGE_B64 }),
    );
    expect(error).toMatchObject({
      kind: "authorization_failed",
      copyKey: "reconnect",
      rawCode: -1,
      report: false,
    });
    expect(secureStore.deleteItemAsync).toHaveBeenCalledWith(TOKEN_KEY);
    expect(values.has(TOKEN_KEY)).toBe(false);
    expect(client.requiresSingleSession(CONNECTION)).toBe(false);
  });

  it("'Failed to end session' after signing: uses the captured signature", async () => {
    const { client } = setup([
      {
        authorize: [{ result: authorization() }],
        signMessages: { result: { signed_payloads: [SHAPE_A] } },
        endSessionError: nativeReject("Failed to end session"),
      },
    ]);
    const signed = await client.signConsent(CTX, {
      connection: CONNECTION,
      message: MESSAGE_B64,
    });
    expect(signed.signature).toBe(SIGNATURE_B58);
  });

  it("'Failed to end session' before any result: generic copy", async () => {
    const { client } = setup([
      {
        authorize: [{ error: rawJsonRpc(-3) }],
        endSessionError: nativeReject("Failed to end session"),
      },
    ]);
    const error = await rejection(
      client.signConsent(CTX, { connection: CONNECTION, message: MESSAGE_B64 }),
    );
    expect(error).toMatchObject({
      kind: "end_session_failed",
      copyKey: "generic",
    });
  });

  it("a response timeout maps to timeout copy (the app requests a new challenge)", async () => {
    const { client } = setup([
      {
        authorize: [{ result: authorization() }],
        signMessages: { error: nativeReject("Timed out waiting for response") },
      },
    ]);
    const error = await rejection(
      client.signConsent(CTX, { connection: CONNECTION, message: MESSAGE_B64 }),
    );
    expect(error).toMatchObject({
      kind: "response_timeout",
      copyKey: "timeout",
    });
  });
});

describe("Android MWA client: single-session fallback (§10.4)", () => {
  async function markSingleSession(client: ReturnType<typeof setup>["client"]) {
    await rejection(
      client.signConsent(CTX, { connection: CONNECTION, message: MESSAGE_B64 }),
    );
  }

  it("authorize, POST challenge inside the session, then signMessages, in one session", async () => {
    const { client, fake } = setup([
      { authorize: [{ error: rawJsonRpc(-1) }] },
      {
        authorize: [{ result: authorization({ auth_token: "token-C" }) }],
        signMessages: { result: { signed_payloads: [SHAPE_A] } },
      },
    ]);
    await markSingleSession(client);
    const requestChallenge = vi.fn(async (address: string) => {
      fake.sessions[1]?.openWhileChallenge.push(fake.sessions[1].isOpen());
      return {
        message: MESSAGE_B64,
        challengeId: "cddbbad6db231771bc0060be",
        address,
      };
    });

    const result = await client.signConsentSingleSession(CTX, {
      connection: CONNECTION,
      requestChallenge,
    });

    expect(requestChallenge).toHaveBeenCalledWith(
      SIGNER_B58,
      expect.any(AbortSignal),
    );
    expect(fake.sessions[1]?.openWhileChallenge).toEqual([true]);
    expect(fake.sessions[1]?.rpc.map((call) => call.method)).toEqual([
      "authorize",
      "sign_messages",
    ]);
    expect(fake.sessions[1]?.rpc[0]?.params).not.toHaveProperty("auth_token");
    expect(result.challenge).toMatchObject({
      challengeId: "cddbbad6db231771bc0060be",
    });
    expect(result.signature).toEqual({
      address: SIGNER_B58,
      signedMessage: MESSAGE_B64,
      signature: SIGNATURE_B58,
      connection: { ...CONNECTION, authToken: "token-C" },
    });
  });

  it("aborts without creating a challenge when the wallet returns another address", async () => {
    const { client } = setup([
      {
        authorize: [
          { result: authorization({ accounts: [{ address: OTHER_B64 }] }) },
        ],
      },
    ]);
    const requestChallenge = vi.fn();
    const error = await rejection(
      client.signConsentSingleSession(CTX, {
        connection: CONNECTION,
        requestChallenge,
      }),
    );
    expect(error.kind).toBe("address_changed");
    expect(requestChallenge).not.toHaveBeenCalled();
  });

  it("gives the challenge request a bounded time inside the session, then never signs", async () => {
    const { client, fake } = setup(
      [{ authorize: [{ result: authorization() }] }],
      { challengeTimeoutMs: 20 },
    );
    let aborted = false;
    const requestChallenge = vi.fn(
      (_address: string, signal: AbortSignal) =>
        new Promise<{ message: string }>(() => {
          signal.addEventListener("abort", () => {
            aborted = true;
          });
        }),
    );
    const error = await rejection(
      client.signConsentSingleSession(CTX, {
        connection: CONNECTION,
        requestChallenge,
      }),
    );
    expect(error).toMatchObject({
      kind: "challenge_timeout",
      copyKey: "timeout",
    });
    expect(aborted).toBe(true);
    expect(fake.sessions[0]?.rpc.map((call) => call.method)).toEqual([
      "authorize",
    ]);
  });

  it("re-throws a failed challenge request after the session ends, without signing", async () => {
    const { client, fake } = setup([
      { authorize: [{ result: authorization() }] },
    ]);
    const apiError = Object.assign(new Error("rate limited"), {
      code: "SOLANA_RATE_LIMITED",
    });
    await expect(
      client.signConsentSingleSession(CTX, {
        connection: CONNECTION,
        requestChallenge: async () => {
          throw apiError;
        },
      }),
    ).rejects.toBe(apiError);
    expect(fake.sessions[0]?.rpc.map((call) => call.method)).toEqual([
      "authorize",
    ]);
    expect(fake.sessions[0]?.isOpen()).toBe(false);
  });

  it("validates the challenge message inside the session before signing", async () => {
    const { client, fake } = setup([
      { authorize: [{ result: authorization() }] },
    ]);
    const error = await rejection(
      client.signConsentSingleSession(CTX, {
        connection: CONNECTION,
        requestChallenge: async () => ({
          message: Buffer.from(MESSAGE_TEXT.replace("\n", "\r\n")).toString(
            "base64",
          ),
        }),
      }),
    );
    expect(error.kind).toBe("invalid_message");
    expect(fake.sessions[0]?.rpc.map((call) => call.method)).toEqual([
      "authorize",
    ]);
  });

  it("-1 from sign_messages after the fresh authorize: reported generic failure, token cleared, never asks to reconnect", async () => {
    const { client, values, report } = setup(
      [
        {
          authorize: [{ result: authorization() }],
          signMessages: { error: rawJsonRpc(-1) },
        },
      ],
      { stored: {} },
    );
    const error = await rejection(
      client.signConsentSingleSession(CTX, {
        connection: CONNECTION,
        requestChallenge: async (address: string) => ({
          message: MESSAGE_B64,
          address,
        }),
      }),
    );
    expect(error).toMatchObject({
      kind: "authorization_failed",
      copyKey: "generic",
      rawCode: -1,
      report: true,
    });
    expect(report).toHaveBeenCalledWith(error);
    expect(values.has(TOKEN_KEY)).toBe(false);
    expect(client.requiresSingleSession(CONNECTION)).toBe(false);
  });
});

describe("Android MWA client: never keeps or serializes the wallet Proxy (§10.7)", () => {
  it("the fake Proxy really throws when serialized (guards the guard)", () => {
    const fake = createFakeSdk([{ authorize: [{ result: authorization() }] }]);
    return fake.sdk.protocol.transact(async (wallet) => {
      expect(() => JSON.stringify(wallet)).toThrow(/to_j_s_o_n/);
      expect(() => String(wallet)).toThrow(/inspected/);
      return null;
    });
  });

  it("returns plain data, sends only authorize and sign_messages, and never touches a closed session", async () => {
    const { client, fake, report } = setup([
      { authorize: [{ result: authorization() }] },
      {
        authorize: [{ result: authorization() }],
        signMessages: { result: { signed_payloads: [SHAPE_A] } },
      },
    ]);
    const connection = await client.connect(CTX);
    const signed = await client.signConsent(CTX, {
      connection,
      message: MESSAGE_B64,
    });

    expect(() => JSON.stringify({ connection, signed })).not.toThrow();
    expect(structuredClone({ connection, signed })).toEqual({
      connection,
      signed,
    });
    for (const session of fake.sessions) {
      expect(session.isOpen()).toBe(false);
      expect(session.lateAccess).toEqual([]);
      for (const call of session.rpc) {
        expect(["authorize", "sign_messages"]).toContain(call.method);
      }
    }
    expect(report).not.toHaveBeenCalled();
  });

  it("reported errors carry only the classification, never the raw error or the wallet", async () => {
    const { client, report } = setup([
      { authorize: [{ error: rawJsonRpc(-2) }] },
    ]);
    await rejection(client.connect(CTX));
    const reported = report.mock.calls[0]?.[0] as MobileWalletError;
    expect(reported).toBeInstanceOf(MobileWalletError);
    expect(reported).toMatchObject({ kind: "invalid_payloads", rawCode: -2 });
    expect(reported.cause).toBeUndefined();
    expect(() => JSON.stringify(reported)).not.toThrow();
  });
});
