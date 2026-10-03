/**
 * Android Mobile Wallet Adapter client (#2996, contract v0 §10).
 *
 * The client never returns, keeps or serializes the MWA wallet object; every
 * value below is a plain string copied out of a wallet result.
 */

export type MobileWalletCluster = "devnet" | "mainnet";
export type MobileWalletChain = "solana:devnet" | "solana:mainnet";

/** Fields from `GET /withdraw/solana/config` plus the signed-in account id. */
export type MobileWalletContext = Readonly<{
  /** The session `_id`; scopes the auth_token key (§10.6). */
  userId: string;
  /** `GET config` `cluster`. Must equal the build cluster (§10.1). */
  cluster: string | null;
  /** `GET config` `siws_uri`. Must string-equal identity.uri (§10.1). */
  siwsUri: string | null;
}>;

/** Session A result. The address lives only in memory, never on disk. */
export type MobileWalletConnection = Readonly<{
  /** Base58 address: the `recipient` / `address` the API expects. */
  address: string;
  /** The wallet's own standard-base64 address, compared in Session B. */
  addressBase64: string;
  walletLabel: string | null;
  authToken: string;
  /** The chain actually authorized (devnet may fall back to mainnet, §10.2). */
  authorizedChain: MobileWalletChain;
  walletUriBase: string | null;
}>;

/** The `POST /withdraw/solana/withdrawals` consent fields (§4.8). */
export type MobileWalletConsentSignature = Readonly<{
  /** Base58, the challenge recipient. */
  address: string;
  /** Standard base64 of the bytes before the signature, or "". */
  signedMessage: string;
  /** Base58 of the last 64 bytes of `signed_payloads[0]`. */
  signature: string;
  /** The connection with the token the silent authorize returned. */
  connection: MobileWalletConnection;
}>;

export type MobileWalletChallenge = Readonly<{
  /** `POST challenge` `message`: standard base64 of the exact bytes. */
  message: string;
}>;

export type MobileWalletErrorKind =
  | "authorization_failed"
  | "invalid_payloads"
  | "not_signed"
  | "not_submitted"
  | "not_cloned"
  | "too_many_payloads"
  | "chain_not_supported"
  | "attest_origin_failed"
  | "wallet_error"
  | "wallet_not_found"
  | "cancelled"
  | "association_timeout"
  | "response_timeout"
  | "end_session_failed"
  | "session_timeout"
  | "session_closed"
  | "association_cancelled"
  | "unavailable"
  // Raised by this client, not by the wallet.
  | "address_changed"
  | "message_altered"
  | "invalid_message"
  | "invalid_response"
  | "single_session_required"
  | "challenge_timeout"
  | "busy";

/** Copy the withdraw screen (B3) maps to translated text. */
export type MobileWalletCopyKey =
  | "declined"
  | "not_signed"
  | "wallet_not_supported"
  | "identity_unverified"
  | "install_wallet"
  | "cancelled"
  | "timeout"
  | "unavailable"
  | "generic"
  | "tap_again"
  | "address_changed"
  /** The wallet refused its own token at signing: Session A again, fresh. */
  | "reconnect";

/**
 * The only error the client throws. It carries the classification and the raw
 * MWA code, never the native error, the wallet object or any token.
 */
export class MobileWalletError extends Error {
  constructor(
    public readonly kind: MobileWalletErrorKind,
    public readonly copyKey: MobileWalletCopyKey,
    public readonly report: boolean,
    public readonly rawCode: number | string | null = null,
  ) {
    super(`Solana wallet: ${kind}`);
    this.name = "MobileWalletError";
  }
}

export type MobileWalletPlatformClient = {
  /** The platform can run MWA at all (Android only). */
  readonly supportsMobileWallet: boolean;
  /** MWA may be offered now: Android and getSolanaWalletMode() "enabled". */
  isAvailable(): boolean;
  /**
   * Session A: authorize (with the cached token when present) and return the
   * account. `useDifferentWallet` deletes the token first and passes neither
   * a token nor a baseUri.
   */
  connect(
    context: MobileWalletContext,
    options?: { useDifferentWallet?: boolean },
  ): Promise<MobileWalletConnection>;
  /** Session B: silent authorize, signMessages, end. No network inside. */
  signConsent(
    context: MobileWalletContext,
    input: { connection: MobileWalletConnection; message: string },
  ): Promise<MobileWalletConsentSignature>;
  /** The wallet refused silent re-authorization earlier in this process. */
  requiresSingleSession(connection: MobileWalletConnection): boolean;
  /**
   * §10.4 fallback: authorize, POST challenge (bounded), signMessages in one
   * session. `requestChallenge` must honour the abort signal.
   */
  signConsentSingleSession<TChallenge extends MobileWalletChallenge>(
    context: MobileWalletContext,
    input: {
      connection: MobileWalletConnection;
      requestChallenge: (
        address: string,
        signal: AbortSignal,
      ) => Promise<TChallenge>;
    },
  ): Promise<{
    signature: MobileWalletConsentSignature;
    challenge: TChallenge;
  }>;
};
