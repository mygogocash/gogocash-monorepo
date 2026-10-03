import {
  classifyMobileWalletError,
  readMobileWalletRawCode,
} from "./mobileWallet.errors";
import {
  isMobileWalletUserId,
  type MobileWalletTokenStore,
  type StoredMobileWalletAuth,
} from "./mobileWallet.tokenStore";
import {
  MobileWalletError,
  type MobileWalletChain,
  type MobileWalletChallenge,
  type MobileWalletCluster,
  type MobileWalletConnection,
  type MobileWalletConsentSignature,
  type MobileWalletContext,
  type MobileWalletCopyKey,
  type MobileWalletErrorKind,
  type MobileWalletPlatformClient,
} from "./mobileWallet.types";

/**
 * Platform-neutral MWA client (contract v0 §10). The Android file injects the
 * lazily imported package; tests inject a fake. The wallet object handed to a
 * session callback is a Proxy whose every property read sends an RPC, so it
 * is used only inside that callback and only through `authorize` and
 * `signMessages`; callbacks return plain values copied out of the results.
 */

export type MobileWalletIdentity = Readonly<{
  name: string;
  uri: string;
  icon: string;
}>;

/** The two MWA methods this client calls. */
export type MobileWalletSession = {
  authorize(params: {
    identity: MobileWalletIdentity;
    chain: MobileWalletChain;
    auth_token?: string;
  }): Promise<unknown>;
  signMessages(params: {
    addresses: string[];
    payloads: string[];
  }): Promise<unknown>;
};

export type MobileWalletProtocol = {
  transact<T>(
    callback: (wallet: MobileWalletSession) => Promise<T>,
    config?: { baseUri?: string },
  ): Promise<T>;
};

/** MWA `/encoding` helpers (§10.5); the app imports no other codec. */
export type MobileWalletEncoding = {
  base64ToBase58(value: string): string;
  base58FromUint8Array(bytes: Uint8Array): string;
  base64ToUint8Array(value: string): Uint8Array;
  base64FromUint8Array(bytes: Uint8Array): string;
};

export type MobileWalletSdk = {
  protocol: MobileWalletProtocol;
  encoding: MobileWalletEncoding;
};

export type LoadMobileWalletSdk = () => Promise<MobileWalletSdk>;

export type NativeMobileWalletClientOptions = {
  loadSdk: LoadMobileWalletSdk;
  tokenStore: MobileWalletTokenStore;
  /** EXPO_PUBLIC_SOLANA_CLUSTER of this build; null keeps MWA off. */
  buildCluster: MobileWalletCluster | null;
  /** getSolanaWalletMode() === "enabled". */
  isEnabled: () => boolean;
  /** Receives only errors whose row says report; best effort. */
  report: (error: MobileWalletError) => void;
  /** §10.4: POST challenge inside the fallback session. Default 15 s. */
  challengeTimeoutMs?: number;
  /**
   * Resolves once the wallet activity of the session that just ended has
   * handed control back to the app. MWA 2.3.0 keeps a single association
   * result callback, so that activity's late RESULT_CANCELED otherwise
   * rejects a back-to-back session as "Local association cancelled by user"
   * (B0 device capture, #2993). Awaited only before the automatic fresh
   * Session A of §10.6 (a); best effort, a rejection is ignored.
   */
  waitForWalletHandBack?: () => Promise<void>;
};

export const MOBILE_WALLET_IDENTITY_ICON = "android-chrome-192x192.png";

const IDENTITY_URI: Record<MobileWalletCluster, string> = {
  devnet: "https://app-staging.gogocash.co",
  mainnet: "https://app.gogocash.co",
};

const CHAIN: Record<MobileWalletCluster, MobileWalletChain> = {
  devnet: "solana:devnet",
  mainnet: "solana:mainnet",
};

