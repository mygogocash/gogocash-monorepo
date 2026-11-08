import { spawnSync } from "node:child_process";
import {
  existsSync,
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

function writePolicy(
  file: string,
  ceiling: number | { max: number; raisedFor: string },
) {
  writeFileSync(
    file,
    `${JSON.stringify({ ceilings: { "design-set": ceiling } }, null, 2)}\n`,
  );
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

  /** A one-line component in the temp dir whose `className` is `classes`. */
  function component(name: string, classes: string) {
    const file = join(dir, name);
    writeFileSync(
      file,
      `export const X = () => <p className="${classes}">x</p>;\n`,
    );
    return file;
  }

  function update(baseline: string, policy: string, ...paths: string[]) {
    return runGate(
      "--update-baseline",
      "--baseline",
      baseline,
      "--policy",
      policy,
      ...paths,
    );
  }

  it("given a ceiling stamped for a different baseline > then it refuses growth and leaves the file unchanged", () => {
    const { baseline, policy } = tempPaths();
    writePolicy(policy, 100);
    writeFileSync(baseline, `${JSON.stringify({ findings: [] })}\n`);
    const before = readFileSync(baseline, "utf8");
    const a = component("a.tsx", "text-sm text-gray-600");

    const first = update(baseline, policy, a);
    expect(first.status).toBe(1);
    const earlier = askedCeiling(first.stderr);

    // One more finding after the refusal: the stamp printed for the earlier
    // baseline is well formed, and agrees to nothing but that baseline.
    const c = component("c.tsx", "text-lg text-gray-600");
    writePolicy(policy, earlier);
    const stale = update(baseline, policy, a, c);
    expect(stale.status, stale.stderr).toBe(1);
    expect(stale.stderr).toMatch(/would grow from 0 to 2 finding\(s\)/);
    expect(readFileSync(baseline, "utf8")).toBe(before);
    expect(askedCeiling(stale.stderr).raisedFor).not.toBe(earlier.raisedFor);

    // Any other well-formed stamp, as two growths would both write if any
    // stamp agreed, is refused the same way.
    writePolicy(policy, { max: 100, raisedFor: "000000000000" });
    const unrelated = update(baseline, policy, a, c);
    expect(unrelated.status, unrelated.stderr).toBe(1);
    expect(readFileSync(baseline, "utf8")).toBe(before);
  });

  it("given a rewrite over the ceiling with no previous baseline > then it refuses and writes nothing", () => {
    const { baseline, policy } = tempPaths();
    writePolicy(policy, 1);
    const refused = update(baseline, policy, offSet);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toMatch(
      /not written: the design-set baseline would hold (\d+) finding\(s\), over its ceiling of 1 /,
    );
    expect(existsSync(baseline)).toBe(false);

    // The right stamp does not lift a ceiling that is still below the total.
    const asked = askedCeiling(refused.stderr);
    expect(asked.max).toBeGreaterThan(1);
    writePolicy(policy, { max: 1, raisedFor: asked.raisedFor });
    const stampedBelow = update(baseline, policy, offSet);
    expect(stampedBelow.status).toBe(1);
    expect(stampedBelow.stderr).toMatch(/over its ceiling of 1 /);
    expect(existsSync(baseline)).toBe(false);

    writePolicy(policy, asked);
    const agreed = update(baseline, policy, offSet);
    expect(agreed.status, agreed.stderr).toBe(0);
    expect(totalOf(baseline)).toBe(asked.max);
  });

  it("given the same findings in a file whose text changed > then the stamp changes and the old stamp agrees to nothing", () => {
    const { baseline, policy } = tempPaths();
    writePolicy(policy, 100);
    writeFileSync(baseline, `${JSON.stringify({ findings: [] })}\n`);
    const c = component("c.tsx", "text-lg text-gray-600");
    const first = askedCeiling(update(baseline, policy, c).stderr);

    writeFileSync(c, `${readFileSync(c, "utf8")}// another way to add it\n`);
    const second = askedCeiling(update(baseline, policy, c).stderr);
    // Same file, rule, token and count; only the file's hash differs, so two
    // growths that add one value to one file write different ceiling lines.
    expect(second.raisedFor).not.toBe(first.raisedFor);

    writePolicy(policy, first);
    expect(update(baseline, policy, c).status).toBe(1);
    writePolicy(policy, second);
    const agreed = update(baseline, policy, c);
    expect(agreed.status, agreed.stderr).toBe(0);
    expect(readBaseline(baseline).findings).toEqual([
      expect.objectContaining({ token: "text-lg", count: 1 }),
    ]);
  });

  it("given a refused growth > then it names the files with new findings and how to list them", () => {
    const { baseline, policy } = tempPaths();
    writePolicy(policy, 100);
    const a = component("a.tsx", "text-sm text-gray-600");
    expect(update(baseline, policy, a).status).toBe(0);

    const c = component("c.tsx", "text-lg text-xl text-gray-600");
    const refused = update(baseline, policy, a, c);
    expect(refused.status).toBe(1);
    const listed = /New findings by file:\n((?: {2}.+\n)+)/.exec(
      refused.stderr,
    )?.[1];
    expect(listed, refused.stderr).toBeTruthy();
    expect(listed).toMatch(/c\.tsx \+2\n/);
    expect(listed).not.toMatch(/a\.tsx/);
    expect(refused.stderr).toContain("npm run lint:design-set");
  });

  it("given --update-baseline with paths but no --baseline > then it exits 2 and the real baseline is untouched", () => {
    const real = resolve(adminRoot, "scripts/design-set-baseline.json");
    const before = readFileSync(real, "utf8");
    try {
      const run = runGate("--update-baseline", offSet);
      expect(run.status).toBe(2);
      expect(run.stderr).toMatch(
        /--update-baseline with paths needs --baseline/,
      );
      expect(readFileSync(real, "utf8")).toBe(before);
    } finally {
      if (readFileSync(real, "utf8") !== before) writeFileSync(real, before);
    }
  });

  it("given a baseline deleted or left with conflict markers > then growth is measured against the copy at HEAD", () => {
    const root = mkdtempSync(join(tmpdir(), "design-set-head-"));
    dir = root;
    const policy = join(root, "policy.json");
    const baseline = join(root, "baseline.json");
    const a = component("a.tsx", "text-sm text-gray-600");
    const b = component("b.tsx", "text-lg text-gray-600");
    // A ceiling far above the total, so only the previous baseline can refuse.
    writePolicy(policy, 9999);
    gitOk(root, "init", "-q");
    gitOk(root, "config", "user.email", "test@example.com");
    gitOk(root, "config", "user.name", "test");
    expect(update(baseline, policy, a, b).status).toBe(0);
    expect(totalOf(baseline)).toBe(2);
    gitOk(root, "add", "-A");
    gitOk(root, "commit", "-q", "-m", "main");
    const c = component("c.tsx", "text-xl text-gray-600");
    const withRoot = (...paths: string[]) =>
      runGate(
        "--update-baseline",
        "--baseline",
        baseline,
        "--policy",
        policy,
        "--root",
        root,
        ...paths,
      );

    rmSync(baseline);
    const deleted = withRoot(a, b, c);
    expect(deleted.status, deleted.stderr).toBe(1);
    expect(deleted.stderr).toMatch(/would grow from 2 to 3 finding\(s\)/);
    expect(existsSync(baseline)).toBe(false);

    const conflicted = "<<<<<<< HEAD\n{}\n=======\n{}\n>>>>>>> grow\n";
    writeFileSync(baseline, conflicted);
    const merged = withRoot(a, b, c);
    expect(merged.status, merged.stderr).toBe(1);
    expect(merged.stderr).toMatch(/would grow from 2 to 3 finding\(s\)/);
    expect(readFileSync(baseline, "utf8")).toBe(conflicted);

    // Fixing a finding on the conflicted tree still writes.
    const fixed = withRoot(a);
    expect(fixed.status, fixed.stderr).toBe(0);
    expect(totalOf(baseline)).toBe(1);
  });

  it("given --root without --baseline > then it exits 2", () => {
    // No --update-baseline here: the guard fires without it, so a regressed
    // guard can never rewrite the real baseline from this test.
    const run = runGate("--root", adminRoot);
    expect(run.status).toBe(2);
    expect(run.stderr).toMatch(/--root needs --baseline/);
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
    expect(
      second.status,
      "identical ceiling lines would merge over the cap",
    ).not.toBe(0);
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
    const committed = resolve(adminRoot, "scripts/design-set-baseline.json");
    expect(totalOf(committed)).toBeLessThanOrEqual(max as number);
  });
});

