import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * Source-pinned wiring for admin WebMCP. Each assertion is a way the feature
 * could look shipped while doing nothing, or ship where it should not.
 */
const ADMIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (relPath: string): string =>
  readFileSync(resolve(ADMIN_ROOT, relPath), "utf8");

describe("admin WebMCP build wiring", () => {
  it("declares and exports the flag ARG, so Railway's value reaches next build", () => {
    const dockerfile = read("Dockerfile");
    expect(dockerfile).toContain("ARG NEXT_PUBLIC_ENABLE_WEBMCP\n");
    expect(dockerfile).toContain(
      "ENV NEXT_PUBLIC_ENABLE_WEBMCP=$NEXT_PUBLIC_ENABLE_WEBMCP",
    );
  });

  it("never defaults the flag on in the image", () => {
    expect(read("Dockerfile")).not.toMatch(
      /ARG NEXT_PUBLIC_ENABLE_WEBMCP=\s*["']?1/,
    );
  });

  it("documents the flag as off in .env.example", () => {
    expect(read(".env.example")).toMatch(/NEXT_PUBLIC_ENABLE_WEBMCP=0/);
  });

  it("transpiles the shared Admin MCP catalog", () => {
    expect(read("next.config.ts")).toMatch(
      /transpilePackages:\s*\[[^\]]*"@gogocash\/admin-mcp"/,
    );
  });

  it("keeps the Admin MCP catalog out of the panel's first load", () => {
    // The role filter runs on every signed-in page; the catalog must still
    // arrive only through the lazy registration chunk (type imports erase).
    for (const file of [
      "src/components/webmcp/AdminWebMcpRoot.tsx",
      "src/lib/webmcp/toolRoleFloors.ts",
    ]) {
      expect(read(file), file).not.toMatch(
        /^import (?!type )[^;]*["']@gogocash\/admin-mcp/m,
      );
    }
    expect(read("src/components/webmcp/AdminWebMcpRoot.tsx")).not.toMatch(
      /^import (?!type )[^;]*["']@\/lib\/webmcp\/(registerAdminWebMcp|bffClient)["']/m,
    );
  });

  it("mounts the tools only inside the signed-in AuthGuard", () => {
    const layout = read("src/app/(admin)/layout.tsx");
    const open = layout.indexOf("<AuthGuard>");
    const mount = layout.indexOf("<AdminWebMcpRoot />");
    const close = layout.indexOf("</AuthGuard>");
    expect(open).toBeGreaterThanOrEqual(0);
    expect(mount).toBeGreaterThan(open);
    expect(close).toBeGreaterThan(mount);
  });
});
