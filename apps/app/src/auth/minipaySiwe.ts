import { reportMaintenancePauseFromResponse } from "@mobile/maintenance/maintenanceWrites";
import { Platform } from "react-native";

import { readClientBuildHeaders } from "@mobile/api/clientBuildHeader";
import type { BackendLoginResponse } from "@mobile/auth/firebaseLogin";
import { mapLoginResponseToMobileSession } from "@mobile/auth/firebaseLogin";
import {
  isMiniPayRuntime,
  readMiniPayEthereumProvider,
  type MiniPayEthereumProvider,
} from "@mobile/auth/miniPayRuntime";
import {
  readPdpaConsentHeaders,
  type ConsentIdReader,
} from "@mobile/pdpa/consentHeaders";
import type { MobileSession, MobileSessionStore } from "@mobile/auth/session";
import {
  captureMobileAuthIntent,
  createAvailableSessionStore,
  isMobileAuthIntentCurrent,
  runMobileAuthTransition,
} from "@mobile/auth/session";

/**
 * MiniPay (Opera) SIWE sign-in for the customer web app.
 *
 * MiniPay injects an EIP-1193 provider with `ethereum.isMiniPay === true`.
 * Flow: request accounts → GET /auth/siwe-nonce → personal_sign EIP-4361 →
 * POST /auth/minipay-siwe → persist MobileSession.
 *
 * Domain/URI must match `SIWE_EXPECTED_DOMAIN` on the API (production:
 * `app.gogocash.co`). We always use the live browser host/origin so beta and
 * staging stay aligned with their Railway/env domain pin.
 */

const CELO_MAINNET_CHAIN_ID = 42220;

// The runtime check lives in its own module (#5364) so the build-header reader
// can ask it without importing this sign-in module; see miniPayRuntime.ts.
export {
  isMiniPayRuntime,
  readMiniPayEthereumProvider,
  type MiniPayEthereumProvider,
} from "@mobile/auth/miniPayRuntime";

type BrowserWindow = {
  location?: { host?: string; href?: string; origin?: string };
};

function getBrowserWindow(): BrowserWindow | null {
  if (Platform.OS !== "web" || typeof window === "undefined") {
    return null;
  }
  return window as unknown as BrowserWindow;
}

export function buildMiniPaySiweMessage(input: {
  address: string;
  chainId: number;
  domain: string;
  issuedAt: string;
  nonce: string;
  statement?: string;
  uri: string;
}): string {
  const statement = input.statement ?? "Sign in to GoGoCash with MiniPay.";
  return [
    `${input.domain} wants you to sign in with your Ethereum account:`,
    input.address,
    "",
    statement,
    "",
    `URI: ${input.uri}`,
    "Version: 1",
    `Chain ID: ${input.chainId}`,
    `Nonce: ${input.nonce}`,
    `Issued At: ${input.issuedAt}`,
  ].join("\n");
}

function readSiweDomainAndUri(): { domain: string; uri: string } {
  const location = getBrowserWindow()?.location;
  const host = typeof location?.host === "string" ? location.host.trim() : "";
  const origin =
    typeof location?.origin === "string" ? location.origin.trim() : "";
  const href = typeof location?.href === "string" ? location.href.trim() : "";

  const domain = host || "app.gogocash.co";
  const uri = origin || href || `https://${domain}`;
  return { domain, uri };
}

async function requestMiniPayAccounts(
  provider: MiniPayEthereumProvider,
): Promise<string> {
  const accounts = (await provider.request({
    method: "eth_requestAccounts",
  })) as unknown;
  if (!Array.isArray(accounts) || typeof accounts[0] !== "string") {
    throw new Error("MiniPay did not return a wallet address.");
  }
  const address = accounts[0].trim().toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(address)) {
    throw new Error("MiniPay returned an invalid wallet address.");
  }
  return address;
}

