import type {
  PushDevicePlatform,
  PushTransport,
  RegisterPushDeviceRequest,
  WebPushSubscription,
} from "@gogocash/contracts";

import type { MobileApiRequestOptions } from "@mobile/api/client";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { resolveMobileSessionIdentity } from "@mobile/auth/session";
import { hasUsableMobileSessionToken } from "@mobile/auth/sessionValidity";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import { getMobileEnv } from "@mobile/config/env";

/**
 * Client half of the device registry: tell the API which device this install
 * is, and — critically — tell it to forget on sign-out.
 *
 * Best-effort and silent on the register side, like `localeSync`: a failed
 * registration means this device misses notifications until the next cold
 * start, which is a degraded feature rather than a broken flow, and must never
 * throw into a permission grant or an app launch.
 *
 * The UNREGISTER side is not merely housekeeping. On a shared handset a
 * registration that outlives the sign-out delivers the NEXT member's balance and
 * withdrawal notifications to the previous account's device, so the caller is
 * told whether it succeeded and the call is made BEFORE the session is torn
 * down — the request needs that session's token to authenticate at all.
 */
const REGISTER_PATH = "/notifications/devices";
// POST, not DELETE: the shared mobile API client exposes no DELETE verb, and the
// API registers this alias onto the same handler for exactly that reason.
const UNREGISTER_PATH = "/notifications/devices/unregister";

export type PushTransportName = PushTransport;
export type PushPlatformName = PushDevicePlatform;
export type WebPushSubscriptionPayload = WebPushSubscription;
export type PushDeviceRegistration = RegisterPushDeviceRequest;

type PushRegistryClient = {
  get<TResponse = unknown>(
    path: string,
    requestOptions?: MobileApiRequestOptions,
  ): Promise<TResponse>;
  post<TResponse = unknown>(
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
    requestOptions?: MobileApiRequestOptions,
  ): Promise<TResponse>;
};

export type PushRegistryDependencies = {
  getClient: (apiUrl: string) => Promise<PushRegistryClient | null>;
  getSession: () => Promise<Record<string, unknown> | null>;
  getEnv: () => { apiUrl: string; accountDataSource: string };
};

const defaultDependencies: PushRegistryDependencies = {
  getClient: (apiUrl) =>
    getSharedMobileApiClient(apiUrl) as Promise<PushRegistryClient | null>,
  getSession: async () => {
    const store = await getSharedSessionStore();
    return (await store?.getSession()) as Record<string, unknown> | null;
  },
  getEnv: () => getMobileEnv() as { apiUrl: string; accountDataSource: string },
};

/**
 * What this install last registered, so sign-out knows what to drop.
 *
 * In-memory, not persisted. A push token is a bearer credential for this
 * handset and is recoverable from the platform at any time, so writing a copy
 * into SecureStore or localStorage would add a place it can leak without adding
 * a capability. The native path re-registers on every cold start, which
 * refreshes this; if a process dies before any sign-out, the next member's
 * register call reassigns the row server-side anyway.
 */
let lastRegistered: { transport: PushTransportName; token: string } | null =
  null;

export function resetPushDeviceRegistryForTests(): void {
  lastRegistered = null;
}

/** What the sign-out path would unregister right now. */
export function getRegisteredPushDevice(): {
  transport: PushTransportName;
  token: string;
} | null {
  return lastRegistered;
}

function identityToken(registration: PushDeviceRegistration): string {
  // Same one-column identity the server stores: expo keys on its token, web
  // keys on the subscription endpoint.
  return (
    (registration.transport === "expo"
      ? registration.token
      : registration.subscription?.endpoint) ?? ""
  ).trim();
}

/**
 * Resolve the session this call must be pinned to, or `null` when there is
 * nobody to act for.
 *
 * A signed-out visitor and the fixtures demo token both resolve to `null`:
 * registering to nobody is worse than not registering, because the row would
 * then be reassigned to whoever signs in next.
 */
