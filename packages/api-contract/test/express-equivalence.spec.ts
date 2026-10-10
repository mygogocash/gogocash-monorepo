import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import express, { type NextFunction, type Request, type Response } from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseRouteManifest, type RouteManifestRow } from "../src/manifest.ts";
import { createRouteMatcher } from "../src/matcher.ts";

/**
 * The oracle: a real Express 5 app (the router the API runs on) with every
 * manifest route registered in registration order, exactly as Nest registers
 * them. Each request in the corpus goes to both, and the answers must agree.
 */
const manifest = parseRouteManifest(
  JSON.parse(readFileSync(new URL("../route-manifest.json", import.meta.url), "utf8")),
);
const matcher = createRouteMatcher(manifest);

const PARAM_VALUES = ["abc123", "x%20y", "%E0%B8%81", "a%2Fb", "A.B-c_d"];
const MALFORMED = "%E0%A4%A";

function expressPath(route: RouteManifestRow): string {
  return route.path.replace(/\{([A-Za-z0-9_]+)\}/g, ":$1");
}

function fill(route: RouteManifestRow, value: (index: number) => string): string {
  let index = 0;
  return route.path.replace(/\{[A-Za-z0-9_]+\}/g, () => value(index++));
}

interface Probe {
  readonly method: string;
  readonly path: string;
}

function corpus(): Probe[] {
  const probes: Probe[] = [];
  for (const [position, route] of manifest.routes.entries()) {
    const path = fill(route, (index) => PARAM_VALUES[(position + index) % PARAM_VALUES.length]);
    probes.push({ method: route.method, path });
    probes.push({ method: route.method, path: path.toUpperCase() });
    probes.push({ method: route.method, path: `${path}/`.replace(/^\/\/$/, "/") });
    probes.push({ method: route.method, path: `${path}//` });
    probes.push({ method: route.method, path: `${path === "/" ? "" : path}/extra` });
    probes.push({ method: route.method === "DELETE" ? "PATCH" : "DELETE", path });
    if (route.method === "GET") probes.push({ method: "HEAD", path });
    if (route.path.includes("{")) {
      probes.push({ method: route.method, path: fill(route, (index) => (index === 0 ? MALFORMED : "ok")) });
    }
  }
  for (const path of ["/", "//", "/nope", "/HEALTH", "/health//", "/%68ealth", "/robots.txt/", "/a/../health"]) {
    for (const method of ["GET", "HEAD", "POST", "OPTIONS"]) probes.push({ method, path });
  }
  return probes;
}

let server: Server;
let origin: string;

beforeAll(async () => {
  const app = express();
  for (const route of manifest.routes) {
    const register = (app as unknown as Record<string, (path: string, handler: express.RequestHandler) => void>)[
      route.method.toLowerCase()
    ];
    register.call(app, expressPath(route), (req: Request, res: Response) => {
      res.set("x-op", route.op).set("x-params", encodeURIComponent(JSON.stringify(req.params))).end();
    });
  }
  app.use((error: { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
    res.status(error.status ?? 500).set("x-error", "1").end();
  });
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("createRouteMatcher against Express 5", () => {
  it("resolves every probe exactly as the Express router does", async () => {
    const probes = corpus();
    const mismatches: string[] = [];
    const counts = { op: 0, "bad-request": 0, none: 0 };
    for (let start = 0; start < probes.length; start += 64) {
      await Promise.all(
        probes.slice(start, start + 64).map(async ({ method, path }) => {
          // Both sides see the path as a WHATWG URL serializes it, which is
          // what the gateway gets from request.url and what it forwards.
          const url = new URL(`${origin}${path}`);
          const response = await fetch(url, { method });
          await response.arrayBuffer();
          const expected = response.headers.get("x-op")
            ? {
                kind: "op",
                op: response.headers.get("x-op"),
                params: JSON.parse(decodeURIComponent(response.headers.get("x-params") ?? "")),
              }
            : response.status === 400
              ? { kind: "bad-request" }
              : { kind: "none" };
          const match = matcher(method, url.pathname);
          const actual =
            match.kind === "op" ? { kind: "op", op: match.route.op, params: match.params } : { kind: match.kind };
          counts[match.kind] += 1;
          if (JSON.stringify(actual) !== JSON.stringify(expected)) {
            mismatches.push(`${method} ${url.pathname}: matcher ${JSON.stringify(actual)} express ${JSON.stringify(expected)}`);
          }
        }),
      );
    }
    expect(mismatches.slice(0, 20)).toEqual([]);
    // The corpus must exercise every outcome, or agreement proves little.
    expect(counts.op).toBeGreaterThan(manifest.routes.length * 3);
    expect(counts["bad-request"]).toBeGreaterThan(50);
    expect(counts.none).toBeGreaterThan(manifest.routes.length);
  }, 120_000);
});
