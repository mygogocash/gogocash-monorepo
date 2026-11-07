import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

/**
 * Growth refusal for `check-design-set.mjs --update-baseline` (#5735), copied
 * from the design-token ratchet in `scripts/design-tokens/audit.mjs` (#5662):
 * a rewrite may shrink or stay flat; growth needs the stamped ceiling line the
 * refusal prints, so two growths from one main conflict in git.
 */
const adminRoot = resolve(__dirname, "../..");
const scriptPath = resolve(adminRoot, "scripts/check-design-set.mjs");
const defaultPolicy = resolve(adminRoot, "scripts/design-set-policy.json");
const offSet = resolve(adminRoot, "lint-fixtures/design-set/off-set.tsx");
const onSet = resolve(adminRoot, "lint-fixtures/design-set/on-set.tsx");

function runGate(...args: string[]) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: adminRoot,
    encoding: "utf8",
  });
}

function git(cwd: string, ...args: string[]) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("GIT_")) delete env[key];
  }
  return spawnSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env,
  });
}

function gitOk(cwd: string, ...args: string[]) {
  const result = git(cwd, ...args);
  expect(result.status, result.stderr || result.stdout).toBe(0);
  return result.stdout;
}

type Baseline = {
  findings: Array<{
    file: string;
    rule: string;
    token: string;
    count: number;
    sourceHash?: string;
  }>;
};

function readBaseline(file: string): Baseline {
  return JSON.parse(readFileSync(file, "utf8")) as Baseline;
}

function totalOf(file: string) {
  return readBaseline(file).findings.reduce((s, e) => s + (e.count ?? 1), 0);
}

function askedCeiling(stderr: string) {
  const line = /^ {2}"design-set": (\{.*\})$/m.exec(stderr)?.[1];
  expect(line, `no ceiling line in: ${stderr}`).toBeTruthy();
  return JSON.parse(line!) as { max: number; raisedFor: string };
}

