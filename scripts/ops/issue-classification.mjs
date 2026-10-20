#!/usr/bin/env node
// Refs #3407. Manual, dependency-free; no workflow, comments or issue-state writes.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  readFileSync,
  writeFileSync,
  appendFileSync,
  mkdirSync,
} from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const taxonomy = JSON.parse(
  readFileSync(new URL("./issue-classification.json", import.meta.url)),
);
const known = new Set(taxonomy.labels.map((l) => l.name));
const repo = taxonomy.repository;
const sorted = (a) => [...new Set(a)].sort();
const equal = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const dimension = (labels, prefix) =>
  labels.filter((l) => l.startsWith(prefix));
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const save = (path, data) =>
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n", {
    mode: 0o600,
    flag: "wx",
  });

function normalize(issue) {
  const labels = issue.labels?.nodes ?? issue.labels ?? [];
  return {
    number: issue.number,
    state: issue.state.toLowerCase(),
    labels: sorted(labels.map((l) => (typeof l === "string" ? l : l.name))),
    evidenceHash: createHash("sha256")
      .update(JSON.stringify([issue.title ?? "", issue.body ?? ""]))
      .digest("hex"),
  };
}

// A reviewed mapping is a local decision with a redacted evidence reference.
// Neither topic words, work-type labels nor author identity establish origin.
export function classify(issue, review = {}) {
  const current = normalize(issue);
  const reasons = {};
  const desired = [];
  for (const prefix of ["source:", "area:"]) {
    const key = prefix.slice(0, -1);
    const existing = dimension(current.labels, prefix);
    const selected = review[key];
    if (
      selected &&
      (!known.has(selected) ||
        !selected.startsWith(prefix) ||
        !review[`${key}Evidence`]?.trim())
    ) {
      throw new Error(
        `#${current.number}: invalid ${key} review or missing evidence reference`,
      );
    }
    if (existing.length > 1 || existing.some((l) => !known.has(l))) {
      return {
        ...current,
        blocked: `${key} labels conflict or are outside the taxonomy`,
        add: [],
        remove: [],
      };
    }
    if (existing.length === 1 && existing[0] !== `${prefix} needs-triage`) {
      if (selected && selected !== existing[0]) {
        return {
          ...current,
          blocked: `review conflicts with existing ${key}`,
          add: [],
          remove: [],
        };
      }
      desired.push(existing[0]);
      reasons[key] = "existing explicit classification";
    } else if (selected) {
      desired.push(selected);
      reasons[key] = review[`${key}Evidence`];
    } else if (existing.length === 1) {
      desired.push(existing[0]);
      reasons[key] =
        "existing needs-triage classification requires explicit evidence-backed review";
    } else if (key === "area") {
      const hints = sorted(
        current.labels.map((l) => taxonomy.legacyAreaHints[l]).filter(Boolean),
      );
      desired.push(hints.length === 1 ? hints[0] : "area: needs-triage");
      reasons[key] =
        hints.length === 1
          ? "single unambiguous legacy area hint"
          : "no unique primary area; review needed";
    } else {
      desired.push("source: needs-triage");
      reasons[key] =
        "origin not established; legacy customer/bug/monitoring labels are not origin evidence";
    }
  }
  const add = desired.filter((l) => !current.labels.includes(l));
  const remove = current.labels.filter(
    (l) => /^(source|area): needs-triage$/.test(l) && !desired.includes(l),
  );
  return {
    ...current,
    desired,
    reasons,
    add,
    remove,
    after: sorted([
      ...current.labels.filter((l) => !remove.includes(l)),
      ...add,
    ]),
  };
}

