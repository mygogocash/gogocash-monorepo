import { afterEach, describe, expect, it, vi } from "vitest";

import { EXACT_FILES } from "../../edge/contract.mjs";
import { isSpaShell, probe, sameDirectives } from "../../edge/probe.mjs";
import { handleRequest } from "../../edge/worker.mjs";

/**
 * The read-only contract probe, run against the Worker itself through a fake
 * static-assets binding: it must pass a faithful origin and fail the
 * regressions it exists to catch.
 */
const SHELL =
  '<!doctype html><html><head><script src="/_expo/static/js/web/entry-abc.js" defer></script></head><body><div id="root"></div></body></html>';
const SITE: Record<string, { body: string; type: string }> = {
  "/index.html": { body: SHELL, type: "text/html" },
  "/sw.js": {
    body: "self.addEventListener('push', () => {})",
    type: "text/javascript",
  },
  "/robots.txt": { body: "User-agent: *", type: "text/plain" },
  "/favicon.ico": { body: "ico", type: "image/vnd.microsoft.icon" },
  "/.well-known/apple-app-site-association": {
    body: "{}",
    type: "application/octet-stream",
  },
  "/_expo/static/js/web/entry-abc.js": { body: "js", type: "text/javascript" },
};

function workerFetch(files = SITE) {
  const env = {
    FIREBASE_HELPER_HOST: "gogocash-7518f.firebaseapp.com",
    ASSETS: {
      fetch: async (request: Request) => {
        const file = files[new URL(request.url).pathname];
        if (!file) return new Response("asset missing", { status: 404 });
        return new Response(file.body, {
          status: 200,
          headers: { "Content-Type": file.type },
        });
      },
    },
  };
  return (input: URL | string, init?: RequestInit) =>
    handleRequest(new Request(input, init), env);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("edge probe", () => {
  it("directives > given the same Cache-Control in another order or case > then equal, and a changed max-age is not", () => {
    expect(
      sameDirectives(
        "public, max-age=604800",
        EXACT_FILES["/favicon.ico"].cacheControl,
      ),
    ).toBe(true);
    expect(sameDirectives("No-Cache", "no-cache")).toBe(true);
    expect(sameDirectives("max-age=14400", "no-cache")).toBe(false);
    expect(sameDirectives("", "no-cache")).toBe(false);
  });

  it("shell > given the SPA document or a plain 404 body > then only the document counts as the shell", () => {
    expect(isSpaShell(SHELL)).toBe(true);
    expect(
      isSpaShell(
        "<html><body><h1>404 Not Found</h1><hr><center>nginx</center></body></html>",
      ),
    ).toBe(false);
  });

  it("probe > given the Worker > then every check passes without touching /ingest", async () => {
    const upstream = vi.fn(
      async () =>
        new Response("<html>helper</html>", {
          status: 200,
          headers: { "Content-Type": "text/html" },
        }),
    );
    vi.stubGlobal("fetch", upstream);
    const fetchImpl = vi.fn(workerFetch());
    const report = await probe("https://preview.gogocash.co", fetchImpl);
    expect(report.results.filter((r) => !r.ok)).toEqual([]);
    expect(report.passed).toBeGreaterThan(40);
    for (const [url, init] of fetchImpl.mock.calls) {
      expect(new URL(url).pathname.startsWith("/ingest")).toBe(false);
      expect(init?.method ?? "GET").toBe("GET");
    }
    // The only upstream call is the Firebase helper the auth check asks for.
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it("probe > given a shell served for a missing file, a long-cached sw.js and a missing CSP > then each one fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("helper")),
    );
    const worker = workerFetch();
    const broken = async (input: URL | string, init?: RequestInit) => {
      const path = new URL(input).pathname;
      if (path === "/ads.txt")
        return new Response(SHELL, {
          status: 200,
          headers: { "Content-Type": "text/html" },
        });
      if (path === "/index.js.map")
        return new Response(SHELL, {
          status: 404,
          headers: { "Content-Type": "text/html" },
        });
      const res = await worker(input, init);
      const headers = new Headers(res.headers);
      if (path === "/sw.js") headers.set("Cache-Control", "max-age=14400");
      if (path === "/brands") headers.delete("Content-Security-Policy");
      return new Response(res.body, { status: res.status, headers });
    };
    const report = await probe("https://preview.gogocash.co", broken);
    const failed = report.results.filter((r) => !r.ok).map((r) => r.name);
    expect(failed).toEqual(
      expect.arrayContaining([
        "file /ads.txt: type",
        "file /sw.js: cache",
        "document /brands: enforced CSP",
        "hard 404 /index.js.map",
      ]),
    );
    expect(report.failed).toBe(failed.length);
  });
});