async function fetchSiweNonce({
  address,
  apiUrl,
  fetchImpl,
}: {
  address: string;
  apiUrl: string;
  fetchImpl: typeof fetch;
}): Promise<string> {
  const baseUrl = apiUrl.replace(/\/+$/, "");
  const url = `${baseUrl}/auth/siwe-nonce?address=${encodeURIComponent(address)}`;
  const response = await fetchImpl(url, {
    headers: { Accept: "application/json" },
    method: "GET",
  });
  reportMaintenancePauseFromResponse(response);
  const body = (await response.json().catch(() => ({}))) as {
    nonce?: string;
    message?: string;
  };
  if (!response.ok || typeof body.nonce !== "string" || !body.nonce.trim()) {
    throw new Error(
      body.message ||
        `SIWE nonce request failed with status ${response.status}.`,
    );
  }
  return body.nonce.trim();
}

async function personalSign(
  provider: MiniPayEthereumProvider,
  address: string,
  message: string,
): Promise<string> {
  const signature = (await provider.request({
    method: "personal_sign",
    params: [message, address],
  })) as unknown;
  if (
    typeof signature !== "string" ||
    !/^0x[0-9a-fA-F]{130}$/.test(signature)
  ) {
    throw new Error("MiniPay returned an invalid signature.");
  }
  return signature;
}

export async function exchangeMiniPaySiweAuth({
  address,
  apiUrl,
  fetchImpl = fetch,
  getConsentId,
  message,
  ageAttested,
  referralId,
  signature,
  termsEvidence,
}: {
  address: string;
  ageAttested?: boolean;
  apiUrl: string;
  fetchImpl?: typeof fetch;
  getConsentId?: ConsentIdReader;
  message: string;
  referralId?: string;
  signature: string;
  termsEvidence?: import("@mobile/legal/registrationTermsEvidence").RegistrationTermsEvidence;
}): Promise<MobileSession> {
  const baseUrl = apiUrl.replace(/\/+$/, "");
  const payload: Record<string, string | boolean> = {
    address,
    message,
    signature,
  };
  if (ageAttested === true) {
    payload.age_attested = true;
    if (termsEvidence) Object.assign(payload, termsEvidence);
  }
  if (referralId?.trim()) {
    payload.referral_id = referralId.trim();
  }

  const consentHeaders = await readPdpaConsentHeaders(getConsentId);
  const response = await fetchImpl(`${baseUrl}/auth/minipay-siwe`, {
    body: JSON.stringify(payload),
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      ...consentHeaders,
      // #5364: the API logs the build's platform and version per sign-in.
      ...readClientBuildHeaders(),
    },
    method: "POST",
  });

  reportMaintenancePauseFromResponse(response);
  const body = (await response
    .json()
    .catch(() => ({}))) as BackendLoginResponse & {
    message?: string;
  };
  if (!response.ok) {
    throw new Error(
      body?.message ||
        `MiniPay SIWE login failed with status ${response.status}.`,
    );
  }

  return mapLoginResponseToMobileSession(body);
}

/**
 * Full interactive SIWE: accounts → nonce → sign → exchange.
 * Used by the auth-screen wallet button and the auto-login helper.
 */