export function buildPlan(issues, reviews = {}, state = "open") {
  if (!["open", "closed", "all"].includes(state))
    throw new Error("state must be open, closed or all");
  const ids = new Set();
  for (const issue of issues) {
    if (
      !Number.isSafeInteger(issue.number) ||
      issue.number < 1 ||
      ids.has(issue.number) ||
      issue.pull_request
    ) {
      throw new Error(
        "inventory has an invalid/duplicate issue number or a pull request",
      );
    }
    if (!["open", "closed"].includes(issue.state.toLowerCase()))
      throw new Error("invalid issue state");
    ids.add(issue.number);
  }
  const tickets = issues
    .filter((i) => state === "all" || i.state.toLowerCase() === state)
    .sort((a, b) => b.number - a.number)
    .map((i) => classify(i, reviews[i.number]));
  const counts = {};
  for (const t of tickets)
    for (const l of t.desired ?? []) counts[l] = (counts[l] ?? 0) + 1;
  return {
    version: 1,
    repository: repo,
    state,
    inventory: {
      total: issues.length,
      open: issues.filter((i) => i.state.toLowerCase() === "open").length,
      closed: issues.filter((i) => i.state.toLowerCase() === "closed").length,
    },
    summary: {
      tickets: tickets.length,
      changes: tickets.filter((t) => t.add.length || t.remove.length).length,
      blocked: tickets.filter((t) => t.blocked).length,
      counts,
    },
    tickets,
  };
}

export function flattenPages(pages) {
  const nodes = pages.flatMap((p) => {
    if (p.errors || !p.data?.repository?.issues)
      throw new Error("GraphQL inventory failed");
    return p.data.repository.issues.nodes;
  });
  if (
    !pages.length ||
    nodes.length !== pages[0].data.repository.issues.totalCount ||
    pages.at(-1).data.repository.issues.pageInfo.hasNextPage ||
    nodes.some((i) => i.labels.pageInfo.hasNextPage)
  )
    throw new Error("incomplete issue/label pagination");
  // Also detects duplicates caused by issues created during traversal.
  buildPlan(nodes);
  return nodes;
}