const MAX_CONSENT_MESSAGE_BYTES = 1024;
const SIGNATURE_BYTES = 64;
const ADDRESS_BYTES = 32;
const WALLET_LABEL_MAX = 64;
const DEFAULT_CHALLENGE_TIMEOUT_MS = 15_000;
const CHALLENGE_TIMED_OUT = Symbol("challenge_timed_out");

/** §10.1: the identity follows the build channel's cluster, never GET config. */
export function mobileWalletIdentity(
  cluster: MobileWalletCluster,
): MobileWalletIdentity {
  return {
    name: "GoGoCash",
    uri: IDENTITY_URI[cluster],
    icon: MOBILE_WALLET_IDENTITY_ICON,
  };
}

/**
 * §10.3 app checks before signing: printable ASCII (0x20-0x7E or LF), at most
 * 1024 bytes, and line 2 is the member's base58 address.
 */
export function isAcceptableConsentMessage(
  bytes: Uint8Array,
  addressBase58: string,
): boolean {
  if (bytes.length === 0 || bytes.length > MAX_CONSENT_MESSAGE_BYTES) {
    return false;
  }
  let text = "";
  for (const byte of bytes) {
    if (byte !== 0x0a && (byte < 0x20 || byte > 0x7e)) return false;
    text += String.fromCharCode(byte);
  }
  return text.split("\n")[1] === addressBase58;
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

type PlainAuthorization = Readonly<{
  addressBase64: string;
  walletLabel: string | null;
  authToken: string;
  authorizedChain: MobileWalletChain;
  walletUriBase: string | null;
}>;

/** Copy strings out of an authorize result; never keep the result itself. */
function copyAuthorization(
  result: unknown,
  chain: MobileWalletChain,
): PlainAuthorization | null {
  if (!result || typeof result !== "object") return null;
  const {
    accounts,
    auth_token: authToken,
    wallet_uri_base: walletUriBase,
  } = result as {
    accounts?: unknown;
    auth_token?: unknown;
    wallet_uri_base?: unknown;
  };
  const first: unknown = Array.isArray(accounts) ? accounts[0] : undefined;
  const { address, label } =
    first && typeof first === "object"
      ? (first as { address?: unknown; label?: unknown })
      : { address: undefined, label: undefined };
  if (
    typeof address !== "string" ||
    address.length === 0 ||
    typeof authToken !== "string" ||
    authToken.length === 0
  ) {
    return null;
  }
  return {
    addressBase64: address,
    walletLabel:
      typeof label === "string" && label.length > 0
        ? label.slice(0, WALLET_LABEL_MAX)
        : null,
    authToken,
    authorizedChain: chain,
    walletUriBase:
      typeof walletUriBase === "string" && walletUriBase.startsWith("https://")
        ? walletUriBase
        : null,
  };
}

function firstSignedPayload(result: unknown): string | null {
  if (!result || typeof result !== "object") return null;
  const payloads = (result as { signed_payloads?: unknown }).signed_payloads;
  const first: unknown = Array.isArray(payloads) ? payloads[0] : undefined;
  return typeof first === "string" && first.length > 0 ? first : null;
}

/**
 * One wallet session. The callback's result is captured before `transact`
 * settles, so a rejected native endSession ('Failed to end session') still
 * yields it (§10.8).
 */
async function runSession<T>(
  sdk: MobileWalletSdk,
  baseUri: string | null,
  work: (wallet: MobileWalletSession) => Promise<T>,
): Promise<T> {
  const capture: { done: boolean; value?: T } = { done: false };
  try {
    return await sdk.protocol.transact(
      async (wallet) => {
        const value = await work(wallet);
        capture.value = value;
        capture.done = true;
        return value;
      },
      baseUri ? { baseUri } : undefined,
    );
  } catch (error) {
    if (
      capture.done &&
      readMobileWalletRawCode(error) === "Failed to end session"
    ) {
      return capture.value as T;
    }
    throw error;
  }
}

function requestChallengeWithin<T>(
  request: (address: string, signal: AbortSignal) => Promise<T>,
  address: string,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(CHALLENGE_TIMED_OUT);
    }, timeoutMs);
  });
  return Promise.race([
    Promise.resolve().then(() => request(address, controller.signal)),
    timeout,
  ]).finally(() => clearTimeout(timer));
}

