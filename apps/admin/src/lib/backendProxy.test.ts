import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";

import {
  ADMIN_AGENT_HEADER,
  REQUEST_ID_HEADER,
  normalizeRequestId,
} from "@gogocash/contracts";

import { describeError } from "@/redesign/ui/errorCases";

/** A lowercase UUID, the only shape the API reuses (`normalizeRequestId`). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

import {
  MAX_PROXY_BODY_BYTES,
  PUBLIC_BACKEND_PATHS,
  assertProxyBodyWithinLimit,
  buildUpstreamUrl,
  filterOutgoingRequestHeaders,
  isPublicBackendPath,
  proxyToBackend,
  rejectCrossSiteMutation,
  resolveAdminApiBaseURL,
  resolveAdminRuntimeApiUrl,
  resolveUpstreamBaseUrl,
  sessionExpiredResponse,
  upstreamMisconfiguredResponse,
} from "./backendProxy";

describe("resolveUpstreamBaseUrl", () => {
  const keys = [
    "API_URL",
    "NEXT_PUBLIC_API_URL",
    "RAILWAY_ENVIRONMENT",
    "RAILWAY_SERVICE_NAME",
    "RAILWAY_PROJECT_ID",
  ] as const;
  const original = Object.fromEntries(
    keys.map((key) => [key, process.env[key]]),
  );

  afterEach(() => {
    for (const key of keys) {
      const value = original[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("given API_URL > then prefers the server-only upstream", () => {
    delete process.env.RAILWAY_ENVIRONMENT;
    delete process.env.RAILWAY_SERVICE_NAME;
    delete process.env.RAILWAY_PROJECT_ID;
    process.env.API_URL = "http://api.internal.example:8080/";
    process.env.NEXT_PUBLIC_API_URL = "https://api.public.example";
    expect(resolveUpstreamBaseUrl()).toBe("http://api.internal.example:8080");
  });

  it("given only NEXT_PUBLIC_API_URL locally > then uses it as upstream", () => {
    delete process.env.RAILWAY_ENVIRONMENT;
    delete process.env.RAILWAY_SERVICE_NAME;
    delete process.env.RAILWAY_PROJECT_ID;
    delete process.env.API_URL;
    process.env.NEXT_PUBLIC_API_URL = "http://localhost:8080/";
    expect(resolveUpstreamBaseUrl()).toBe("http://localhost:8080");
  });

  it("given a blank private URL locally > then falls back to the configured public URL", () => {
    delete process.env.RAILWAY_ENVIRONMENT;
    delete process.env.RAILWAY_SERVICE_NAME;
    delete process.env.RAILWAY_PROJECT_ID;
    process.env.API_URL = "   ";
    process.env.NEXT_PUBLIC_API_URL = "http://localhost:8080/";
    expect(resolveUpstreamBaseUrl()).toBe("http://localhost:8080");
  });

  it("given Railway without API_URL > then returns null (no public fallback)", () => {
    process.env.RAILWAY_ENVIRONMENT = "production";
    delete process.env.API_URL;
    process.env.NEXT_PUBLIC_API_URL = "https://api-beta.gogocash.co";
    expect(resolveUpstreamBaseUrl()).toBeNull();
  });

  it("given API_URL on *.up.railway.app > then returns null", () => {
    delete process.env.RAILWAY_ENVIRONMENT;
    process.env.API_URL = "https://gogocash-api-production.up.railway.app";
    process.env.NEXT_PUBLIC_API_URL = "https://api-beta.gogocash.co";
    expect(resolveUpstreamBaseUrl()).toBeNull();
  });

  it("given no upstream env > then returns null", () => {
    delete process.env.RAILWAY_ENVIRONMENT;
    delete process.env.RAILWAY_SERVICE_NAME;
    delete process.env.RAILWAY_PROJECT_ID;
    delete process.env.API_URL;
    delete process.env.NEXT_PUBLIC_API_URL;
    expect(resolveUpstreamBaseUrl()).toBeNull();
  });
});

describe("buildUpstreamUrl", () => {
  it("given path segments and search > then joins under the upstream base", () => {
    expect(
      buildUpstreamUrl(
        "http://localhost:8080",
        ["admin", "withdraw-all"],
        "?page=1",
      ),
    ).toBe("http://localhost:8080/admin/withdraw-all?page=1");
  });
});

describe("resolveAdminApiBaseURL", () => {
  it("given browser + real API > then returns same-origin BFF base", () => {
    expect(
      resolveAdminApiBaseURL({
        realApiUrl: "http://localhost:8080",
        isBrowser: true,
      }),
    ).toBe("/api/backend");
  });

  it("given server + real API > then returns absolute Nest base for authorize", () => {
    expect(
      resolveAdminApiBaseURL({
        realApiUrl: "http://localhost:8080/",
        isBrowser: false,
      }),
    ).toBe("http://localhost:8080");
  });

  it("given mock mode in browser > then returns /api/mock", () => {
    expect(
      resolveAdminApiBaseURL({
        realApiUrl: undefined,
        isBrowser: true,
      }),
    ).toBe("/api/mock");
  });
});

describe("resolveAdminRuntimeApiUrl", () => {
  it("given server runtime API_URL > then it wins over a preview-baked public URL", () => {
    expect(
      resolveAdminRuntimeApiUrl({
        isBrowser: false,
        publicApiUrl: "https://preview-api.example",
        serverApiUrl: "http://staging-api.railway.internal:8080",
      }),
    ).toBe("http://staging-api.railway.internal:8080");
  });

  it("given a browser > then it ignores the private server URL", () => {
    expect(
      resolveAdminRuntimeApiUrl({
        isBrowser: true,
        publicApiUrl: "https://api-staging.example",
        serverApiUrl: "http://staging-api.railway.internal:8080",
      }),
    ).toBe("https://api-staging.example");
  });

  it("given no server API_URL > then server rendering falls back to the public URL", () => {
    expect(
      resolveAdminRuntimeApiUrl({
        isBrowser: false,
        publicApiUrl: "https://api-staging.example",
        serverApiUrl: undefined,
      }),
    ).toBe("https://api-staging.example");
  });

  it("given a whitespace-only public URL > then treats it as unconfigured", () => {
    expect(
      resolveAdminRuntimeApiUrl({
        isBrowser: true,
        publicApiUrl: "   ",
        serverApiUrl: undefined,
      }),
    ).toBeUndefined();
  });
});

describe("filterOutgoingRequestHeaders", () => {
  it("given client Authorization > then strips it and hop-by-hop headers", () => {
    const incoming = new Headers({
      Authorization: "Bearer stolen-client-token",
      "Content-Type": "multipart/form-data; boundary=abc",
      Accept: "application/json",
      Connection: "keep-alive",
      Host: "admin.example",
      Cookie: "next-auth.session-token=secret",
      "X-Expected-Admin-Id": "admin-1",
    });

    const outgoing = filterOutgoingRequestHeaders(incoming);

    expect(outgoing.get("Authorization")).toBeNull();
    expect(outgoing.get("Cookie")).toBeNull();
    expect(outgoing.get("Connection")).toBeNull();
    expect(outgoing.get("Host")).toBeNull();
    expect(outgoing.get("Content-Type")).toBe(
      "multipart/form-data; boundary=abc",
    );
    expect(outgoing.get("Accept")).toBe("application/json");
    expect(outgoing.get("X-Expected-Admin-Id")).toBe("admin-1");
  });

  it("given the WebMCP agent header > then forwards it to the API unchanged (#5706 S17)", () => {
    // The API stamps `via: webmcp` on the read entry from this header, so the
    // proxy must pass it through. It grants nothing upstream.
    const incoming = new Headers({
      Accept: "application/json",
      [ADMIN_AGENT_HEADER]: "webmcp",
    });

    const outgoing = filterOutgoingRequestHeaders(incoming);

    expect(outgoing.get(ADMIN_AGENT_HEADER)).toBe("webmcp");
  });

  // #5862 A-1: the browser never chooses the id the API logs; the proxy mints
  // its own in proxyToBackend.
  it("given a UUID x-request-id > then never forwards it, so the browser cannot choose the API's id (#5862 A-1)", () => {
    const incoming = new Headers({
      "X-Request-Id": "3F2B8C1E-9D4A-4E6B-8A7C-1D2E3F4A5B6C",
      Accept: "application/json",
    });

    const outgoing = filterOutgoingRequestHeaders(incoming);

    expect(outgoing.get(REQUEST_ID_HEADER)).toBeNull();
    expect(outgoing.get("Accept")).toBe("application/json");
  });

  it.each([
    ["free text", "hello-world"],
    ["an email address", "somchai.jaidee@example.com"],
    ["a forged log line", "x level=error msg=forged"],
    [
      "two ids joined",
      "3f2b8c1e-9d4a-4e6b-8a7c-1d2e3f4a5b6c, 3f2b8c1e-9d4a-4e6b-8a7c-1d2e3f4a5b6c",
    ],
  ])(
    "given an x-request-id that is %s > then drops it, so the API makes its own (#5710 E2)",
    (_label, value) => {
      const outgoing = filterOutgoingRequestHeaders(
        new Headers({ "X-Request-Id": value, Accept: "application/json" }),
      );

      expect(outgoing.get(REQUEST_ID_HEADER)).toBeNull();
      expect(outgoing.get("Accept")).toBe("application/json");
    },
  );

  it("given Cloudflare edge headers on the inbound request > then strips them from the upstream request", () => {
    // When the admin domain is Cloudflare-proxied, the inbound request carries
    // cf-* headers. Forwarding them to a Cloudflare-proxied upstream makes
    // Cloudflare reject the request as header spoofing (error 1000, a
    // message-less 403) — CF-Connecting-IP alone is enough to trigger it.
    const incoming = new Headers({
      Accept: "application/json",
      "CF-Connecting-IP": "184.22.25.10",
      "CF-Ray": "a1da780ec86af8dc-SIN",
      "CF-Visitor": '{"scheme":"https"}',
      "CF-IPCountry": "TH",
      "CDN-Loop": "cloudflare; loops=1",
      "True-Client-IP": "184.22.25.10",
    });

    const outgoing = filterOutgoingRequestHeaders(incoming);

    expect(outgoing.get("CF-Connecting-IP")).toBeNull();
    expect(outgoing.get("CF-Ray")).toBeNull();
    expect(outgoing.get("CF-Visitor")).toBeNull();
    expect(outgoing.get("CF-IPCountry")).toBeNull();
    expect(outgoing.get("CDN-Loop")).toBeNull();
    expect(outgoing.get("True-Client-IP")).toBeNull();
    expect(outgoing.get("Accept")).toBe("application/json");
  });
});

describe("assertProxyBodyWithinLimit", () => {
  it("given Content-Length over the cap > then returns 413", () => {
    const headers = new Headers({
      "content-length": String(MAX_PROXY_BODY_BYTES + 1),
    });
    const rejected = assertProxyBodyWithinLimit(headers, null);
    expect(rejected?.status).toBe(413);
  });

  it("given buffered body over the cap > then returns 413", () => {
    const body = new ArrayBuffer(MAX_PROXY_BODY_BYTES + 1);
    const rejected = assertProxyBodyWithinLimit(new Headers(), body);
    expect(rejected?.status).toBe(413);
  });

  it("given an oversized upload > then the message is plain, actionable, and names the size limit", async () => {
    const headers = new Headers({
      "content-length": String(MAX_PROXY_BODY_BYTES + 1),
    });
    const rejected = assertProxyBodyWithinLimit(headers, null);
    expect(await rejected?.json()).toEqual({
      message:
        "The file you're uploading is too large. Please use a smaller file (under 32 MB).",
    });
  });

  it("given body within the cap > then returns null", () => {
    const body = new ArrayBuffer(16);
    expect(assertProxyBodyWithinLimit(new Headers(), body)).toBeNull();
  });

  it("#487 given Content-Length larger than the buffered body > then returns 413", async () => {
    const headers = new Headers({ "content-length": "1000" });
    const body = new ArrayBuffer(100);
    const rejected = assertProxyBodyWithinLimit(headers, body);
    expect(rejected?.status).toBe(413);
    expect(await rejected?.json()).toMatchObject({
      message: expect.stringMatching(/cut off|under 32 MB/i),
    });
  });
});

describe("sessionExpiredResponse", () => {
  // The BFF answers missing/expired NextAuth sessions itself (no upstream
  // call); the axios client keys its sign-in redirect off this 401.
  it("given a missing session > then returns 401 with the session-expired message", async () => {
    const response = sessionExpiredResponse();

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      message: "Session expired. Please sign in again.",
    });
  });
});

describe("proxyToBackend", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("given no access token > then returns the session-expired 401 and does not call upstream", async () => {
    const fetchImpl = vi.fn();

    const response = await proxyToBackend({
      method: "GET",
      pathSegments: ["offer", "admin"],
      search: "?limit=10",
      requestHeaders: new Headers({ Authorization: "Bearer forged" }),
      body: null,
      accessToken: null,
      upstreamBase: "http://localhost:8080",
      fetchImpl,
    });

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      message: "Session expired. Please sign in again.",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("given a JWT access token > then attaches Bearer from the server token only", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const response = await proxyToBackend({
      method: "GET",
      pathSegments: ["offer", "admin"],
      search: "?limit=10",
      requestHeaders: new Headers({
        Authorization: "Bearer forged-from-browser",
        Accept: "application/json",
      }),
      body: null,
      accessToken: "server-jwt",
      upstreamBase: "http://localhost:8080",
      fetchImpl,
    });

    expect(response.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as [
      string,
      RequestInit & { headers: Headers },
    ];
    expect(url).toBe("http://localhost:8080/offer/admin?limit=10");
    expect(init.method).toBe("GET");
    const headers = new Headers(init.headers);
    expect(headers.get("Authorization")).toBe("Bearer server-jwt");
    expect(headers.get("Accept")).toBe("application/json");
  });

  it("given a protected media GET > then preserves the encoded ref and attaches the server JWT", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response("image-bytes", {
        status: 200,
        headers: { "Content-Type": "image/png" },
      }),
    );
    const encodedRef = encodeURIComponent(
      "https://storage.googleapis.com/gogocash/withdraw-slips/slip.png",
    );

    const response = await proxyToBackend({
      method: "GET",
      pathSegments: ["admin", "stored-media", "stream"],
      search: `?ref=${encodedRef}`,
      requestHeaders: new Headers(),
      body: null,
      accessToken: "server-jwt",
      upstreamBase: "http://gogocash-api.railway.internal:8080",
      fetchImpl,
    });

    expect(response.status).toBe(200);
    const [url, init] = fetchImpl.mock.calls[0] as [
      string,
      RequestInit & { headers: Headers },
    ];
    expect(url).toBe(
      `http://gogocash-api.railway.internal:8080/admin/stored-media/stream?ref=${encodedRef}`,
    );
    expect(new Headers(init.headers).get("Authorization")).toBe(
      "Bearer server-jwt",
    );
  });

  it("given multipart POST body > then forwards body and content-type", async () => {
    const body = new TextEncoder().encode("form-bytes").buffer;
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ ok: true }), { status: 201 }),
      );

    await proxyToBackend({
      method: "POST",
      pathSegments: ["offer"],
      search: "",
      requestHeaders: new Headers({
        "Content-Type": "multipart/form-data; boundary=xyz",
      }),
      body,
      accessToken: "server-jwt",
      upstreamBase: "http://localhost:8080",
      fetchImpl,
    });

    const [, init] = fetchImpl.mock.calls[0] as [
      string,
      RequestInit & { headers: Headers; body?: ArrayBuffer },
    ];
    expect(init.method).toBe("POST");
    expect(init.body).toBe(body);
    const headers = new Headers(init.headers);
    expect(headers.get("Content-Type")).toBe(
      "multipart/form-data; boundary=xyz",
    );
    expect(headers.get("Authorization")).toBe("Bearer server-jwt");
  });
});

describe("isPublicBackendPath", () => {
  it("accepts each declared public path exactly", () => {
    expect(isPublicBackendPath(["admin", "forgot-password"])).toBe(true);
    expect(isPublicBackendPath(["admin", "reset-password"])).toBe(true);
    expect(isPublicBackendPath(["admin", "accept-invite"])).toBe(true);
  });

  it("covers every entry in PUBLIC_BACKEND_PATHS", () => {
    for (const path of PUBLIC_BACKEND_PATHS) {
      expect(isPublicBackendPath(path.split("/"))).toBe(true);
    }
  });

  it("rejects a near-miss suffix rather than prefix-matching", () => {
    expect(isPublicBackendPath(["admin", "forgot-password-x"])).toBe(false);
    expect(isPublicBackendPath(["admin", "reset-passwords"])).toBe(false);
  });

  it("rejects partial and over-long paths", () => {
    expect(isPublicBackendPath(["admin"])).toBe(false);
    expect(isPublicBackendPath(["admin", "forgot-password", "extra"])).toBe(
      false,
    );
    expect(isPublicBackendPath([])).toBe(false);
  });

  it("is case-sensitive", () => {
    expect(isPublicBackendPath(["Admin", "Forgot-Password"])).toBe(false);
    expect(isPublicBackendPath(["ADMIN", "FORGOT-PASSWORD"])).toBe(false);
  });

  it("rejects traversal, empty, and separator-bearing segments", () => {
    expect(isPublicBackendPath(["admin", "..", "forgot-password"])).toBe(false);
    expect(isPublicBackendPath(["admin", "", "forgot-password"])).toBe(false);
    expect(isPublicBackendPath(["admin", "."])).toBe(false);
    expect(isPublicBackendPath(["admin/forgot-password"])).toBe(false);
    expect(isPublicBackendPath(["admin", "forgot-password/../users"])).toBe(
      false,
    );
    expect(isPublicBackendPath(["admin", "forgot-password\\x"])).toBe(false);
  });

  it("rejects non-string segments", () => {
    expect(isPublicBackendPath(["admin", undefined as unknown as string])).toBe(
      false,
    );
  });
});

describe("proxyToBackend — stored files on the admin origin", () => {
  function proxyStoredFile(
    contentType: string,
    body = "x",
    upstreamHeaders: Record<string, string> = {},
  ) {
    return proxyToBackend({
      method: "GET",
      pathSegments: ["admin", "stored-media", "stream"],
      search: "?ref=withdraw-slips%2Fa",
      requestHeaders: new Headers(),
      body: null,
      accessToken: "server-jwt",
      upstreamBase: "http://localhost:8080",
      fetchImpl: vi.fn().mockResolvedValue(
        new Response(body, {
          status: 200,
          headers: { "Content-Type": contentType, ...upstreamHeaders },
        }),
      ),
    });
  }

  it.each([
    "text/html; charset=utf-8",
    "image/svg+xml",
    "application/xhtml+xml",
    "text/javascript",
    "application/javascript",
    "application/xml",
  ])(
    "given an uploaded %s file > then it downloads in a sandbox instead of running as the viewing admin",
    async (contentType) => {
      const response = await proxyStoredFile(
        contentType,
        "<script>steal()</script>",
      );

      expect(response.headers.get("Content-Disposition")).toBe("attachment");
      expect(response.headers.get("Content-Security-Policy")).toBe(
        "sandbox; default-src 'none'; frame-ancestors 'none'",
      );
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    },
  );

  it.each([
    "application/json",
    "image/png",
    "image/jpeg",
    "application/pdf",
    "text/csv",
  ])(
    "given a %s response > then it is passed through inline, framed by no one, never MIME-sniffed",
    async (contentType) => {
      const response = await proxyStoredFile(contentType);

      expect(response.headers.get("Content-Disposition")).toBeNull();
      expect(response.headers.get("Content-Security-Policy")).toBe(
        "frame-ancestors 'none'",
      );
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    },
  );

  it.each([
    "application/rss+xml",
    "application/atom+xml",
    "text/xsl",
    "application/octet-stream",
  ])(
    "given an uploaded %s file > then it downloads in a sandbox, since only the inline-safe types are served inline",
    async (contentType) => {
      const response = await proxyStoredFile(
        contentType,
        "<script>steal()</script>",
      );

      expect(response.headers.get("Content-Disposition")).toBe("attachment");
      expect(response.headers.get("Content-Security-Policy")).toBe(
        "sandbox; default-src 'none'; frame-ancestors 'none'",
      );
    },
  );

  it.each([
    "image/png;, text/html",
    "image/png ;, text/html",
    'image/png; x=",", text/html',
  ])(
    "given a comma-separated content type %s > then it downloads in a sandbox, since a browser may read the last type in the list",
    async (contentType) => {
      const response = await proxyStoredFile(
        contentType,
        "<script>steal()</script>",
      );

      expect(response.headers.get("Content-Disposition")).toBe("attachment");
      expect(response.headers.get("Content-Security-Policy")).toBe(
        "sandbox; default-src 'none'; frame-ancestors 'none'",
      );
    },
  );

  it("given an uploaded file with no content type > then it downloads in a sandbox", async () => {
    const response = await proxyStoredFile("", "<script>steal()</script>");

    expect(response.headers.get("Content-Disposition")).toBe("attachment");
    expect(response.headers.get("Content-Security-Policy")).toBe(
      "sandbox; default-src 'none'; frame-ancestors 'none'",
    );
  });

  it("given an upload that already downloads > then its disposition and filename pass through, still sandboxed", async () => {
    const response = await proxyStoredFile(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "PK",
      { "Content-Disposition": 'attachment; filename="report.xlsx"' },
    );

    expect(response.headers.get("Content-Disposition")).toBe(
      'attachment; filename="report.xlsx"',
    );
    expect(response.headers.get("Content-Security-Policy")).toBe(
      "sandbox; default-src 'none'; frame-ancestors 'none'",
    );
  });

  it("given an active type that the upstream marks inline > then the proxy replaces inline with attachment", async () => {
    const response = await proxyStoredFile(
      "text/html; charset=utf-8",
      "<script>steal()</script>",
      { "Content-Disposition": 'inline; filename="page.html"' },
    );

    expect(response.headers.get("Content-Disposition")).toBe("attachment");
    expect(response.headers.get("Content-Security-Policy")).toBe(
      "sandbox; default-src 'none'; frame-ancestors 'none'",
    );
  });

  // #3632: the shared header helper now sets a CSP on every response it builds,
  // and a proxied file starts from the upstream's headers. The sandbox must
  // still win over both the helper's value and a policy the upstream sent.
  it("given an upstream that sends its own CSP > then a non-inline file still gets the sandbox (#3632)", async () => {
    const response = await proxyStoredFile("text/html; charset=utf-8", "x", {
      "Content-Security-Policy": "default-src *; frame-ancestors *",
    });

    expect(response.headers.get("Content-Security-Policy")).toBe(
      "sandbox; default-src 'none'; frame-ancestors 'none'",
    );
  });
});

describe("proxyToBackend — public paths", () => {
  it("forwards without a token when allowUnauthenticated is set", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response("{}", { status: 200 }));

    const response = await proxyToBackend({
      method: "POST",
      pathSegments: ["admin", "forgot-password"],
      search: "",
      requestHeaders: new Headers({ "Content-Type": "application/json" }),
      body: new TextEncoder().encode('{"email":"a@b.co"}')
        .buffer as ArrayBuffer,
      accessToken: null,
      upstreamBase: "http://localhost:8080",
      fetchImpl,
      allowUnauthenticated: true,
    });

    expect(response.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).get("Authorization")).toBeNull();
  });

  it("strips a browser-supplied Authorization header on a public path", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response("{}", { status: 200 }));

    await proxyToBackend({
      method: "POST",
      pathSegments: ["admin", "forgot-password"],
      search: "",
      requestHeaders: new Headers({ Authorization: "Bearer forged" }),
      body: null,
      accessToken: null,
      upstreamBase: "http://localhost:8080",
      fetchImpl,
      allowUnauthenticated: true,
    });

    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).get("Authorization")).toBeNull();
  });

  it("still 401s a token-less request when allowUnauthenticated is absent", async () => {
    const fetchImpl = vi.fn();

    const response = await proxyToBackend({
      method: "POST",
      pathSegments: ["admin", "forgot-password"],
      search: "",
      requestHeaders: new Headers(),
      body: null,
      accessToken: null,
      upstreamBase: "http://localhost:8080",
      fetchImpl,
    });

    expect(response.status).toBe(401);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("rejectCrossSiteMutation", () => {
  // The session cookie is SameSite=Lax, which stops other SITES but not sibling
  // *.gogocash.co hosts: any subdomain serving attacker script could POST
  // /api/backend/admin/invite with the operator's cookie attached.
  const headers = (entries: Record<string, string>) => new Headers(entries);

  it("given a same-origin browser mutation > lets it through", () => {
    expect(
      rejectCrossSiteMutation(
        "POST",
        headers({ "sec-fetch-site": "same-origin", host: "admin.gogocash.co" }),
      ),
    ).toBeNull();
  });

  it.each(["same-site", "cross-site"])(
    "given a %s mutation > refuses it with 403 before reading the body",
    async (site) => {
      const res = rejectCrossSiteMutation(
        "POST",
        headers({ "sec-fetch-site": site, host: "admin.gogocash.co" }),
      );
      expect(res?.status).toBe(403);
    },
  );

  it("given no Sec-Fetch-Site but a foreign Origin > refuses it", () => {
    const res = rejectCrossSiteMutation(
      "PATCH",
      headers({
        origin: "https://app.gogocash.co",
        host: "admin.gogocash.co",
      }),
    );
    expect(res?.status).toBe(403);
  });

  it("given no Sec-Fetch-Site and a matching Origin > lets it through", () => {
    expect(
      rejectCrossSiteMutation(
        "DELETE",
        headers({
          origin: "https://admin.gogocash.co",
          host: "admin.gogocash.co",
        }),
      ),
    ).toBeNull();
  });

  it.each([
    ["a proxy-appended host list", "admin.gogocash.co, admin.gogocash.co"],
    ["an explicit default port", "admin.gogocash.co:443"],
    ["a differently-cased host", "Admin.GoGoCash.co"],
  ])(
    "given no Sec-Fetch-Site and %s > still treats the matching Origin as same-origin",
    (_label, host) => {
      expect(
        rejectCrossSiteMutation(
          "POST",
          headers({
            origin: "https://admin.gogocash.co",
            "x-forwarded-host": host,
          }),
        ),
      ).toBeNull();
    },
  );

  // Some legacy superadmin API routes still change state on GET (for example
  // /point/save-points), and the BFF attaches the operator's bearer to every
  // forwarded GET. A sibling *.gogocash.co page could trigger them, so reads
  // from another site are refused too.
  it.each(["cross-site", "same-site"])(
    "given a GET with sec-fetch-site %s > refuses it",
    (site) => {
      const res = rejectCrossSiteMutation(
        "GET",
        headers({ "sec-fetch-site": site }),
      );
      expect(res?.status).toBe(403);
    },
  );

  it.each(["same-origin", "none"])(
    "given a GET with sec-fetch-site %s > lets it through",
    (site) => {
      expect(
        rejectCrossSiteMutation("GET", headers({ "sec-fetch-site": site })),
      ).toBeNull();
    },
  );

  it("given a GET with no fetch metadata > lets it through", () => {
    expect(rejectCrossSiteMutation("GET", headers({}))).toBeNull();
  });

  it("given a HEAD > applies the same read check as GET", () => {
    expect(
      rejectCrossSiteMutation(
        "HEAD",
        headers({ "sec-fetch-site": "cross-site" }),
      )?.status,
    ).toBe(403);
    expect(
      rejectCrossSiteMutation(
        "HEAD",
        headers({ "sec-fetch-site": "same-origin" }),
      ),
    ).toBeNull();
  });

  it("given an OPTIONS preflight from another site > lets it through", () => {
    expect(
      rejectCrossSiteMutation(
        "OPTIONS",
        headers({ "sec-fetch-site": "cross-site" }),
      ),
    ).toBeNull();
  });

  it("given neither header (a non-browser caller) > lets it through — CSRF needs a browser", () => {
    expect(rejectCrossSiteMutation("POST", headers({}))).toBeNull();
  });
});

describe("proxyToBackend — admin forwarder (FE-1)", () => {
  const original = process.env.ADMIN_FORWARDER_SECRET;

  afterEach(() => {
    if (original === undefined) delete process.env.ADMIN_FORWARDER_SECRET;
    else process.env.ADMIN_FORWARDER_SECRET = original;
  });

  const forwardFrom = async (requestHeaders: Headers) => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response("{}", { status: 200 }));
    await proxyToBackend({
      method: "POST",
      pathSegments: ["admin", "forgot-password"],
      search: "",
      requestHeaders,
      body: null,
      accessToken: null,
      upstreamBase: "http://localhost:8080",
      fetchImpl,
      allowUnauthenticated: true,
    });
    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    return new Headers(init.headers);
  };

  it("given the secret > then forwards Railway's client IP under it", async () => {
    process.env.ADMIN_FORWARDER_SECRET = "forwarder-secret";

    const sent = await forwardFrom(new Headers({ "X-Real-IP": "203.0.113.7" }));

    expect(sent.get("x-admin-forwarder")).toBe("forwarder-secret");
    expect(sent.get("x-admin-client-ip")).toBe("203.0.113.7");
  });

  it("given a browser that forges the forwarder headers > then they never reach the API", async () => {
    delete process.env.ADMIN_FORWARDER_SECRET;

    const sent = await forwardFrom(
      new Headers({
        "x-admin-forwarder": "guess",
        "x-admin-client-ip": "1.1.1.1",
      }),
    );

    expect(sent.get("x-admin-forwarder")).toBeNull();
    expect(sent.get("x-admin-client-ip")).toBeNull();
  });

  it("given the secret and a forged client IP > then the observed IP wins", async () => {
    process.env.ADMIN_FORWARDER_SECRET = "forwarder-secret";

    const sent = await forwardFrom(
      new Headers({ "x-admin-client-ip": "1.1.1.1", "X-Real-IP": "9.9.9.9" }),
    );

    expect(sent.get("x-admin-client-ip")).toBe("9.9.9.9");
  });
});

describe("BFF response privacy", () => {
  const proxyArgs = {
    method: "GET",
    pathSegments: ["synthetic", "private"],
    search: "",
    requestHeaders: new Headers(),
    body: null,
    accessToken: "synthetic-server-jwt",
    upstreamBase: "http://127.0.0.1:8080",
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([200, 401, 403, 503])(
    "strips every upstream cookie and prevents private response caching at status %i",
    async (status) => {
      const headers = new Headers({
        "Cache-Control": "public, max-age=3600, s-maxage=3600",
        "CDN-Cache-Control": "public, max-age=3600",
        "Cloudflare-CDN-Cache-Control": "public, max-age=3600",
        "Surrogate-Control": "max-age=3600",
        Expires: "Thu, 01 Jan 2099 00:00:00 GMT",
        "Content-Type": "application/json",
        "X-Request-Id": "synthetic-upstream-request",
      });
      headers.append("Set-Cookie", "admin_refresh_token=synthetic; HttpOnly");
      headers.append(
        "Set-Cookie",
        "next-auth.session-token=synthetic; HttpOnly",
      );
      const fetchImpl = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: "synthetic private result" }), {
          status,
          headers,
        }),
      );
      const response = await proxyToBackend({ ...proxyArgs, fetchImpl });

      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({
        message: "synthetic private result",
      });
      expect(response.headers.get("Set-Cookie")).toBeNull();
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(response.headers.get("CDN-Cache-Control")).toBe("no-store");
      expect(
        response.headers.get("Cloudflare-CDN-Cache-Control") ?? "",
      ).not.toMatch(/public|max-age/);
      expect(response.headers.get("Surrogate-Control") ?? "").not.toMatch(
        /max-age/,
      );
      expect(response.headers.get("Expires")).toBeNull();
      expect(response.headers.get("X-Request-Id")).toBe(
        "synthetic-upstream-request",
      );
      expect(fetchImpl.mock.calls[0][1].cache).toBe("no-store");
    },
  );

  it.each([200, 403, 500, 502])(
    "at status %i: an id the proxy made goes up, never the browser's, and the API's comes back (#5862 A-1)",
    async (status) => {
      const browserId = "0a1b2c3d-4e5f-4a6b-9c8d-7e6f5a4b3c2d";
      const answered = "3f2b8c1e-9d4a-4e6b-8a7c-1d2e3f4a5b6c";
      const fetchImpl = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: "synthetic" }), {
          status,
          headers: {
            "Content-Type": "application/json",
            "X-Request-Id": answered,
          },
        }),
      );

      const response = await proxyToBackend({
        ...proxyArgs,
        requestHeaders: new Headers({ "X-Request-Id": browserId }),
        fetchImpl,
      });

      const upstreamHeaders = fetchImpl.mock.calls[0][1].headers as Headers;
      const sent = upstreamHeaders.get(REQUEST_ID_HEADER);
      expect(sent).toMatch(UUID);
      expect(sent).not.toBe(browserId);
      expect(response.status).toBe(status);
      expect(response.headers.get(REQUEST_ID_HEADER)).toBe(answered);
    },
  );

  it("makes an id when the browser sent none, sends it up, and puts it on an answer the API never wrote (an edge 504) (#5710 review round 1, L2)", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response("upstream timed out", { status: 504 }));

    const response = await proxyToBackend({ ...proxyArgs, fetchImpl });

    const sent = (fetchImpl.mock.calls[0][1].headers as Headers).get(
      REQUEST_ID_HEADER,
    );
    expect(sent).toMatch(UUID);
    expect(normalizeRequestId(sent)).toBe(sent);
    expect(response.status).toBe(504);
    expect(response.headers.get(REQUEST_ID_HEADER)).toBe(sent);
  });

  it("makes a new id for every request", async () => {
    const fetchImpl = vi
      .fn()
      .mockImplementation(async () => new Response("{}", { status: 200 }));

    await proxyToBackend({ ...proxyArgs, fetchImpl });
    await proxyToBackend({ ...proxyArgs, fetchImpl });

    const [first, second] = fetchImpl.mock.calls.map(([, init]) =>
      (init.headers as Headers).get(REQUEST_ID_HEADER),
    );
    expect(first).toMatch(UUID);
    expect(second).toMatch(UUID);
    expect(first).not.toBe(second);
  });

  it("puts the id it made, never the browser's, on an answer the API never wrote (#5862 A-1)", async () => {
    const browserId = "0a1b2c3d-4e5f-4a6b-9c8d-7e6f5a4b3c2d";
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response("bad gateway", { status: 502 }));

    const response = await proxyToBackend({
      ...proxyArgs,
      requestHeaders: new Headers({ "X-Request-Id": browserId }),
      fetchImpl,
    });

    const sent = (fetchImpl.mock.calls[0][1].headers as Headers).get(
      REQUEST_ID_HEADER,
    );
    expect(sent).toMatch(UUID);
    expect(sent).not.toBe(browserId);
    expect(response.headers.get(REQUEST_ID_HEADER)).toBe(sent);
  });

  it("a fetch that fails > the BFF's own 502 and log line carry the id it made, never the browser's (#5862 A-1)", async () => {
    const browserId = "0a1b2c3d-4e5f-4a6b-9c8d-7e6f5a4b3c2d";
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError("fetch failed"));

    const response = await proxyToBackend({
      ...proxyArgs,
      requestHeaders: new Headers({ "X-Request-Id": browserId }),
      fetchImpl,
    });

    const sent = (fetchImpl.mock.calls[0][1].headers as Headers).get(
      REQUEST_ID_HEADER,
    );
    expect(sent).not.toBe(browserId);
    expect(response.headers.get(REQUEST_ID_HEADER)).toBe(sent);
    expect(String(errorLog.mock.calls[0][0])).not.toContain(browserId);
    errorLog.mockRestore();
  });

  it("a fetch to the API that fails > a private 502 with the id it sent, the id on the BFF's log line, and no words the kit would take for the server's", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchImpl = vi.fn().mockRejectedValue(
      Object.assign(new TypeError("fetch failed"), {
        cause: Object.assign(new Error("connect ECONNREFUSED"), {
          code: "ECONNREFUSED",
        }),
      }),
    );

    const response = await proxyToBackend({
      ...proxyArgs,
      pathSegments: ["admin", "member", "somchai.jaidee@example.com"],
      fetchImpl,
    });

    const sent = (fetchImpl.mock.calls[0][1].headers as Headers).get(
      REQUEST_ID_HEADER,
    );
    expect(sent).toMatch(UUID);
    expect(response.status).toBe(502);
    expect(response.headers.get(REQUEST_ID_HEADER)).toBe(sent);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).not.toHaveProperty("message");
    expect(body).not.toHaveProperty("code");
    const shown = describeError(
      { status: response.status, data: body, headers: response.headers },
      { op: "write" },
    );
    expect(shown.kind).toBe("noAnswer");
    expect(shown.requestId).toBe(sent);
    expect(errorLog).toHaveBeenCalledTimes(1);
    const line = String(errorLog.mock.calls[0][0]);
    expect(line).toContain(`request_id=${sent}`);
    expect(line).toContain("ECONNREFUSED");
    expect(line).not.toContain("somchai");
    expect(line).not.toContain("127.0.0.1");
  });

  it("keeps protected download bytes, range and disposition headers", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(new Uint8Array([83, 89, 78]), {
        status: 206,
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": 'attachment; filename="synthetic.bin"',
          "Content-Range": "bytes 0-2/10",
          "Accept-Ranges": "bytes",
          ETag: '"synthetic-revision"',
        },
      }),
    );
    const response = await proxyToBackend({ ...proxyArgs, fetchImpl });

    expect(response.status).toBe(206);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(
      new Uint8Array([83, 89, 78]),
    );
    expect(response.headers.get("Content-Disposition")).toBe(
      'attachment; filename="synthetic.bin"',
    );
    expect(response.headers.get("Content-Range")).toBe("bytes 0-2/10");
    expect(response.headers.get("Accept-Ranges")).toBe("bytes");
    expect(response.headers.get("ETag")).toBe('"synthetic-revision"');
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("keeps public recovery token-less while stripping cookies and caching", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response("synthetic recovery", {
        headers: {
          "Set-Cookie": "synthetic=1",
          "Cache-Control": "public, max-age=3600",
        },
      }),
    );
    const response = await proxyToBackend({
      ...proxyArgs,
      accessToken: null,
      allowUnauthenticated: true,
      pathSegments: ["admin", "reset-password"],
      fetchImpl,
    });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("synthetic recovery");
    expect(
      new Headers(fetchImpl.mock.calls[0][1].headers).get("Authorization"),
    ).toBeNull();
    expect(response.headers.get("Set-Cookie")).toBeNull();
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("prevents caching of locally generated session, upload and configuration errors", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const responses = [
      sessionExpiredResponse(),
      assertProxyBodyWithinLimit(
        new Headers({ "Content-Length": String(MAX_PROXY_BODY_BYTES + 1) }),
        null,
      ),
      assertProxyBodyWithinLimit(
        new Headers({ "Content-Length": "10" }),
        new ArrayBuffer(1),
      ),
      assertProxyBodyWithinLimit(
        new Headers(),
        new ArrayBuffer(MAX_PROXY_BODY_BYTES + 1),
      ),
      upstreamMisconfiguredResponse({
        ok: false,
        code: "ADMIN_UPSTREAM_MISSING",
        reason: "synthetic configuration",
      }),
      rejectCrossSiteMutation(
        "POST",
        new Headers({ "Sec-Fetch-Site": "same-site" }),
      ),
    ];
    expect(responses.map((r) => r?.status)).toEqual([
      401, 413, 413, 413, 503, 403,
    ]);
    for (const response of responses)
      expect(response?.headers.get("Cache-Control")).toBe("private, no-store");
    vi.restoreAllMocks();
  });

  // #3632: next.config sets no CSP on /api/backend/*, because the proxy sets its
  // own per proxied file. A response the BFF writes itself therefore has no
  // framing policy unless the shared header helper adds one. One row for each.
  type SelfBuiltResponse = [
    name: string,
    status: number,
    build: () => Response | null | Promise<Response>,
  ];
  const SELF_BUILT_RESPONSES: SelfBuiltResponse[] = [
    ["no session", 401, () => sessionExpiredResponse()],
    [
      "a declared length over the cap",
      413,
      () =>
        assertProxyBodyWithinLimit(
          new Headers({ "Content-Length": String(MAX_PROXY_BODY_BYTES + 1) }),
          null,
        ),
    ],
    [
      "a body cut off before its declared length",
      413,
      () =>
        assertProxyBodyWithinLimit(
          new Headers({ "Content-Length": "10" }),
          new ArrayBuffer(1),
        ),
    ],
    [
      "a buffered body over the cap",
      413,
      () =>
        assertProxyBodyWithinLimit(
          new Headers(),
          new ArrayBuffer(MAX_PROXY_BODY_BYTES + 1),
        ),
    ],
    [
      "an upstream that is not configured",
      503,
      () =>
        upstreamMisconfiguredResponse({
          ok: false,
          code: "ADMIN_UPSTREAM_MISSING",
          reason: "synthetic configuration",
        }),
    ],
    [
      "a cross-site mutation",
      403,
      () =>
        rejectCrossSiteMutation(
          "POST",
          new Headers({ "Sec-Fetch-Site": "same-site" }),
        ),
    ],
    [
      "an API that cannot be reached",
      502,
      () =>
        proxyToBackend({
          ...proxyArgs,
          fetchImpl: vi.fn().mockRejectedValue(new TypeError("fetch failed")),
        }),
    ],
  ];

  it.each(SELF_BUILT_RESPONSES)(
    "given %s > then the %i the BFF writes itself forbids framing (#3632)",
    async (_name, status, build) => {
      vi.spyOn(console, "error").mockImplementation(() => {});

      const response = await build();

      expect(response?.status).toBe(status);
      expect(response?.headers.get("Content-Security-Policy")).toBe(
        "frame-ancestors 'none'",
      );
      expect(response?.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(response?.headers.get("Cache-Control")).toBe("private, no-store");
    },
  );
});

describe("BFF request cancellation", () => {
  const proxyArgs = {
    method: "GET",
    pathSegments: ["synthetic", "slow"],
    search: "",
    requestHeaders: new Headers(),
    body: null,
    accessToken: "synthetic-server-jwt",
    upstreamBase: "http://127.0.0.1:8080",
  };

  it("does not start an upstream request after the caller has already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = vi.fn().mockResolvedValue(new Response("synthetic"));
    await expect(
      proxyToBackend({ ...proxyArgs, signal: controller.signal, fetchImpl }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("attaches an AbortSignal timeout bound even when caller omits signal", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response("ok"));
    await proxyToBackend({ ...proxyArgs, fetchImpl });
    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.signal?.aborted).toBe(false);
  });

  it.each([false, true])(
    "aborts a real local upstream connection and cleans up its work (headers sent: %s)",
    async (headersSent) => {
      const controller = new AbortController();
      let markStarted!: () => void;
      let markClosed!: () => void;
      const started = new Promise<void>((r) => {
        markStarted = r;
      });
      const closed = new Promise<void>((r) => {
        markClosed = r;
      });
      let activeWork = 0,
        attempts = 0;
      const server = createServer((_req, res) => {
        attempts++;
        activeWork++;
        // A real stream must stay abortable after proxyToBackend returns headers.
        if (headersSent) {
          res.writeHead(200);
          res.write("synthetic first chunk");
        }
        res.on("close", () => {
          activeWork--;
          markClosed();
        });
        markStarted();
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Synthetic HTTP server did not bind");
      async function withinDeadline<T>(promise: Promise<T>): Promise<T> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          return await Promise.race([
            promise,
            new Promise<never>((_resolve, reject) => {
              timer = setTimeout(
                () =>
                  reject(
                    new Error(
                      "Synthetic upstream cancellation did not complete",
                    ),
                  ),
                1000,
              );
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      }
      try {
        const pending = proxyToBackend({
          ...proxyArgs,
          upstreamBase: `http://127.0.0.1:${address.port}`,
          signal: controller.signal,
        });
        const completed = headersSent
          ? pending.then((response) => response.text())
          : pending;
        // Attach rejection handling before aborting to avoid unhandled rejections.
        const outcome = completed.then(
          () => null,
          (error) => error,
        );
        await withinDeadline(started);
        controller.abort();
        expect(await withinDeadline(outcome)).toMatchObject({
          name: "AbortError",
        });
        await withinDeadline(closed);
        expect(activeWork).toBe(0);
        expect(attempts).toBe(1);
      } finally {
        controller.abort();
        server.closeAllConnections();
        await new Promise<void>((r) => server.close(() => r()));
      }
    },
  );
});
