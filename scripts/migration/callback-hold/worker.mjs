import {
  classifyCallbackRequest,
  deriveRouteIdempotencyKey,
} from "./partner-routes.mjs";
import { encryptHeldPayload, importHoldKey } from "./crypto.mjs";
import {
  HoldStoreDurableObject,
  createHoldStoreDoClient,
} from "./hold-store-do.mjs";
import { replayHeldCallbacks } from "./replay.mjs";

export { HoldStoreDurableObject };

const textEncoder = new TextEncoder();

const SAFE_PASSTHROUGH_HEADER_ALLOWLIST = new Set([
  "accept",
  "authorization",
  "content-type",
  "svix-id",
  "svix-signature",
  "svix-timestamp",
  "user-agent",
  "x-gogo-signature",
  "x-hub-signature-256",
  "x-line-signature",
  "x-partner-credential-id",
  "x-partner-secret",
  "x-request-id",
  "x-revenuecat-webhook-signature",
  "x-signature",
  "x-timestamp",
]);

function extractSafeHeaders(headers) {
  const out = {};
  for (const [name, value] of headers.entries()) {
    const lower = name.toLowerCase();
    if (SAFE_PASSTHROUGH_HEADER_ALLOWLIST.has(lower)) {
      out[lower] = value;
    }
  }
  return out;
}

function bytesToBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function resolveSameOriginTarget(pathWithSearch, originUrl) {
  if (pathWithSearch.startsWith("//") || pathWithSearch.startsWith("/\\")) {
    return null;
  }
  const base = new URL(originUrl);
  const target = new URL(pathWithSearch, base);
  if (target.origin !== base.origin) {
    return null;
  }
  return target;
}

function forwardToOrigin(request, originUrl, fetchImpl) {
  if (!originUrl) {
    return new Response(JSON.stringify({ error: "ORIGIN_URL_MISSING" }), {
      status: 502,
      headers: { "content-type": "application/json" },
    });
  }
  const incoming = new URL(request.url);
  const target = resolveSameOriginTarget(
    `${incoming.pathname}${incoming.search}`,
    originUrl,
  );
  if (!target) {
    return new Response(JSON.stringify({ error: "INVALID_ORIGIN_PATH" }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }
  return fetchImpl(target.toString(), {
    method: request.method,
    headers: request.headers,
    body:
      request.method === "GET" || request.method === "HEAD"
        ? undefined
        : request.body,
  });
}

function jsonResponse(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
    },
  });
}

function timingSafeEqualText(a, b) {
  const aBytes = textEncoder.encode(a);
  const bBytes = textEncoder.encode(b);
  const maxLen = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < maxLen; i += 1) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
}

function resolveHoldStore(env) {
  if (env?.HOLD_STORE) {
    return env.HOLD_STORE;
  }
  if (env?.HOLD_STORE_DO) {
    const id = env.HOLD_STORE_DO.idFromName("global-hold");
    return createHoldStoreDoClient(env.HOLD_STORE_DO.get(id));
  }
  return null;
}

function authenticateAdminRequest(request, env) {
  const configuredToken = env?.HOLD_ADMIN_TOKEN;
  if (typeof configuredToken !== "string" || configuredToken.length === 0) {
    return jsonResponse({ error: "HOLD_ADMIN_TOKEN_NOT_CONFIGURED" }, 503);
  }
  const authHeader = request.headers.get("authorization");
  if (typeof authHeader !== "string") {
    return jsonResponse({ error: "UNAUTHORIZED" }, 401);
  }
  const spaceIdx = authHeader.indexOf(" ");
  if (spaceIdx <= 0) {
    return jsonResponse({ error: "UNAUTHORIZED" }, 401);
  }
  const scheme = authHeader.slice(0, spaceIdx);
  const presentedToken = authHeader.slice(spaceIdx + 1);
  if (
    scheme.toLowerCase() !== "bearer" ||
    presentedToken.length === 0 ||
    !timingSafeEqualText(presentedToken, configuredToken)
  ) {
    return jsonResponse({ error: "UNAUTHORIZED" }, 401);
  }
  return null;
}