describe("check-design-set, normal run (what CI enforces)", () => {
  let dir = "";
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = "";
  });

  /** A baseline that matches the off-set fixture exactly, and its total. */
  function exactBaseline() {
    dir = mkdtempSync(join(tmpdir(), "design-set-check-"));
    const baseline = join(dir, "baseline.json");
    const policy = join(dir, "policy.json");
    writePolicy(policy, 1000);
    const wrote = runGate(
      "--update-baseline",
      "--baseline",
      baseline,
      "--policy",
      policy,
      offSet,
    );
    expect(wrote.status, wrote.stderr).toBe(0);
    return { baseline, policy, total: totalOf(baseline) };
  }

  function check(baseline: string, policy: string) {
    return runGate("--baseline", baseline, "--policy", policy, offSet);
  }

  it("given a baseline over its ceiling > then the check fails and says how to recover", () => {
    const { baseline, policy, total } = exactBaseline();
    expect(total).toBeGreaterThan(1);
    writePolicy(policy, total - 1);
    const run = check(baseline, policy);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(
      `The design-set baseline holds ${total} finding(s), over its ceiling of ${total - 1}`,
    );
    expect(run.stderr).toContain(
      "npm run lint:design-set -- --update-baseline",
    );

    // A stamped ceiling is read by its max, the same way.
    writePolicy(policy, { max: total - 1, raisedFor: "000000000000" });
    expect(check(baseline, policy).status).toBe(1);
  });

  it("given a ceiling equal to or above the baseline > then the check passes", () => {
    const { baseline, policy, total } = exactBaseline();
    writePolicy(policy, total);
    const equal = check(baseline, policy);
    expect(equal.stderr).toBe("");
    expect(equal.status).toBe(0);
    expect(equal.stdout).toContain(`${total} known finding(s)`);
    expect(equal.stdout).not.toMatch(/above the \d+ finding\(s\)/);

    writePolicy(policy, total + 5);
    const above = check(baseline, policy);
    expect(above.status, above.stderr).toBe(0);
    expect(above.stdout).toContain(
      `is ${total + 5}, above the ${total} finding(s)`,
    );
  });

  it.each([
    [
      "an entry with count 0",
      '{ "findings": [{ "file": "x.tsx", "rule": "size", "token": "text-sm", "count": 0 }] }\n',
    ],
    [
      "an entry with a number for its file",
      '{ "findings": [{ "file": 1, "rule": "size", "token": "text-sm" }] }\n',
    ],
    ["no findings array", '{ "entries": [] }\n'],
    ["text that is not JSON", "not json {\n"],
    ["conflict markers", "<<<<<<< HEAD\n{}\n=======\n{}\n>>>>>>> grow\n"],
  ])(
    "given a baseline with %s > then it exits 2 and names the problem",
    (_, text) => {
      const { baseline, policy } = exactBaseline();
      writeFileSync(baseline, text);
      const run = check(baseline, policy);
      expect(run.status, run.stderr).toBe(2);
      expect(run.stderr).toMatch(/is not a design-set baseline/);
      expect(run.stderr).toContain(
        "npm run lint:design-set -- --update-baseline",
      );
      expect(run.stderr).not.toContain("Text outside the design set");
    },
  );
});
