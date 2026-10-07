import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Admin ran TypeScript 5.9 because Next.js 16.2.x probes
 * `typescript/lib/typescript.js` (the JS Compiler API), and TypeScript 7 — the
 * native Go port — does not ship that file, so `next build` falsely reported
 * "TypeScript not installed".
 *
 * The previous version of this test pinned `~5.9.` and said to wait "until Next
 * ships `experimental.useTypeScriptCli` in our pinned next version". It has:
 * the flag is present in next 16.2.12's config schema and documented at
 * `next/dist/docs/01-app/03-api-reference/05-config/01-next-config-js/useTypeScriptCli.md`,
 * which states it "makes `next build` run the project-local `tsc` command
 * instead of loading the TypeScript JavaScript compiler API [...] and it
 * enables TypeScript 7 support while its JavaScript API is unavailable."
 *
 * So the pin is lifted, and these two assertions are COUPLED: TypeScript 7
 * without the flag is the broken build the old pin existed to prevent. Never
 * relax one without the other.
 *
 * This does NOT require removing admin's `@typescript-eslint`. Those packages
 * are hoisted at the repo root only, so `@typescript-eslint/parser` resolves
 * `typescript` through the root alias pair (`typescript` =
 * `@typescript/typescript6`), not through this workspace — see the long note in
 * `scripts/dependency-hygiene.test.mjs`. The four `react-hooks` rules in
 * `eslint.react-contract.config.mjs` therefore keep working, and oxlint 1.75.0
 * does not implement any of them (`purity`, `refs`, `set-state-in-effect`,
 * `static-components` are absent from its configuration schema), so dropping
 * that config would lose real coverage for no gain.
 */
describe("admin TypeScript 7 build contract", () => {
  const adminRoot = join(__dirname, "../..");

  it("package.json > declares typescript 7", () => {
    const pkg = JSON.parse(
      readFileSync(join(adminRoot, "package.json"), "utf8"),
    ) as { devDependencies: { typescript: string } };
    expect(pkg.devDependencies.typescript).toMatch(/^\^7\./);
  });

  it("next.config.ts > enables experimental.useTypeScriptCli, without which TS 7 breaks next build", () => {
    const config = readFileSync(join(adminRoot, "next.config.ts"), "utf8");
    expect(config).toMatch(/useTypeScriptCli:\s*true/);
  });

  it("tsconfig.json > excludes Playwright e2e, which imports repo-root helpers the image does not copy", () => {
    const tsconfig = JSON.parse(
      readFileSync(join(adminRoot, "tsconfig.json"), "utf8"),
    ) as { exclude?: string[] };
    expect(tsconfig.exclude).toEqual(expect.arrayContaining(["e2e"]));
  });
});