async function handleHoldAdminRoute(request, env, parsedUrl, fetchImpl) {
  const authFailure = authenticateAdminRequest(request, env);
  if (authFailure) {
    return authFailure;
  }

  if (parsedUrl.pathname === "/__hold/status") {
    if (request.method !== "GET") {
      return jsonResponse({ error: "METHOD_NOT_ALLOWED" }, 405);
    }
    const store = resolveHoldStore(env);
    if (!store) {
      return jsonResponse({ error: "HOLD_NOT_CONFIGURED" }, 500);
    }
    const heldCount =
      typeof store.count === "function"
        ? await store.count()
        : (await store.list()).length;
    return jsonResponse(
      {
        freezeHoldActive: env?.FREEZE_HOLD_ACTIVE === "1",
        heldCount,
      },
      200,
    );
  }

  if (parsedUrl.pathname === "/__hold/replay") {
    if (request.method !== "POST") {
      return jsonResponse({ error: "METHOD_NOT_ALLOWED" }, 405);
    }
    const store = resolveHoldStore(env);
    if (!store || !env?.HOLD_ENCRYPTION_KEY) {
      return jsonResponse({ error: "HOLD_NOT_CONFIGURED" }, 500);
    }
    if (!env?.ORIGIN_URL) {
      return jsonResponse({ error: "ORIGIN_URL_MISSING" }, 502);
    }
    const key = await importHoldKey(env.HOLD_ENCRYPTION_KEY);
    const result = await replayHeldCallbacks({
      store,
      key,
      targetOrigin: env.ORIGIN_URL,
      fetchImpl,
    });
    const haltedOnStatus = result.haltedAtSeq === null ? null : result.status;
    return jsonResponse(
      {
        replayed: result.replayed,
        remaining: result.remaining,
        haltedOnStatus,
      },
      haltedOnStatus === null ? 200 : 502,
    );
  }

  return jsonResponse({ error: "HOLD_ADMIN_ROUTE_NOT_FOUND" }, 404);
}

export function createCallbackHoldHandler({
  fetchImpl = globalThis.fetch,
} = {}) {
  return {
    async fetch(request, env) {
      const parsedUrl = new URL(request.url);
      if (
        parsedUrl.pathname === "/__hold" ||
        parsedUrl.pathname.startsWith("/__hold/")
      ) {
        return handleHoldAdminRoute(request, env, parsedUrl, fetchImpl);
      }

      const classification = classifyCallbackRequest({
        method: request.method,
        url: request.url,
      });

      if (
        env?.FREEZE_HOLD_ACTIVE !== "1" ||
        classification.disposition !== "hold"
      ) {
        return forwardToOrigin(request, env?.ORIGIN_URL, fetchImpl);
      }

      const store = resolveHoldStore(env);
      if (!store || !env?.HOLD_ENCRYPTION_KEY) {
        return new Response(JSON.stringify({ error: "HOLD_NOT_CONFIGURED" }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });
      }

      const key = await importHoldKey(env.HOLD_ENCRYPTION_KEY);
      const rawBody = new Uint8Array(await request.arrayBuffer());
      const idempotencyKey = await deriveRouteIdempotencyKey(
        classification.route,
        {
          method: request.method,
          url: parsedUrl,
          headers: request.headers,
          rawBody,
        },
      );

      const seq = await store.nextSeq();
      const receivedAt = new Date().toISOString();
      const envelope = {
        method: request.method,
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        headers: extractSafeHeaders(request.headers),
        bodyBase64: bytesToBase64(rawBody),
        idempotencyKey,
      };

      const encrypted = await encryptHeldPayload({
        key,
        plaintextBytes: textEncoder.encode(JSON.stringify(envelope)),
        seq,
        route: classification.route.id,
        receivedAt,
      });

      const storeKey = `hold:${String(seq).padStart(12, "0")}`;
      await store.put(storeKey, encrypted);

      return new Response(
        JSON.stringify({
          status: "held",
          seq,
          route: classification.route.id,
        }),
        {
          status: 202,
          headers: {
            "content-type": "application/json",
            "cache-control": "no-store",
          },
        },
      );
    },
  };
}

export default createCallbackHoldHandler();
