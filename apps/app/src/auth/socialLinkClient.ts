import { reportMaintenancePauseFromResponse } from "@mobile/maintenance/maintenanceWrites";
import type { TelegramAuthPayload } from "@mobile/auth/telegramLogin";
import { readAddRouteStepUp } from "@mobile/auth/addSignInProof";

/**
 * Client for the authenticated social-link endpoints (`/auth/link/*`).
 *
 * Every call sends the BACKEND JWT explicitly: linking is an operation on "the
 * account I am already signed into", while the provider token proves ownership
 * only in the request body. Same reason `phoneLink.ts` uses bare fetch.
 */

export type SocialLinkProvider = "facebook" | "google" | "line" | "telegram";

export const SOCIAL_LINK_PROVIDERS: readonly SocialLinkProvider[] = [
  "google",
  "facebook",
  "line",
  "telegram",
];

export type SocialLinkErrorCode =
  /** The identity belongs to another GoGoCash member. */
  | "IDENTITY_TAKEN"
  /** A different account of the same provider is already on this profile. */
  | "DIFFERENT_ACCOUNT_LINKED"
  /** Unlinking would leave the member with no way to sign in. */
  | "LAST_METHOD"
  | "LINK_FAILED"
  | "NOT_LINKED"
  /** The provider IS this account's primary sign-in method. */
  | "PRIMARY_METHOD"
  | "PROVIDER_MISMATCH"
  | "PROVIDER_UNAVAILABLE"
  | "SESSION_REAUTH_REQUIRED"
  /** #4417: the server asks "confirm it's you" before this link. */
  | "STEP_UP_REQUIRED"
  /** #4417: no proof counts for this member; support confirms it is them. */
  | "SUPPORT_REQUIRED";

export class SocialLinkError extends Error {
  constructor(
    readonly code: SocialLinkErrorCode,
    readonly status = 0,
  ) {
    super(`Social link failed: ${code}`);
    this.name = "SocialLinkError";
  }
}

export type SocialLinkFlags = Record<SocialLinkProvider, boolean>;

export type SocialLinkState = {
  canUnlink: SocialLinkFlags;
  links: SocialLinkFlags;
};

type BaseArgs = {
  apiUrl: string;
  backendAccessToken: string;
  fetchImpl?: typeof fetch;
};

function requireBaseUrl(apiUrl: string): string {
  const normalized = apiUrl.trim().replace(/\/+$/, "");
  if (!normalized) {
    throw new SocialLinkError("PROVIDER_UNAVAILABLE");
  }
  return normalized;
}

function requireToken(backendAccessToken: string): string {
  const token = backendAccessToken.trim();
  if (!token) {
    throw new SocialLinkError("SESSION_REAUTH_REQUIRED");
  }
  return token;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Server code first, HTTP status second. The API sends a machine code with each
 * refusal precisely so the client never has to match on prose that gets
 * reworded or translated.
 */
function toSocialLinkError(
  status: number,
  payload: unknown,
  stepUpRoute: boolean,
): SocialLinkError {
  const code =
    isRecord(payload) && typeof payload.code === "string" ? payload.code : "";

  // #4417: the Google and Facebook link, (s3d) the Telegram link and (s3d-2)
  // the LINE link ask for step 1 or for support, only while a server switch
  // is on.
  const stepUp = stepUpRoute ? readAddRouteStepUp(status, payload) : null;
  if (stepUp) return new SocialLinkError(stepUp, status);

  switch (code) {
    case "SOCIAL_LINK_IDENTITY_TAKEN":
      return new SocialLinkError("IDENTITY_TAKEN", status);
    case "SOCIAL_LINK_DIFFERENT_ACCOUNT_LINKED":
      return new SocialLinkError("DIFFERENT_ACCOUNT_LINKED", status);
    case "SOCIAL_LINK_PROVIDER_MISMATCH":
      return new SocialLinkError("PROVIDER_MISMATCH", status);
    case "SOCIAL_UNLINK_LAST_METHOD":
      return new SocialLinkError("LAST_METHOD", status);
    case "SOCIAL_UNLINK_PRIMARY_METHOD":
      return new SocialLinkError("PRIMARY_METHOD", status);
    case "SOCIAL_UNLINK_NOT_LINKED":
      return new SocialLinkError("NOT_LINKED", status);
    default:
      break;
  }

  if (status === 401 || status === 403) {
    return new SocialLinkError("SESSION_REAUTH_REQUIRED", status);
  }
  if (status === 409) {
    return new SocialLinkError("DIFFERENT_ACCOUNT_LINKED", status);
  }
  if (status === 429 || status === 0 || status >= 500) {
    return new SocialLinkError("PROVIDER_UNAVAILABLE", status);
  }
  return new SocialLinkError("LINK_FAILED", status);
}

async function requestSocialLink({
  apiUrl,
  backendAccessToken,
  body,
  extraHeaders,
  fetchImpl = fetch,
  method,
  path,
  stepUpRoute = false,
}: BaseArgs & {
  body?: unknown;
  extraHeaders?: Record<string, string>;
  method: "DELETE" | "GET" | "POST";
  path: string;
  /** #4417: whether this route's refusal may ask for step 1 or for support. */
  stepUpRoute?: boolean;
}): Promise<unknown> {
  const baseUrl = requireBaseUrl(apiUrl);
  const token = requireToken(backendAccessToken);

  let response: Response;
  try {
    response = await fetchImpl(`${baseUrl}${path}`, {
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...extraHeaders,
      },
      method,
    });
  } catch {
    // Network/DNS failure — indistinguishable from the API being down.
    throw new SocialLinkError("PROVIDER_UNAVAILABLE");
  }

  reportMaintenancePauseFromResponse(response);
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw toSocialLinkError(response.status, payload, stepUpRoute);
  }
  return payload;
}