export async function signInWithMiniPaySiwe(options?: {
  ageAttested?: boolean;
  apiUrl?: string;
  chainId?: number;
  fetchImpl?: typeof fetch;
  provider?: MiniPayEthereumProvider | null;
  referralId?: string;
  termsEvidence?: import("@mobile/legal/registrationTermsEvidence").RegistrationTermsEvidence;
}): Promise<MobileSession> {
  if (Platform.OS !== "web") {
    throw new Error("MiniPay SIWE is only available on web.");
  }

  const provider = options?.provider ?? readMiniPayEthereumProvider();
  if (!provider) {
    throw new Error("Open GoGoCash inside MiniPay to connect your wallet.");
  }

  const apiUrl = (
    options?.apiUrl ??
    process.env.EXPO_PUBLIC_API_URL ??
    ""
  ).trim();
  if (!apiUrl) {
    throw new Error("API URL is not configured for MiniPay sign-in.");
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const address = await requestMiniPayAccounts(provider);
  const nonce = await fetchSiweNonce({ address, apiUrl, fetchImpl });
  const { domain, uri } = readSiweDomainAndUri();
  const message = buildMiniPaySiweMessage({
    address,
    chainId: options?.chainId ?? CELO_MAINNET_CHAIN_ID,
    domain,
    issuedAt: new Date().toISOString(),
    nonce,
    uri,
  });
  const signature = await personalSign(provider, address, message);

  return exchangeMiniPaySiweAuth({
    address,
    ageAttested: options?.ageAttested,
    apiUrl,
    fetchImpl,
    message,
    referralId: options?.referralId,
    signature,
    termsEvidence: options?.termsEvidence,
  });
}

/**
 * #3670 s3a: the statement a "confirm it's you" signature shows in MiniPay. A
 * SIWE statement is one line of ASCII (EIP-4361), so it is English only.
 */
const MINIPAY_REAUTH_STATEMENT = "Confirm it's you on GoGoCash.";

/**
 * #3670 s3a: "Confirm it's you" with the MiniPay wallet. Signs an EIP-4361
 * message over the server's proof nonce (POST /auth/reauth/minipay-nonce) in
 * the shape sign-in uses: this page's host and origin, Celo's chain id and the
 * wallet MiniPay names. The message and the signature go once to POST
 * /auth/reauth/add-sign-in and are never stored or logged. A member who
 * declines in MiniPay gets the wallet's own refusal (EIP-1193 code 4001).
 */
export async function signMiniPayReauthMessage(
  nonce: string,
  provider: MiniPayEthereumProvider | null = readMiniPayEthereumProvider(),
): Promise<{ message: string; signature: string }> {
  if (Platform.OS !== "web" || !provider) {
    throw new Error("Open GoGoCash inside MiniPay to connect your wallet.");
  }
  const address = await requestMiniPayAccounts(provider);
  const { domain, uri } = readSiweDomainAndUri();
  const message = buildMiniPaySiweMessage({
    address,
    chainId: CELO_MAINNET_CHAIN_ID,
    domain,
    issuedAt: new Date().toISOString(),
    nonce,
    statement: MINIPAY_REAUTH_STATEMENT,
    uri,
  });
  const signature = await personalSign(provider, address, message);
  return { message, signature };
}

/**
 * Fire-and-forget MiniPay auto-login from `app/_layout.tsx`.
 * No-op outside MiniPay. Never clobbers an existing session. Never rejects.
 */
export function startMiniPaySiweAutoLogin(options?: {
  apiUrl?: string;
  fetchImpl?: typeof fetch;
  sessionStore?: MobileSessionStore | null;
}): Promise<boolean> {
  if (Platform.OS !== "web") {
    return Promise.resolve(false);
  }
  if (!isMiniPayRuntime()) {
    return Promise.resolve(false);
  }

  const apiUrl = (
    options?.apiUrl ??
    process.env.EXPO_PUBLIC_API_URL ??
    ""
  ).trim();
  if (!apiUrl) {
    return Promise.resolve(false);
  }

  const intentGeneration = captureMobileAuthIntent();
  return (async () => {
    try {
      const store =
        options?.sessionStore ?? (await createAvailableSessionStore());
      const existing = await store?.getSession();
      if (existing?.access_token) {
        return false;
      }

      // `referralId` has been plumbed through `exchangeMiniPaySiweAuth` all
      // along, but no caller ever supplied it — MiniPay referrals credited
      // nobody until 2026-08-11, same root cause as the Firebase paths.
      const { consumePendingReferralId, peekPendingReferralId } = await import(
        "@mobile/auth/pendingReferral"
      );
      const referralId = (await peekPendingReferralId()) ?? undefined;
      const session = await signInWithMiniPaySiwe({
        apiUrl,
        fetchImpl: options?.fetchImpl,
        referralId,
      });
      // Burn only what was actually spent, and only on a confirmed new account.
      if (referralId && session.is_new_user === true) {
        await consumePendingReferralId();
      }
      return runMobileAuthTransition(async () => {
        if (!isMobileAuthIntentCurrent(intentGeneration)) {
          return false;
        }
        if (store?.setSessionIfEmpty) {
          return await store.setSessionIfEmpty(session);
        }
        const current = await store?.getSession();
        if (current?.access_token) {
          return false;
        }
        await store?.setSession(session);
        return true;
      });
    } catch {
      return false;
    }
  })();
}
