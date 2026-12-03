import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const adminRoot = process.cwd();
const oxlintBin = resolve(
  dirname(require.resolve("oxlint/package.json")),
  "bin/oxlint",
);
const configPath = resolve(adminRoot, ".oxlintrc.json");
const invalidConfigPath = resolve(
  adminRoot,
  "lint-fixtures/invalid-react-contract.oxlintrc.json",
);

const contracts = [
  ["directive-text-purity.tsx", "react(purity)"],
  ["purity.tsx", "react(purity)"],
  ["refs.tsx", "react(refs)"],
  ["rules-of-hooks.tsx", "react-hooks(rules-of-hooks)"],
  ["set-state-in-effect.tsx", "react(set-state-in-effect)"],
  ["static-components.tsx", "react(static-components)"],
] as const;

type OxlintReport = {
  diagnostics: { code: string; severity: string }[];
  number_of_files: number;
};

function runOxlint(fixtureName: string, selectedConfigPath = configPath) {
  return spawnSync(
    process.execPath,
    [
      oxlintBin,
      "--config",
      selectedConfigPath,
      "--format",
      "json",
      resolve(adminRoot, "lint-fixtures/react-hooks", fixtureName),
    ],
    { cwd: adminRoot, encoding: "utf8" },
  );
}

function parseReport(stdout: string): OxlintReport {
  const report = JSON.parse(stdout) as OxlintReport;
  // oxlint leaves some file names out without a word (a name with `.min.` is
  // taken for a bundle), so a report on zero files would prove nothing.
  expect(report.number_of_files).toBe(1);
  return report;
}

describe("Admin React correctness lint contract (.oxlintrc.json)", () => {
  it.each(contracts)("rejects %s with %s", (fixtureName, expectedCode) => {
    const result = runOxlint(fixtureName);

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stderr).toBe("");

    const { diagnostics } = parseReport(result.stdout);
    expect(diagnostics.length).toBeGreaterThan(0);
    expect(
      new Set(diagnostics.map(({ code, severity }) => `${severity} ${code}`)),
    ).toEqual(new Set([`error ${expectedCode}`]));
  });

  it("rejects an unknown rule in the config as a config error, not a lint finding", () => {
    const result = runOxlint("purity.tsx", invalidConfigPath);

    // oxlint exits 1 for a config error, as for a finding. The text, which is
    // not JSON, is what tells them apart.
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(
      "Failed to parse oxlint configuration file",
    );
    expect(result.stdout).toContain("not-a-real-rule");
  });

  it("honours a disable comment under the rule's ESLint name, and lets one for a Next rule pass", () => {
    const result = runOxlint("disabled-directives.tsx");

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(parseReport(result.stdout).diagnostics).toEqual([]);
  });
});