/**
 * The SecureStore cache only saves a wallet prompt; a failed read, write or
 * delete must never block the member, and the next successful authorize
 * overwrites the entry anyway.
 */
async function ignoreCacheFailure(work: Promise<unknown>): Promise<void> {
  try {
    await work;
  } catch {
    // Cache miss semantics, see above.
  }
}

type SigningOutcome<TChallenge> =
  | { kind: "invalid_response" }
  | { kind: "address_changed" }
  | { kind: "invalid_message" }
  | { kind: "challenge_failed"; error: unknown }
  | {
      kind: "signed";
      auth: PlainAuthorization;
      signedPayload: string | null;
      messageBytes: Uint8Array;
      challenge: TChallenge | null;
    };

export function createNativeMobileWalletClient(
  options: NativeMobileWalletClientOptions,
): MobileWalletPlatformClient {
  const { tokenStore } = options;
  const challengeTimeoutMs =
    options.challengeTimeoutMs ?? DEFAULT_CHALLENGE_TIMEOUT_MS;
  /** §10.4: wallets that refused silent re-authorize, this process only. */
  const singleSessionWallets = new Set<string>();
  let sdkPromise: Promise<MobileWalletSdk> | null = null;
  let busy = false;

  const fail = (
    kind: MobileWalletErrorKind,
    copyKey: MobileWalletCopyKey,
    report: boolean,
    rawCode: number | string | null = null,
  ): MobileWalletError => {
    const error = new MobileWalletError(kind, copyKey, report, rawCode);
    if (report) {
      try {
        options.report(error);
      } catch {
        // Telemetry is best effort and must not change the member's outcome.
      }
    }
    return error;
  };

  const fromWalletError = (error: unknown): MobileWalletError => {
    const row = classifyMobileWalletError(error);
    return fail(
      row.kind,
      row.copyKey,
      row.report,
      readMobileWalletRawCode(error),
    );
  };

  const singleSessionKey = (connection: MobileWalletConnection) =>
    connection.walletUriBase ?? "unknown";

  /** §10.1 fail closed: no MWA call unless build, config and user agree. */
  const preflight = (context: MobileWalletContext) => {
    const cluster = options.buildCluster;
    if (!options.isEnabled() || !cluster) {
      throw fail("unavailable", "unavailable", false);
    }
    const identity = mobileWalletIdentity(cluster);
    if (
      context.cluster !== cluster ||
      context.siwsUri !== identity.uri ||
      !isMobileWalletUserId(context.userId)
    ) {
      throw fail("unavailable", "unavailable", true);
    }
    return { cluster, identity, chain: CHAIN[cluster] };
  };

  const loadSdk = async (): Promise<MobileWalletSdk> => {
    sdkPromise ??= options.loadSdk();
    try {
      return await sdkPromise;
    } catch {
      // A binary without the native module (or iOS/web misrouting) lands
      // here; the next attempt may load again.
      sdkPromise = null;
      throw fail("unavailable", "unavailable", true);
    }
  };

  const exclusive = <T>(work: () => Promise<T>): Promise<T> => {
    if (busy) return Promise.reject(fail("busy", "generic", false));
    busy = true;
    return work().finally(() => {
      busy = false;
    });
  };

  const decodeMessage = (
    sdk: MobileWalletSdk,
    message: string,
    addressBase58: string,
  ): Uint8Array | null => {
    let bytes: Uint8Array;
    try {
      bytes = sdk.encoding.base64ToUint8Array(message);
    } catch {
      return null;
    }
    return isAcceptableConsentMessage(bytes, addressBase58) ? bytes : null;
  };

  const sameAddress = (sdk: MobileWalletSdk, left: string, right: string) => {
    try {
      return bytesEqual(
        sdk.encoding.base64ToUint8Array(left),
        sdk.encoding.base64ToUint8Array(right),
      );
    } catch {
      return false;
    }
  };

  const readCachedAuth = async (
    userId: string,
    cluster: MobileWalletCluster,
  ): Promise<StoredMobileWalletAuth | null> => {
    try {
      return await tokenStore.read(userId, cluster);
    } catch {
      // Unreadable cache: authorize without a token (one more prompt).
      return null;
    }
  };

  const storeAuth = (
    userId: string,
    cluster: MobileWalletCluster,
    auth: PlainAuthorization,
  ) =>
    ignoreCacheFailure(
      tokenStore.write(userId, cluster, {
        authToken: auth.authToken,
        authorizedChain: auth.authorizedChain,
        walletUriBase: auth.walletUriBase,
      }),
    );

  /** Session A. */
  const connectOnce = async (
    context: MobileWalletContext,
    useDifferentWallet: boolean,
  ): Promise<MobileWalletConnection> => {
    const { cluster, identity, chain } = preflight(context);
    let cached: StoredMobileWalletAuth | null = null;
    if (useDifferentWallet) {
      await ignoreCacheFailure(tokenStore.clear(context.userId, cluster));
    } else {
      cached = await readCachedAuth(context.userId, cluster);
    }
    const sdk = await loadSdk();
    let authToken = cached?.authToken;
    let baseUri = cached?.walletUriBase ?? null;
    let retriedWithoutToken = false;
    let retriedWithoutBaseUri = false;

    for (;;) {
      try {
        const auth = await runSession(sdk, baseUri, async (wallet) => {
          const paramsFor = (target: MobileWalletChain) => ({
            identity: { ...identity },
            chain: target,
            ...(authToken ? { auth_token: authToken } : {}),
          });
          try {
            return copyAuthorization(
              await wallet.authorize(paramsFor(chain)),
              chain,
            );
          } catch (error) {
            // §10.2: -7 on devnet retries once, same session, on mainnet. The
            // member signs only a message, never a transaction.
            if (
              chain !== "solana:devnet" ||
              readMobileWalletRawCode(error) !== -7
            ) {
              throw error;
            }
            return copyAuthorization(
              await wallet.authorize(paramsFor("solana:mainnet")),
              "solana:mainnet",
            );
          }
        });
        if (!auth) throw fail("invalid_response", "generic", true);
        let address: string;
        try {
          if (
            sdk.encoding.base64ToUint8Array(auth.addressBase64).length !==
            ADDRESS_BYTES
          ) {
            throw new Error("address is not 32 bytes");
          }
          address = sdk.encoding.base64ToBase58(auth.addressBase64);
        } catch {
          throw fail("invalid_response", "generic", true);
        }
        await storeAuth(context.userId, cluster, auth);
        return {
          address,
          addressBase64: auth.addressBase64,
          walletLabel: auth.walletLabel,
          authToken: auth.authToken,
          authorizedChain: auth.authorizedChain,
          walletUriBase: auth.walletUriBase,
        };
      } catch (error) {
        if (error instanceof MobileWalletError) throw error;
        const code = readMobileWalletRawCode(error);
        if (
          code === "ERROR_WALLET_NOT_FOUND" &&
          baseUri &&
          !retriedWithoutBaseUri
        ) {
          retriedWithoutBaseUri = true;
          baseUri = null;
          continue;
        }
        if (code === -1) {
          // §10.6 (a): clear; one fresh Session A when the token was cached.
          await ignoreCacheFailure(tokenStore.clear(context.userId, cluster));
          if (authToken && !retriedWithoutToken) {
            retriedWithoutToken = true;
            authToken = undefined;
            try {
              await options.waitForWalletHandBack?.();
            } catch {
              // Best effort: at worst the retry meets the stale result.
            }
            continue;
          }
        }
        throw fromWalletError(error);
      }
    }
  };

  /** Shared tail of Session B and the fallback: split, check, encode. */
  const finishSigning = async (
    context: MobileWalletContext,
    cluster: MobileWalletCluster,
    sdk: MobileWalletSdk,
    connection: MobileWalletConnection,
    auth: PlainAuthorization,
    signedPayload: string | null,
    messageBytes: Uint8Array,
  ): Promise<MobileWalletConsentSignature> => {
    await storeAuth(context.userId, cluster, auth);
    let payload: Uint8Array;
    try {
      payload = sdk.encoding.base64ToUint8Array(signedPayload ?? "");
    } catch {
      throw fail("invalid_response", "generic", true);
    }
    if (payload.length < SIGNATURE_BYTES) {
      throw fail("invalid_response", "generic", true);
    }
    const signature = payload.slice(payload.length - SIGNATURE_BYTES);
    const prefix = payload.slice(0, payload.length - SIGNATURE_BYTES);
    // §4.8: MWA returns message ‖ signature or the signature alone. Any other
    // prefix means the wallet altered the message: never submit it.
    if (prefix.length > 0 && !bytesEqual(prefix, messageBytes)) {
      throw fail("message_altered", "generic", true);
    }
    return {
      address: connection.address,
      signedMessage:
        prefix.length > 0 ? sdk.encoding.base64FromUint8Array(prefix) : "",
      signature: sdk.encoding.base58FromUint8Array(signature),
      connection: {
        ...connection,
        authToken: auth.authToken,
        walletUriBase: auth.walletUriBase ?? connection.walletUriBase,
      },
    };
  };

  const settleOutcome = async <TChallenge>(
    context: MobileWalletContext,
    cluster: MobileWalletCluster,
    sdk: MobileWalletSdk,
    connection: MobileWalletConnection,
    outcome: SigningOutcome<TChallenge>,
  ): Promise<{
    signature: MobileWalletConsentSignature;
    challenge: TChallenge | null;
  }> => {
    switch (outcome.kind) {
      case "invalid_response":
        throw fail("invalid_response", "generic", true);
      case "address_changed":
        // §10.3: abort without signing, clear the token, restart Session A.
        await ignoreCacheFailure(tokenStore.clear(context.userId, cluster));
        throw fail("address_changed", "address_changed", false);
      case "invalid_message":
        throw fail("invalid_message", "generic", true);
      case "challenge_failed":
        if (outcome.error === CHALLENGE_TIMED_OUT) {
          throw fail("challenge_timeout", "timeout", false);
        }
        throw outcome.error;
      case "signed":
        return {
          signature: await finishSigning(
            context,
            cluster,
            sdk,
            connection,
            outcome.auth,
            outcome.signedPayload,
            outcome.messageBytes,
          ),
          challenge: outcome.challenge,
        };
    }
  };

  /** Session B, or the single-session fallback when `requestChallenge` is set. */
  const signOnce = async <TChallenge extends MobileWalletChallenge>(
    context: MobileWalletContext,
    connection: MobileWalletConnection,
    source:
      | { message: string }
      | {
          requestChallenge: (
            address: string,
            signal: AbortSignal,
          ) => Promise<TChallenge>;
        },
  ) => {
    const { cluster, identity } = preflight(context);
    const fallback = "requestChallenge" in source;
    if (!fallback && singleSessionWallets.has(singleSessionKey(connection))) {
      throw fail("single_session_required", "tap_again", false);
    }
    const sdk = await loadSdk();
    let messageBytes: Uint8Array | null = null;
    if (!fallback) {
      messageBytes = decodeMessage(sdk, source.message, connection.address);
      if (!messageBytes) throw fail("invalid_message", "generic", true);
    }
    let baseUri = connection.walletUriBase;
    let retriedWithoutBaseUri = false;

    for (;;) {
      const progress = { authorized: false };
      let outcome: SigningOutcome<TChallenge>;
      try {
        outcome = await runSession(
          sdk,
          baseUri,
          async (wallet): Promise<SigningOutcome<TChallenge>> => {
            // Session B re-authorizes silently with the token; the fallback
            // authorizes fresh, since this wallet does not honour the token.
            const auth = copyAuthorization(
              await wallet.authorize({
                identity: { ...identity },
                chain: connection.authorizedChain,
                ...(fallback ? {} : { auth_token: connection.authToken }),
              }),
              connection.authorizedChain,
            );
            progress.authorized = true;
            if (!auth) return { kind: "invalid_response" };
            if (
              !sameAddress(sdk, auth.addressBase64, connection.addressBase64)
            ) {
              return { kind: "address_changed" };
            }
            let challenge: TChallenge | null = null;
            let bytes = messageBytes;
            if (fallback) {
              try {
                challenge = await requestChallengeWithin(
                  source.requestChallenge,
                  connection.address,
                  challengeTimeoutMs,
                );
              } catch (error) {
                return { kind: "challenge_failed", error };
              }
              bytes = decodeMessage(sdk, challenge.message, connection.address);
              if (!bytes) return { kind: "invalid_message" };
            }
            if (!bytes) return { kind: "invalid_message" };
            const signed = await wallet.signMessages({
              addresses: [connection.addressBase64],
              payloads: [sdk.encoding.base64FromUint8Array(bytes)],
            });
            return {
              kind: "signed",
              auth,
              signedPayload: firstSignedPayload(signed),
              messageBytes: bytes,
              challenge,
            };
          },
        );
      } catch (error) {
        const code = readMobileWalletRawCode(error);
        if (
          !progress.authorized &&
          code === "ERROR_WALLET_NOT_FOUND" &&
          baseUri &&
          !retriedWithoutBaseUri
        ) {
          retriedWithoutBaseUri = true;
          baseUri = null;
          continue;
        }
        if (code === -1) {
          await ignoreCacheFailure(tokenStore.clear(context.userId, cluster));
          if (!fallback && !progress.authorized) {
            // §10.4 trigger: the token Session A just minted was refused.
            singleSessionWallets.add(singleSessionKey(connection));
            throw fail("single_session_required", "tap_again", false, -1);
          }
          if (!fallback && progress.authorized) {
            // -1 from sign_messages (B0 E1): the wallet accepted the silent
            // authorize, then refused the token for signing. The member did
            // not decline and the wallet is not single-session: drop the
            // connection so the next tap runs Session A without a token.
            throw fail("authorization_failed", "reconnect", false, -1);
          }
          if (progress.authorized) {
            // The fallback already authorized fresh, so a new Session A
            // cannot help: unexpected wallet behaviour, reported.
            throw fail("authorization_failed", "generic", true, -1);
          }
        }
        throw fromWalletError(error);
      }
      // Outside the try: a failed challenge request is re-thrown as is.
      return settleOutcome(context, cluster, sdk, connection, outcome);
    }
  };

  return {
    supportsMobileWallet: true,

    isAvailable() {
      return options.isEnabled() && options.buildCluster !== null;
    },

    connect(context, connectOptions) {
      return exclusive(() =>
        connectOnce(context, connectOptions?.useDifferentWallet === true),
      );
    },

    signConsent(context, { connection, message }) {
      return exclusive(async () => {
        const { signature } = await signOnce(context, connection, { message });
        return signature;
      });
    },

    requiresSingleSession(connection) {
      return singleSessionWallets.has(singleSessionKey(connection));
    },

    signConsentSingleSession(context, { connection, requestChallenge }) {
      return exclusive(async () => {
        const { signature, challenge } = await signOnce(context, connection, {
          requestChallenge,
        });
        return {
          signature,
          challenge: challenge as NonNullable<typeof challenge>,
        };
      });
    },
  };
}
