// The W1 S5 plan (design 2.3). Pure: it reads repo files through an injected
// readFile, classifies them and hashes what it will print. It runs no SQL, no
// connection and no child process.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { parseDomains } from "../../../packages/db/src/ddl/domains.ts";
import { READ_MODELS } from "../../../packages/db/src/roles/admin-definer-grants.ts";
import { ADMIN_SESSION_DEFINERS } from "../../../packages/db/src/ddl/admin-session.ts";
import { W1_READ_DEFINERS } from "../../../packages/db/src/ddl/w1-reads.ts";
import { W1_PUBLIC_READ_DEFINERS } from "../../../packages/db/src/ddl/w1-public-reads.ts";
import { classifyTransaction } from "./sqltext.mjs";

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** The subcommands of the S5 CLI, in the order the help and the design list them. */
export const SUBCOMMANDS = Object.freeze(["plan", "fingerprint", "db", "roles-diff", "hyperdrive-verify", "rotate"]);

export class PlanError extends Error {
  constructor(code) {
    super(code);
    this.name = "PlanError";
    this.code = code;
  }
}

export function readRepoFile(relative) {
  return readFileSync(join(REPO_ROOT, relative), "utf8");
}

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

export const WORKERS = Object.freeze({
  customer: "gogocash-customer-api-preview",
  admin: "gogocash-admin-api-preview",
});

const DOMAINS = parseDomains(JSON.parse(readRepoFile("packages/db/ddl/domains.json")));
export const D1_SCHEMAS = Object.freeze([...Object.keys(DOMAINS.schemas), "raw", "sync"]);

export const BRIDGE_SCHEMA_FILES = Object.freeze([
  "apps/sync-bridge/src/state/sync-schema.sql",
  "apps/sync-bridge/src/state/control-schema.sql",
]);

/** Runtime tables: the bridge and the reverse mirror create them at start, so a definer may not need them yet. */
export const RUNTIME_TABLES = Object.freeze({
  "sync.forward_pause": "the bridge creates it at start (apps/sync-bridge/src/apply/ownership.ts)",
  "sync.ownership": "the reverse mirror creates it at start (apps/sync-bridge/src/reverse/schema.ts)",
});

/** Read-only checks that run before any DDL. */
export const PRECHECKS = Object.freeze(["load-window-closed", "bridge-schema"]);

/** Read-only steps that run after the apply. */
export const READ_STEPS = Object.freeze(["post-check"]);

/** The apply order is the contract. Each draft's definers are the ones its file creates. */
export const SQL_STEPS = Object.freeze([
  Object.freeze({
    id: "draft:admin-session",
    file: "packages/db/ddl/draft/admin-session.sql",
    tx: "wrap",
    definers: ADMIN_SESSION_DEFINERS,
  }),
  Object.freeze({
    id: "draft:w1-reads",
    file: "packages/db/ddl/draft/w1-reads.sql",
    tx: "wrap",
    definers: W1_READ_DEFINERS,
  }),
  Object.freeze({
    id: "draft:w1-public-reads",
    file: "packages/db/ddl/draft/w1-public-reads.sql",
    tx: "wrap",
    definers: W1_PUBLIC_READ_DEFINERS,
  }),
  Object.freeze({ id: "roles", file: "packages/db/roles/roles.sql", tx: "self" }),
  Object.freeze({ id: "hand-off", file: "packages/db/roles/admin-definer-owner.sql", tx: "self" }),
]);