function gh(args, payload) {
  const output = execFileSync(
    "gh",
    ["api", ...args, ...(payload ? ["--input", "-"] : [])],
    {
      encoding: "utf8",
      input: payload ? JSON.stringify(payload) : undefined,
      maxBuffer: 50 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  return output.trim() ? JSON.parse(output) : null;
}

const issuePath = (number) => `repos/${repo}/issues/${number}`;
const getIssue = (api, number) => api([issuePath(number)]);
const log = (path, entry) =>
  appendFileSync(path, JSON.stringify(entry) + "\n", { mode: 0o600 });
const classification = (labels) =>
  labels.filter((l) => /^(source|area):/.test(l));

export function validatePlan(plan) {
  if (
    plan.version !== 1 ||
    plan.repository !== repo ||
    !Array.isArray(plan.tickets)
  )
    throw new Error("invalid plan");
  const ids = new Set();
  for (const t of plan.tickets) {
    if (!Number.isSafeInteger(t.number) || t.number < 1 || ids.has(t.number))
      throw new Error("invalid plan ticket");
    ids.add(t.number);
    if (t.blocked) continue;
    if (
      !["open", "closed"].includes(t.state) ||
      !/^[a-f0-9]{64}$/.test(t.evidenceHash) ||
      !Array.isArray(t.labels) ||
      !Array.isArray(t.add) ||
      !Array.isArray(t.remove) ||
      !Array.isArray(t.after)
    )
      throw new Error("invalid ticket data");
    if (
      t.add.some((l) => !known.has(l)) ||
      t.remove.some((l) => !/^(source|area): needs-triage$/.test(l))
    )
      throw new Error(
        "plan may mutate only canonical additions and fallback removals",
      );
    if (
      t.add.some((l) => t.labels.includes(l)) ||
      t.remove.some((l) => !t.labels.includes(l)) ||
      !equal(t.after, [
        ...t.labels.filter((l) => !t.remove.includes(l)),
        ...t.add,
      ])
    )
      throw new Error("invalid label delta");
    for (const prefix of ["source:", "area:"]) {
      const values = dimension(t.after, prefix);
      if (values.length !== 1 || !known.has(values[0]))
        throw new Error("plan must have one canonical label per dimension");
    }
  }
}

export function applyPlan(plan, journal, api = gh) {
  validatePlan(plan);
  const result = { applied: 0, skipped: 0 };
  // Label creation never renames, recolors or deletes an existing label.
  const labels = api([
    "--paginate",
    "--slurp",
    `repos/${repo}/labels?per_page=100`,
  ]).flat();
  for (const definition of taxonomy.labels) {
    if (!labels.some((l) => l.name === definition.name)) {
      log(journal, { kind: "label-intent", definition });
      api(["--method", "POST", `repos/${repo}/labels`], definition);
      log(journal, { kind: "label-created", name: definition.name });
    }
  }
  for (const t of plan.tickets) {
    if (t.blocked || (!t.add.length && !t.remove.length)) {
      result.skipped++;
      continue;
    }
    const live = getIssue(api, t.number);
    const before = normalize(live);
    if (
      live.pull_request ||
      before.state !== t.state ||
      before.evidenceHash !== t.evidenceHash ||
      !equal(before.labels, t.labels)
    ) {
      log(journal, {
        kind: "skipped",
        number: t.number,
        reason: "changed since dry run; regenerate plan",
      });
      result.skipped++;
      continue;
    }
    log(journal, {
      kind: "intent",
      number: t.number,
      before: before.labels,
      add: t.add,
      remove: t.remove,
      after: t.after,
    });
    if (t.add.length)
      api(["--method", "POST", `${issuePath(t.number)}/labels`], {
        labels: t.add,
      });
    for (const label of t.remove)
      api([
        "--method",
        "DELETE",
        `${issuePath(t.number)}/labels/${encodeURIComponent(label)}`,
      ]);
    const after = normalize(getIssue(api, t.number)).labels;
    if (
      !equal(classification(after), classification(t.after)) ||
      t.labels.some((l) => !t.remove.includes(l) && !after.includes(l))
    ) {
      log(journal, { kind: "verification-mismatch", number: t.number, after });
      throw new Error(
        `#${t.number}: verification mismatch; inspect journal before continuing`,
      );
    }
    log(journal, {
      kind: "verified",
      number: t.number,
      before: before.labels,
      after,
      add: t.add,
      remove: t.remove,
    });
    result.applied++;
  }
  return result;
}

export function rollback(entries, apply = false, api = gh, record = () => {}) {
  const intents = entries.filter((e) => e.kind === "intent");
  if (new Set(intents.map((e) => e.number)).size !== intents.length)
    throw new Error("use a single-run journal");
  const results = [];
  for (const e of intents.toReversed()) {
    if (
      !Number.isSafeInteger(e.number) ||
      e.number < 1 ||
      !Array.isArray(e.before) ||
      !Array.isArray(e.after) ||
      e.add.some((l) => !known.has(l)) ||
      e.remove.some((l) => !/^(source|area): needs-triage$/.test(l)) ||
      !equal(e.after, [
        ...e.before.filter((l) => !e.remove.includes(l)),
        ...e.add,
      ]) ||
      e.add.some((l) => e.before.includes(l)) ||
      e.remove.some((l) => !e.before.includes(l))
    )
      throw new Error("invalid rollback journal");
    const live = getIssue(api, e.number);
    const current = normalize(live).labels;
    const verified = entries.findLast(
      (entry) => entry.kind === "verified" && entry.number === e.number,
    );
    const unchanged = equal(classification(current), classification(e.before));
    const expected = equal(
      classification(current),
      classification(verified?.after ?? e.after),
    );
    // Interrupted additive write: recover only when all current classification
    // labels belong to the recorded before/after union. No full-set replacement.
    const partial =
      !verified &&
      classification(current).every((l) =>
        [...e.before, ...e.after].includes(l),
      ) &&
      classification(e.before).every(
        (l) => current.includes(l) || e.remove.includes(l),
      );
    if (live.pull_request || (!unchanged && !expected && !partial)) {
      results.push({
        number: e.number,
        skipped: "classification changed after this run",
      });
      continue;
    }
    const add = e.remove.filter((l) => !current.includes(l));
    const remove = e.add.filter((l) => current.includes(l));
    const action = { number: e.number, add, remove };
    record({ kind: "rollback-intent", ...action });
    if (apply) {
      if (add.length)
        api(["--method", "POST", `${issuePath(e.number)}/labels`], {
          labels: add,
        });
      for (const label of remove)
        api([
          "--method",
          "DELETE",
          `${issuePath(e.number)}/labels/${encodeURIComponent(label)}`,
        ]);
      const after = normalize(getIssue(api, e.number)).labels;
      if (
        !equal(classification(after), classification(e.before)) ||
        current.some((l) => !remove.includes(l) && !after.includes(l))
      )
        throw new Error(`rollback verification failed #${e.number}`);
      record({ kind: "rollback-verified", number: e.number, after });
    }
    results.push(action);
  }
  return results;
}

const query = `query($endCursor: String) { repository(owner:"mygogocash",name:"gogocash-monorepo") { issues(first:100,after:$endCursor,orderBy:{field:CREATED_AT,direction:DESC}) { totalCount pageInfo { hasNextPage endCursor } nodes { number title body state labels(first:100) { nodes { name } pageInfo { hasNextPage } } } } } }`;

function main(args) {
  const [command, ...options] = args;
  const flags = {};
  for (let i = 0; i < options.length; i++) {
    const key = options[i];
    if (key === "--apply") flags[key] = true;
    else if (
      [
        "--out",
        "--inventory",
        "--review",
        "--state",
        "--plan",
        "--journal",
        "--audit",
      ].includes(key) &&
      options[i + 1] &&
      !options[i + 1].startsWith("--")
    )
      flags[key] = options[++i];
    else throw new Error(`unknown or incomplete option ${key}`);
  }
  if (command === "inventory" && flags["--out"]) {
    save(
      flags["--out"],
      flattenPages(
        gh(["--paginate", "--slurp", "graphql", "-f", `query=${query}`]),
      ),
    );
  } else if (
    command === "plan" &&
    flags["--inventory"] &&
    flags["--out"] &&
    !flags["--apply"]
  ) {
    const plan = buildPlan(
      read(flags["--inventory"]),
      flags["--review"] ? read(flags["--review"]) : {},
      flags["--state"] ?? "open",
    );
    save(flags["--out"], plan);
    console.log(JSON.stringify(plan.summary, null, 2));
  } else if (
    command === "apply" &&
    flags["--plan"] &&
    flags["--audit"] &&
    flags["--apply"]
  ) {
    const plan = read(flags["--plan"]);
    validatePlan(plan);
    const dir = resolve(flags["--audit"]);
    mkdirSync(dir, { mode: 0o700 }); // A new directory is required for every run.
    save(`${dir}/plan.json`, plan);
    save(`${dir}/run.json`, {
      repository: repo,
      startedAt: new Date().toISOString(),
    });
    console.log(JSON.stringify(applyPlan(plan, `${dir}/journal.jsonl`)));
  } else if (
    command === "rollback" &&
    flags["--journal"] &&
    (!flags["--apply"] || flags["--audit"])
  ) {
    const entries = readFileSync(flags["--journal"], "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    let record = () => {};
    if (flags["--apply"]) {
      const dir = resolve(flags["--audit"]);
      mkdirSync(dir, { mode: 0o700 });
      save(`${dir}/input.json`, entries);
      record = (entry) => log(`${dir}/journal.jsonl`, entry);
    }
    console.log(
      JSON.stringify(
        rollback(entries, Boolean(flags["--apply"]), gh, record),
        null,
        2,
      ),
    );
  } else
    throw new Error(
      "Usage: inventory --out FILE | plan --inventory FILE [--review FILE] [--state open|closed|all] --out FILE | apply --plan FILE --audit NEW_DIR --apply | rollback --journal FILE [--apply --audit NEW_DIR]",
    );
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message.split("\n")[0]);
    process.exitCode = 1;
  }
}
