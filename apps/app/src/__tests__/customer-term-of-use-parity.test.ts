import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// The retired URL remains as a compatibility redirect, not a second legal page.
const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (relativePath: string) => readFileSync(resolve(mobileRoot, relativePath), "utf8");
const designSource = read("src/design/webDesignParity.ts");
const routeSource = read("app/term-of-use.tsx");
const routeCatalogSource = read("src/navigation/routes.ts");
const nginxSource = read("nginx.conf.template");

describe("retired Terms of Use URL (/term-of-use)", () => {
  it("redirects old bookmarks to the sole Terms of Service page", () => {
    expect(routeSource).toContain('Redirect href="/terms-of-service"');
    expect(routeSource).not.toContain("CustomerTermOfUseScreen");
    expect(nginxSource).toMatch(
      /location\s+=\s+\/term-of-use\s*\{[^}]*return\s+301\s+\/terms-of-service\s*;/s,
    );
  });

  it("does not expose a second legal-page title, menu row, or route contract", () => {
    expect(designSource).not.toContain('label: "Terms of Use"');
    expect(designSource).not.toContain('title: "Terms of Use"');
    expect(routeCatalogSource).not.toContain('id: "termOfUse"');
  });
});
