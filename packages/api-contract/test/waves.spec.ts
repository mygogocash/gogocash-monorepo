import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { parseRouteManifest } from "../src/manifest.ts";
import { parseWaves, waveOf, WavesError } from "../src/waves.ts";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const readJson = (path: string): unknown => JSON.parse(readFileSync(join(repo, path), "utf8"));

const manifest = parseRouteManifest(readJson("packages/api-contract/route-manifest.json"));
const committed = parseWaves(readJson("packages/api-contract/waves.json"), manifest);

/** Every exported controller class under apps/api/src, with its file relative to src. */
function controllerFiles(): Map<string, string> {
  const src = join(repo, "apps/api/src");
  const files = new Map<string, string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".controller.ts")) {
        for (const match of readFileSync(path, "utf8").matchAll(/export class (\w+)/g)) {
          files.set(match[1], relative(src, path));
        }
      }
    }
  };
  walk(src);
  return files;
}

/**
 * W1 from the source of truth: the routes of every module packages/db maps
 * to app_config, plus the AdminController handlers that write the W1
 * banner and merchandising tables through AdminBannerService and
 * AdminMerchandisingService (the domains.json collection overrides).
 */
function deriveW1(): string[] {
  const domains = readJson("packages/db/ddl/domains.json") as { modules: Record<string, string> };
  const modules = Object.entries(domains.modules)
    .filter(([, domain]) => domain === "app_config")
    .map(([module]) => module);
  const files = controllerFiles();
  const ops = new Set(
    manifest.routes
      .filter((route) => modules.some((module) => (files.get(route.controller) ?? "").startsWith(`${module}/`)))
      .map((route) => route.op),
  );
  const admin = readFileSync(join(repo, "apps/api/src/admin/admin.controller.ts"), "utf8");
  for (const route of manifest.routes.filter((candidate) => candidate.controller === "AdminController")) {
    const start = admin.search(new RegExp(`\\n  (?:async\\s+)?${route.handler}\\s*\\(`));
    if (start < 0) continue;
    const rest = admin.slice(start + 1);
    const next = rest.search(/\n  @(Get|Post|Put|Patch|Delete)\(/);
    const body = next > 0 ? rest.slice(0, next) : rest;
    if (/this\.adminBanners\.|this\.adminMerchandising\./.test(body)) ops.add(route.op);
  }
  return [...ops].sort();
}

describe("waves", () => {
  it("parses the committed waves file: W1 is app_config, every op real, sorted, once", () => {
    expect(committed.waves.W1?.domain).toBe("app_config");
    expect(committed.waves.W1?.ops.length).toBeGreaterThanOrEqual(35);
  });

  it("matches W1 as the source decides it (regenerate waves.json when this fails)", () => {
    expect(committed.waves.W1?.ops).toEqual(deriveW1());
  });

  it("names the wave an op moves in", () => {
    expect(waveOf(committed, "GET /countries")).toBe("W1");
    expect(waveOf(committed, "POST /withdraw")).toBeNull();
  });

  it("refuses unknown ops, an op in two waves, unsorted lists and unknown waves", () => {
    const op = manifest.routes[0].op;
    const other = manifest.routes[1].op;
    const cases: unknown[] = [
      { schema: "v0", waves: {} },
      { schema: "gogocash.api-waves.v1", waves: { W1: { domain: "app_config", ops: ["GET /nope"] } } },
      { schema: "gogocash.api-waves.v1", waves: { W1: { domain: "a", ops: [op] }, W2: { domain: "b", ops: [op] } } },
      { schema: "gogocash.api-waves.v1", waves: { W1: { domain: "a", ops: [op, other].sort().reverse() } } },
      { schema: "gogocash.api-waves.v1", waves: { W9: { domain: "a", ops: [] } } },
      { schema: "gogocash.api-waves.v1", waves: { W1: { domain: "", ops: [] } } },
    ];
    for (const value of cases) expect(() => parseWaves(value, manifest)).toThrow(WavesError);
  });
});