async function resolvePinnedClient(deps: PushRegistryDependencies): Promise<{
  client: PushRegistryClient;
  requestOptions: MobileApiRequestOptions;
} | null> {
  const env = deps.getEnv();
  if (!env.apiUrl) {
    return null;
  }

  const session = await deps.getSession();
  if (
    !session ||
    !hasUsableMobileSessionToken(
      session as never,
      env.accountDataSource as never,
    )
  ) {
    return null;
  }

  const identity = resolveMobileSessionIdentity(session as never);
  if (!identity) {
    return null;
  }

  const client = await deps.getClient(env.apiUrl);
  if (!client) {
    return null;
  }

  // Pinned to the initiating session: if the account switches mid-flight the
  // shared client aborts rather than attaching this device to the next member.
  return { client, requestOptions: { expectedSessionIdentity: identity } };
}

/**
 * Register or refresh this device.
 *
 * Resolves `true` only when the server accepted the write, so a caller can tell
 * "registered" from "skipped or failed" without catching.
 */
export async function registerPushDevice(
  registration: PushDeviceRegistration,
  dependencies: Partial<PushRegistryDependencies> = {},
): Promise<boolean> {
  const deps = { ...defaultDependencies, ...dependencies };
  const token = identityToken(registration);
  if (!token) {
    return false;
  }

  try {
    const pinned = await resolvePinnedClient(deps);
    if (!pinned) {
      return false;
    }

    await pinned.client.post(
      REGISTER_PATH,
      registration,
      undefined,
      pinned.requestOptions,
    );

    lastRegistered = { transport: registration.transport, token };
    return true;
  } catch {
    // Degrades to "this device receives no push until the next cold start".
    // Never surfaced: the member granted a permission, they did not ask to see
    // a network error.
    return false;
  }
}

/**
 * Drop one device registration.
 *
 * Clears the local memo whether or not the request succeeded: the memo answers
 * "what should sign-out drop", and after a sign-out this install must not keep
 * claiming to own a registration for an account it no longer holds.
 */
export async function unregisterPushDevice(
  target: { transport: PushTransportName; token: string },
  dependencies: Partial<PushRegistryDependencies> = {},
): Promise<boolean> {
  const deps = { ...defaultDependencies, ...dependencies };
  const token = target.token.trim();
  if (!token) {
    return false;
  }

  try {
    const pinned = await resolvePinnedClient(deps);
    if (!pinned) {
      return false;
    }

    await pinned.client.post(
      UNREGISTER_PATH,
      target.transport === "expo"
        ? { transport: "expo", token }
        : { transport: "web", endpoint: token },
      undefined,
      pinned.requestOptions,
    );
    return true;
  } catch {
    return false;
  } finally {
    if (lastRegistered?.token === token) {
      lastRegistered = null;
    }
  }
}

/**
 * Unregister whatever this install registered. Called on sign-out.
 *
 * MUST run while the outgoing session is still readable — the request
 * authenticates with that session's token, so calling it after the session
 * store is cleared silently no-ops and leaves the registration live.
 *
 * Resolves `false` when there was nothing to unregister, which is the common
 * case (push disabled, permission never granted, or a cold start that never
 * registered). A `false` must never block a sign-out: a member who wants out
 * gets out, and the server-side ownership transfer is the backstop if a
 * registration outlives its account.
 */
export async function unregisterCurrentPushDevice(
  dependencies: Partial<PushRegistryDependencies> = {},
): Promise<boolean> {
  const target = lastRegistered;
  if (!target) {
    return false;
  }
  return unregisterPushDevice(target, dependencies);
}

export async function readServerPushPreferenceEnabled(
  dependencies: Partial<PushRegistryDependencies> = {},
): Promise<boolean> {
  const deps = { ...defaultDependencies, ...dependencies };
  try {
    const pinned = await resolvePinnedClient(deps);
    if (!pinned) return false;
    const response = await pinned.client.get<unknown>(
      "/notifications/preferences",
      pinned.requestOptions,
    );
    const push = (response as { push?: { enabled?: unknown } } | null)?.push;
    return push?.enabled === true;
  } catch {
    return false;
  }
}
