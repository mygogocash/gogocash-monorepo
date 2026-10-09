// Customer web Worker (migration frontend track F).
//
// Serves the Expo static export through the Workers Static Assets binding
// (env.ASSETS) with exactly the routing and headers of apps/app/nginx.conf.template,
// described once in ./contract.mjs. The asset config sets run_worker_first,
// not_found_handling "none" and html_handling "none", so every request comes
// here first and the platform never invents an SPA fallback or a trailing-slash
// redirect of its own.
//
// Matching follows nginx's order: the legacy host server block, then `=`
// exact locations, then `^~` prefixes (longest first), then the `\.map$`
// regex, then the remaining prefixes, then `location /`.

import {
  AUTH_HELPER_CSP,
  AUTH_PROXY_PREFIX,
  EXACT_FILES,
  FIREBASE_HELPER_HOST_PATTERN,
  HSTS,
  IMMUTABLE,
  INGEST_MAX_BODY_BYTES,
  INGEST_PROXIES,
  LEGACY_HOST_REDIRECTS,
  NOSNIFF,
  REDIRECTS,
  SOURCE_MAP_PATTERN,
  SPA_SHELL,
  WELL_KNOWN,
  documentHeaders,
} from "./contract.mjs";

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
]);

export default {
  async fetch(request, env) {
    return handleRequest(request, env);
  },
};

export async function handleRequest(request, env) {
  const url = new URL(request.url);

  const legacyTarget = LEGACY_HOST_REDIRECTS[url.hostname.toLowerCase()];
  if (legacyTarget) {
    // nginx `$request_uri`: the raw path and query, unchanged.
    return redirect(`${legacyTarget}${url.pathname}${url.search}`, 308);
  }

  // Routing matches the decoded path (as nginx does); asset lookups use the
  // raw, still-encoded path, because the assets binding redirects a decoded
  // form (`@`) back to its encoded file name (`%40`) and that would loop.
  const path = normalizePath(url.pathname);
  if (path === null) return plainStatus(400, "Bad Request");
  const rawPath = url.pathname.replace(/\/{2,}/g, "/");

  if (Object.hasOwn(REDIRECTS, path)) return redirect(REDIRECTS[path], 301);
  if (Object.hasOwn(EXACT_FILES, path)) return serveExactFile(request, env, path, EXACT_FILES[path]);

  if (path.startsWith(AUTH_PROXY_PREFIX)) return proxyAuthHelper(request, env, url);
  for (const ingest of INGEST_PROXIES) {
    if (path.startsWith(ingest.prefix)) return proxyIngest(request, env, url, path, ingest);
  }
  if (path.startsWith(WELL_KNOWN.prefix)) return serveWellKnown(request, env, path, rawPath);

  if (SOURCE_MAP_PATTERN.test(path)) return notFound();

  if (IMMUTABLE.prefixes.some((prefix) => path.startsWith(prefix))) {
    return serveImmutable(request, env, rawPath);
  }
  return serveDocument(request, env, rawPath);
}

/**
 * nginx matches on the decoded, normalized URI. URL() already resolves dot
 * segments; this decodes percent-escapes and merges duplicate slashes.
 * Returns null for an undecodable path (nginx answers 400).
 */
export function normalizePath(rawPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  return decoded.replace(/\/{2,}/g, "/");
}

async function fetchAsset(request, env, assetPath) {
  const assetUrl = new URL(request.url);
  assetUrl.pathname = assetPath;
  assetUrl.search = "";
  // Keep the method and conditional headers so the binding can answer
  // HEAD and 304 the way nginx does.
  const response = await env.ASSETS.fetch(new Request(assetUrl, request));
  return response.status === 404 ? null : response;
}

function withHeaders(response, headers, { onSuccessOnly = {} } = {}) {
  const out = new Response(response.body, response);
  for (const [name, value] of Object.entries(headers)) out.headers.set(name, value);
  // nginx add_header without `always` applies to 2xx and 3xx only.
  if (response.status < 400) {
    for (const [name, value] of Object.entries(onSuccessOnly)) out.headers.set(name, value);
  }
  return out;
}

function expiresHeader(seconds) {
  return new Date(Date.now() + seconds * 1000).toUTCString();
}

async function serveExactFile(request, env, path, spec) {
  const response = await fetchAsset(request, env, path);
  if (!response) return notFound();
  const success = { "Content-Type": spec.contentType, "Cache-Control": spec.cacheControl };
  if (spec.expiresSeconds) success.Expires = expiresHeader(spec.expiresSeconds);
  return withHeaders(response, { "X-Content-Type-Options": NOSNIFF }, { onSuccessOnly: success });
}