describe("check-design-set --update-baseline growth refusal", () => {
  let dir = "";
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = "";
  });

  function tempPaths() {
    dir = mkdtempSync(join(tmpdir(), "design-set-baseline-"));
    return {
      baseline: join(dir, "baseline.json"),
      policy: join(dir, "policy.json"),
    };
  }

  function writePolicy(
    file: string,
    ceiling: number | { max: number; raisedFor: string },
  ) {
    writeFileSync(
      file,
      `${JSON.stringify({ ceilings: { "design-set": ceiling } }, null, 2)}\n`,
    );
  }

  it("given a rewrite that only reorders or stays flat > then it writes", () => {
    const { baseline, policy } = tempPaths();
    writePolicy(policy, 100);
    const first = runGate(
      "--update-baseline",
      "--baseline",
      baseline,
      "--policy",
      policy,
      offSet,
    );
    expect(first.status, first.stderr).toBe(0);
    const before = readFileSync(baseline, "utf8");
    const total = totalOf(baseline);
    expect(total).toBeGreaterThan(0);

    const parsed = readBaseline(baseline);
    writeFileSync(
      baseline,
      `${JSON.stringify({ findings: [...parsed.findings].reverse() }, null, 2)}\n`,
    );
    const flat = runGate(
      "--update-baseline",
      "--baseline",
      baseline,
      "--policy",
      policy,
      offSet,
    );
    expect(flat.status, flat.stderr).toBe(0);
    expect(totalOf(baseline)).toBe(total);
    expect(readFileSync(baseline, "utf8")).toBe(before);
  });

  it("given a rewrite that adds findings > then it refuses unless a stamped ceiling is present", () => {
    const { baseline, policy } = tempPaths();
    writePolicy(policy, 100);
    writeFileSync(baseline, `${JSON.stringify({ findings: [] })}\n`);
    const before = readFileSync(baseline, "utf8");

    const refused = runGate(
      "--update-baseline",
      "--baseline",
      baseline,
      "--policy",
      policy,
      offSet,
    );
    expect(refused.status).toBe(1);
    expect(refused.stderr).toMatch(
      /not written: the design-set baseline would grow from 0 to \d+ finding\(s\)/,
    );
    expect(refused.stderr).toMatch(/A baseline only shrinks/);
    expect(readFileSync(baseline, "utf8")).toBe(before);

    const asked = askedCeiling(refused.stderr);
    expect(asked.max).toBe(100);
    writePolicy(policy, asked);
    const agreed = runGate(
      "--update-baseline",
      "--baseline",
      baseline,
      "--policy",
      policy,
      offSet,
    );
    expect(agreed.status, agreed.stderr).toBe(0);
    expect(totalOf(baseline)).toBeGreaterThan(0);
    expect(totalOf(baseline)).toBeLessThanOrEqual(asked.max);
    expect(agreed.stderr).toMatch(/raisedFor stamp on ceilings\.design-set/);
  });

  it("given a ceiling raised by hand > then it still refuses growth", () => {
    const { baseline, policy } = tempPaths();
    writePolicy(policy, 100);
    writeFileSync(baseline, `${JSON.stringify({ findings: [] })}\n`);
    const refused = runGate(
      "--update-baseline",
      "--baseline",
      baseline,
      "--policy",
      policy,
      offSet,
    );
    expect(refused.status).toBe(1);
    const asked = askedCeiling(refused.stderr);
    writePolicy(policy, asked.max);
    const byHand = runGate(
      "--update-baseline",
      "--baseline",
      baseline,
      "--policy",
      policy,
      offSet,
    );
    expect(byHand.status).toBe(1);
    expect(byHand.stderr).toMatch(/would grow from 0 to/);
  });

  it("given a shrink > then it writes without a stamp", () => {
    const { baseline, policy } = tempPaths();
    writePolicy(policy, 100);
    expect(
      runGate(
        "--update-baseline",
        "--baseline",
        baseline,
        "--policy",
        policy,
        offSet,
      ).status,
    ).toBe(0);
    const grown = totalOf(baseline);
    expect(grown).toBeGreaterThan(0);

    const shrunk = runGate(
      "--update-baseline",
      "--baseline",
      baseline,
      "--policy",
      policy,
      onSet,
    );
    expect(shrunk.status, shrunk.stderr).toBe(0);
    expect(totalOf(baseline)).toBeLessThan(grown);
  });

  it("given a mutant that drops the growth check > then these tests would fail", () => {
    // The refuse-on-growth case above is the kill: if --update-baseline wrote
    // an empty→fixture growth with exit 0, that assertion fails. Pin the
    // source so a deleted previousBaseline / refused block is also a red.
    const source = readFileSync(scriptPath, "utf8");
    expect(source).toMatch(/function previousBaseline\b/);
    expect(source).toMatch(/would grow from/);
    expect(source).toMatch(/raisedFor/);
    expect(source).toMatch(/A baseline only shrinks/);
  });

  it("given two agreed growths from one main > then the second merge conflicts on the stamped ceiling", () => {
    const root = mkdtempSync(join(tmpdir(), "design-set-growth-"));
    dir = root;
    const policy = join(root, "policy.json");
    const baseline = join(root, "baseline.json");
    const a = join(root, "a.tsx");
    const b = join(root, "b.tsx");
    writeFileSync(
      a,
      'export const A = () => <p className="text-sm text-gray-600">a</p>;\n',
    );
    writeFileSync(
      b,
      'export const B = () => <p className="text-head-sm text-gray-600">b</p>;\n',
    );
    writePolicy(policy, 10);
    gitOk(root, "init", "-q");
    gitOk(root, "config", "user.email", "test@example.com");
    gitOk(root, "config", "user.name", "test");
    expect(
      runGate(
        "--update-baseline",
        "--baseline",
        baseline,
        "--policy",
        policy,
        a,
        b,
      ).status,
    ).toBe(0);
    const baseTotal = totalOf(baseline);
    expect(baseTotal).toBeGreaterThan(0);
    // Cap equals the baseline, as on main between ratchet changes that lower it.
    writePolicy(policy, baseTotal);
    gitOk(root, "add", "-A");
    gitOk(root, "commit", "-q", "-m", "main");
    gitOk(root, "branch", "-M", "main");

    const stamps: string[] = [];
    for (const [branch, file, className] of [
      ["grow-1", "c.tsx", "text-lg text-gray-600"],
      ["grow-2", "d.tsx", "text-xl text-gray-600"],
    ] as const) {
      gitOk(root, "checkout", "-q", "-b", branch, "main");
      const path = join(root, file);
      writeFileSync(
        path,
        `export const X = () => <p className="${className}">x</p>;\n`,
      );
      const refused = runGate(
        "--update-baseline",
        "--baseline",
        baseline,
        "--policy",
        policy,
        a,
        b,
        path,
      );
      expect(refused.status).toBe(1);
      const asked = askedCeiling(refused.stderr);
      expect(asked.max).toBe(baseTotal + 1);
      stamps.push(asked.raisedFor);
      writePolicy(policy, asked);
      expect(
        runGate(
          "--update-baseline",
          "--baseline",
          baseline,
          "--policy",
          policy,
          a,
          b,
          path,
        ).status,
      ).toBe(0);
      gitOk(root, "add", "-A");
      gitOk(root, "commit", "-q", "-m", branch);
    }
    expect(stamps[0]).not.toBe(stamps[1]);

    gitOk(root, "checkout", "-q", "main");
    gitOk(root, "merge", "-q", "--no-ff", "--no-edit", "grow-1");
    const second = git(root, "merge", "-q", "--no-ff", "--no-edit", "grow-2");
    expect(second.status, "identical ceiling lines would merge over the cap").not.toBe(
      0,
    );
    expect(gitOk(root, "diff", "--name-only", "--diff-filter=U")).toContain(
      "policy.json",
    );
  });

  it("given the shipped policy > then its ceiling is at or above the committed baseline", () => {
    const policy = JSON.parse(readFileSync(defaultPolicy, "utf8")) as {
      ceilings: { "design-set": number | { max: number } };
    };
    const raw = policy.ceilings["design-set"];
    const max = typeof raw === "object" ? raw.max : raw;
    expect(Number.isInteger(max)).toBe(true);
    const committed = resolve(
      adminRoot,
      "scripts/design-set-baseline.json",
    );
    expect(totalOf(committed)).toBeLessThanOrEqual(max as number);
  });
});