function readFlags(value: unknown): SocialLinkFlags | null {
  if (!isRecord(value)) {
    return null;
  }
  const source = value;
  if (
    typeof source.facebook !== "boolean" ||
    typeof source.google !== "boolean" ||
    typeof source.line !== "boolean" ||
    typeof source.telegram !== "boolean"
  ) {
    return null;
  }
  return {
    facebook: source.facebook,
    google: source.google,
    line: source.line,
    telegram: source.telegram,
  };
}

function toSocialLinkState(payload: unknown): SocialLinkState {
  if (!isRecord(payload)) {
    throw new SocialLinkError("PROVIDER_UNAVAILABLE");
  }
  const canUnlink = readFlags(payload.can_unlink);
  const links = readFlags(payload.links);
  if (!canUnlink || !links) {
    // A partial 200 used to render every missing flag as "not linked", which
    // made a real provider connection look stale. Treat contract drift as a
    // retryable service failure and retain the last trustworthy UI state.
    throw new SocialLinkError("PROVIDER_UNAVAILABLE");
  }
  return { canUnlink, links };
}

export async function fetchSocialLinkState(
  args: BaseArgs,
): Promise<SocialLinkState> {
  return toSocialLinkState(
    await requestSocialLink({
      ...args,
      method: "GET",
      path: "/auth/social-links",
    }),
  );
}

/** Google / Facebook — the credential is a Firebase ID token from the popup. */
export async function linkFirebaseSocialAccount({
  idToken,
  reauthProof,
  ...args
}: BaseArgs & {
  idToken: string;
  /** #4417: the `social_link` proof, sent only after the server asked for it. */
  reauthProof?: string;
}): Promise<SocialLinkState> {
  return toSocialLinkState(
    await requestSocialLink({
      ...args,
      body: reauthProof ? { idToken, reauth_proof: reauthProof } : { idToken },
      method: "POST",
      path: "/auth/link/social",
      stepUpRoute: true,
    }),
  );
}

/**
 * LINE — the LIFF access token travels in its own header because
 * `Authorization` is carrying the GoGoCash session on this route.
 */
export async function linkLineAccount({
  idLine,
  lineAccessToken,
  reauthProof,
  ...args
}: BaseArgs & {
  idLine: string;
  lineAccessToken: string;
  /** #4417 s3d-2: the `line_link` proof, only after the server asked. */
  reauthProof?: string;
}): Promise<SocialLinkState> {
  return toSocialLinkState(
    await requestSocialLink({
      ...args,
      body: reauthProof
        ? { id_line: idLine, reauth_proof: reauthProof }
        : { id_line: idLine },
      extraHeaders: { "x-line-access-token": lineAccessToken },
      method: "POST",
      path: "/auth/link/line",
      stepUpRoute: true,
    }),
  );
}

/**
 * Telegram: the signed Login Widget callback is forwarded unchanged.
 * #4417 s3d: the `telegram_link` proof goes beside it as `reauth_proof`, only
 * after the server asked; the server strips it before Telegram's HMAC.
 */
export async function linkTelegramAccount({
  payload,
  reauthProof,
  ...args
}: BaseArgs & {
  payload: TelegramAuthPayload;
  reauthProof?: string;
}): Promise<SocialLinkState> {
  return toSocialLinkState(
    await requestSocialLink({
      ...args,
      body: reauthProof ? { ...payload, reauth_proof: reauthProof } : payload,
      method: "POST",
      path: "/auth/link/telegram",
      stepUpRoute: true,
    }),
  );
}

export async function unlinkSocialAccount({
  provider,
  ...args
}: BaseArgs & { provider: SocialLinkProvider }): Promise<SocialLinkState> {
  return toSocialLinkState(
    await requestSocialLink({
      ...args,
      method: "DELETE",
      path: `/auth/link/${provider}`,
    }),
  );
}