async function serveWellKnown(request, env, path, rawPath) {
  const response = await fetchAsset(request, env, rawPath);
  if (!response) return notFound();
  const lastSegment = path.slice(path.lastIndexOf("/") + 1);
  const success = { "Cache-Control": WELL_KNOWN.cacheControl };
  // nginx's default_type only applies when the extension maps to nothing.
  if (!lastSegment.includes(".")) success["Content-Type"] = WELL_KNOWN.extensionlessContentType;
  return withHeaders(response, { "X-Content-Type-Options": NOSNIFF }, { onSuccessOnly: success });
}

async function serveImmutable(request, env, path) {
  const response = await fetchAsset(request, env, path);
  const always = { "X-Content-Type-Options": NOSNIFF, "Strict-Transport-Security": HSTS };
  if (!response) return withHeaders(notFound(), always);
  return withHeaders(response, always, {
    onSuccessOnly: {
      "Cache-Control": IMMUTABLE.cacheControl,
      Expires: expiresHeader(IMMUTABLE.expiresSeconds),
    },
  });
}

/** `try_files $uri $uri/ $uri.html /index.html` with the document headers. */
export function documentCandidates(path) {
  if (path.endsWith("/")) {
    const base = path.slice(0, -1);
    return [`${path}index.html`, ...(base ? [`${base}.html`] : []), SPA_SHELL];
  }
  return [path, `${path}/index.html`, `${path}.html`, SPA_SHELL];
}

async function serveDocument(request, env, path) {
  for (const candidate of documentCandidates(path)) {
    const response = await fetchAsset(request, env, candidate);
    if (response) {
      return withHeaders(response, documentHeaders(), { onSuccessOnly: { "Cache-Control": "no-cache" } });
    }
  }
  return withHeaders(notFound(), documentHeaders());
}

function forwardedHeaders(request) {
  const headers = new Headers();
  for (const [name, value] of request.headers) {
    const lower = name.toLowerCase();
    // A Cloudflare-fronted upstream rejects client-supplied cf-* headers.
    if (HOP_BY_HOP.has(lower) || lower.startsWith("cf-")) continue;
    headers.set(name, value);
  }
  // nginx $proxy_add_x_forwarded_for: the inbound list plus the client.
  const client = request.headers.get("cf-connecting-ip");
  if (client) {
    const prior = request.headers.get("x-forwarded-for");
    headers.set("X-Forwarded-For", prior ? `${prior}, ${client}` : client);
  }
  return headers;
}

async function proxyAuthHelper(request, env, url) {
  const host = env.FIREBASE_HELPER_HOST ?? "";
  const always = {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": NOSNIFF,
    "Strict-Transport-Security": HSTS,
    "Content-Security-Policy": AUTH_HELPER_CSP,
  };
  if (!FIREBASE_HELPER_HOST_PATTERN.test(host)) {
    // The image refuses to build without a valid host; the Worker fails closed.
    return withHeaders(plainStatus(503, "Service Unavailable"), always);
  }
  const target = `https://${host}${url.pathname}${url.search}`;
  const upstream = await fetch(target, {
    method: request.method,
    headers: forwardedHeaders(request),
    body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
    redirect: "manual",
  });
  return withHeaders(upstream, always);
}

async function readCappedBody(request, maxBytes) {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) return { tooLarge: true };
  if (!request.body) return { body: undefined };
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return { tooLarge: true };
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { body };
}

// proxy_pass with a URI replaces the matched prefix of the normalized path.
async function proxyIngest(request, env, url, path, ingest) {
  const client = request.headers.get("cf-connecting-ip") ?? "unknown";
  if (env.INGEST_RATE_LIMITER) {
    const { success } = await env.INGEST_RATE_LIMITER.limit({ key: client });
    if (!success) return plainStatus(503, "Service Unavailable");
  }
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const capped = hasBody ? await readCappedBody(request, INGEST_MAX_BODY_BYTES) : { body: undefined };
  if (capped.tooLarge) return plainStatus(413, "Request Entity Too Large");

  const target = `${ingest.upstream}${encodeURI(path.slice(ingest.prefix.length))}${url.search}`;
  return fetch(target, {
    method: request.method,
    headers: forwardedHeaders(request),
    body: capped.body,
    redirect: "manual",
  });
}

function redirect(location, status) {
  return new Response(null, { status, headers: { Location: location } });
}

function plainStatus(status, text) {
  return new Response(text, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": NOSNIFF },
  });
}

function notFound() {
  return plainStatus(404, "Not Found");
}
