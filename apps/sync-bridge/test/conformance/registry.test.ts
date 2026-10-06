// The §14.2-B case registry's completeness gate (#3018). It fails when a case
// of the plan's §14.2-B list has no entry in ./cases.ts, when an entry answers
// no plan case, or when a test an entry names is no longer defined in the
// conformance tiers (renamed, removed, or moved out of the files `npm run
// test:rs0`, `test:pg` and `test:e2e` run). No engine is needed: the tests are
// listed without running them (./list-tests.ts).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { CASES, type CaseGroup } from "./cases.ts";
import { listConformanceTests, tierFiles, TIERS } from "./list-tests.ts";

const PLAN = new URL("../../../../docs/migration/zero-loss-plan.md", import.meta.url);

const GROUPS: Readonly<Record<string, CaseGroup>> = {
  "Capture and apply": "capture-apply",
  "Reverse mirror": "reverse",
  Fidelity: "fidelity",
  Ops: "ops",
  "Model test": "model",
};

interface PlanCase {
  readonly group: CaseGroup;
  readonly plan: string;
}

/** Markdown links to their text, backticks dropped, spaces collapsed, the list's trailing ; or . removed. */
function normalize(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replaceAll("`", "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[;.]$/, "")
    .trim();
}

/**
 * The plan's §14.2-B cases: the bullets under "**§14.2-B full suite**", one
 * case per `;`-separated clause, grouped by their bold heading.
 */
function planCases(markdown: string): PlanCase[] {
  const start = markdown.indexOf("**§14.2-B full suite**");
  assert.ok(start >= 0, "the plan has a §14.2-B full suite paragraph");
  const end = markdown.indexOf("\n## ", start);
  const lines = markdown.slice(start, end < 0 ? undefined : end).split("\n");
  const cases: PlanCase[] = [];
  let group: CaseGroup | null = null;
  const add = (text: string) => {
    assert.ok(group !== null, `a §14.2-B case outside a group: ${text}`);
    for (const clause of text.split(";")) {
      const plan = normalize(clause);
      if (plan !== "") cases.push({ group, plan });
    }
  };
  for (const line of lines) {
    const heading = /^- \*\*([^*]+):\*\*(.*)$/.exec(line);
    if (heading) {
      group = GROUPS[heading[1]!.trim()] ?? null;
      assert.ok(group !== null, `a §14.2-B group the registry does not know: ${heading[1]}`);
      if (heading[2]!.trim() !== "") add(heading[2]!);
      continue;
    }
    const item = /^ {2,}- (.*)$/.exec(line);
    if (item) add(item[1]!);
  }
  return cases;
}

const key = (group: string, plan: string) => `${group} | ${plan}`;

test("every §14.2-B case of the plan has a registry entry, and every entry answers a plan case", () => {
  const plan = planCases(readFileSync(PLAN, "utf8"));
  assert.ok(plan.length >= 30, `the plan lists ${plan.length} §14.2-B cases; the parser lost some`);
  const planKeys = new Set(plan.map((c) => key(c.group, c.plan)));
  assert.equal(planKeys.size, plan.length, "the plan lists no case twice");
  const entryKeys = new Set(CASES.map((c) => key(c.group, c.plan)));
  assert.deepEqual(
    [...planKeys].filter((k) => !entryKeys.has(k)),
    [],
    "plan cases with no registry entry",
  );
  assert.deepEqual(
    [...entryKeys].filter((k) => !planKeys.has(k)),
    [],
    "registry entries that answer no plan case (reworded or removed in the plan?)",
  );
});

test("each entry has a unique id in its group, and covered means tests while pending and n/a mean a reason", () => {
  const ids = CASES.map((c) => c.id);
  assert.deepEqual(
    ids.filter((id, index) => ids.indexOf(id) !== index),
    [],
    "duplicate case ids",
  );
  for (const c of CASES) {
    assert.match(c.id, /^[a-z]+(?:-[a-z]+)*\.[a-z0-9]+(?:-[a-z0-9]+)*$/, `${c.id}: <group>.<slug>`);
    assert.equal(c.id.split(".")[0], c.group, `${c.id}: the id starts with its group`);
    const tests = c.tests ?? [];
    if (c.status === "covered") {
      assert.ok(tests.length > 0, `${c.id}: covered names at least one test`);
      assert.equal(c.reason, undefined, `${c.id}: a covered case has no reason`);
      const keys = tests.map((t) => `${t.file} :: ${t.name}`);
      assert.equal(new Set(keys).size, keys.length, `${c.id}: names a test twice`);
    } else {
      assert.deepEqual(tests, [], `${c.id}: ${c.status} names no test`);
      assert.ok((c.reason ?? "").trim().length > 0, `${c.id}: ${c.status} needs a reason`);
      assert.equal(c.scope, undefined, `${c.id}: scope belongs to a covered part`);
    }
  }
  const plans = new Map<string, number>();
  for (const c of CASES) plans.set(key(c.group, c.plan), (plans.get(key(c.group, c.plan)) ?? 0) + 1);
  for (const c of CASES) {
    if ((plans.get(key(c.group, c.plan)) ?? 0) > 1 && c.status === "covered") {
      assert.ok((c.scope ?? "").trim().length > 0, `${c.id}: a split case says which part it covers`);
    }
  }
});

test("every test a covered entry names is defined in a conformance tier", () => {
  const defined = new Set(listConformanceTests().map((t) => `${t.file} :: ${t.name}`));
  const missing = CASES.flatMap((c) =>
    (c.tests ?? []).map((t) => `${t.file} :: ${t.name}`).filter((k) => !defined.has(k)).map((k) => `${c.id}: ${k}`),
  );
  assert.deepEqual(missing, [], "registered tests that no conformance tier defines");
});

test("the tiers are the package scripts' files, and each tier has tests", () => {
  for (const tier of TIERS) assert.ok(tierFiles(tier).length > 0, `npm run test:${tier} runs no file`);
  const listed = listConformanceTests();
  for (const tier of TIERS) {
    const files = new Set(tierFiles(tier));
    assert.ok(listed.some((t) => files.has(t.file)), `no test listed for the ${tier} tier`);
  }
  assert.ok(listed.every((t) => t.name.trim() !== ""), "every listed test has a name");
});