const BRIDGE_SHAPES = [
  [/^CREATE SCHEMA IF NOT EXISTS ([a-z_][a-z0-9_]*)$/, (m) => ({ schema: m[1], table: null, column: null })],
  [
    /^CREATE TABLE IF NOT EXISTS ([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*) \(/,
    (m) => ({ schema: m[1], table: m[2], column: null }),
  ],
  [
    /^ALTER TABLE ([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*) ADD COLUMN IF NOT EXISTS ([a-z_][a-z0-9_]*) /,
    (m) => ({ schema: m[1], table: m[2], column: m[3] }),
  ],
];

/**
 * The objects the bridge's schema statements create, in file order. Only the
 * three shapes the bridge accepts (store.ts) pass; anything else throws
 * SCHEMA_SHAPE, so the check fails closed.
 */
export function bridgeObjects(texts) {
  const objects = [];
  for (const text of texts) {
    const statements = text
      .split("\n")
      .filter((line) => !/^\s*--/.test(line))
      .join("\n")
      .split(/;[ \t]*$/m);
    for (const raw of statements) {
      const statement = raw.trim();
      if (statement === "") continue;
      const shape = BRIDGE_SHAPES.map(([pattern, build]) => {
        const match = pattern.exec(statement);
        return match === null ? null : build(match);
      }).find((found) => found !== null);
      if (shape === undefined) throw new PlanError("SCHEMA_SHAPE");
      objects.push(shape);
    }
  }
  return objects;
}

/** The psql line a human runs for one step: one transaction for a wrap step, none added for a self step. */
export function psqlLine(step) {
  const single = step.tx === "wrap" ? " --single-transaction" : "";
  return `psql -X${single} -v ON_ERROR_STOP=1 -d "$PGDATABASE" -f ${step.file}`;
}

/**
 * Reads and classifies every step file and every bridge file. A class that
 * differs from the declared one throws TX_MISMATCH. The plan digest covers
 * the target, the draft, every step and every precheck file, so a change to
 * any of them changes the digest the founder confirms.
 */
export function buildPlan({ draft = "definers", expectTarget = null, readFile = readRepoFile } = {}) {
  if (draft !== "definers") throw new PlanError("DRAFT");
  const texts = new Map();
  const steps = SQL_STEPS.map((step) => {
    const text = readFile(step.file);
    texts.set(step.file, text);
    const tx = classifyTransaction(text);
    if (tx !== step.tx) throw new PlanError("TX_MISMATCH");
    return {
      id: step.id,
      tx,
      file: { path: step.file, sha256: sha256(text) },
      psql: psqlLine({ tx, file: step.file }),
    };
  });
  const bridgeTexts = BRIDGE_SCHEMA_FILES.map((path) => readFile(path));
  BRIDGE_SCHEMA_FILES.forEach((path, index) => texts.set(path, bridgeTexts[index]));
  const bridge = bridgeObjects(bridgeTexts);
  const prechecks = [
    { id: "load-window-closed", files: [] },
    {
      id: "bridge-schema",
      files: BRIDGE_SCHEMA_FILES.map((path, index) => ({ path, sha256: sha256(bridgeTexts[index]) })),
    },
  ];
  const canonical = JSON.stringify({
    v: 2,
    target: expectTarget,
    draft,
    steps: steps.map((step) => ({ id: step.id, tx: step.tx, path: step.file.path, sha256: step.file.sha256 })),
    prechecks: prechecks.map((check) => ({
      id: check.id,
      files: check.files.map((file) => ({ path: file.path, sha256: file.sha256 })),
    })),
  });
  return {
    draft,
    target: expectTarget,
    steps,
    prechecks,
    bridge,
    // The exact text each path was hashed from. The apply sends these, never a re-read.
    texts,
    planDigest: expectTarget === null ? null : sha256(canonical).slice(0, 16),
  };
}

/** The plan as the lines the CLI prints, each `w1-s5: <key>: <value>`. */
export function renderPlan(plan) {
  const lines = [];
  for (const step of plan.steps) {
    lines.push(`w1-s5: step ${step.id} ${step.tx} ${step.file.path} sha256=${step.file.sha256}`);
    lines.push(`w1-s5: psql ${step.id}: ${step.psql}`);
  }
  for (const check of plan.prechecks) {
    const files = check.files.map((file) => ` ${file.path} sha256=${file.sha256}`).join("");
    lines.push(`w1-s5: precheck ${check.id}:${files === "" ? " read-only, no file" : files}`);
  }
  const total = READ_MODELS.reduce((sum, model) => sum + model.functions.length, 0);
  const parts = READ_MODELS.map((model) => `${model.functions.length} ${model.owner}`).join(", ");
  lines.push(`w1-s5: post-check ${total} functions (${parts})`);
  lines.push(`w1-s5: plan_digest: ${plan.planDigest ?? "unset (pass --expect-target)"}`);
  lines.push("w1-s5: runbook: docs/migration/w1-s5-runbook.md (section 4 has the founder steps)");
  lines.push("w1-s5: next: roles-diff (separate; never part of db --apply)");
  return lines;
}
