// The collection privileges of gogocash_ops_rw (#3015, plan G6), derived from
// the committed ops-run step manifests.
//
// WHY. The interim writer map gives every collection to the API and the
// worker and names no ops consumer, so the generator gave gogocash_ops_rw
// listCollections alone, and every ops-run step that writes a collection would
// fail with code 13. The steps that write a collection (purge-identity-documents
// and backfill-gototrack-detection-retention) each read their collection from
// a reviewed manifest in apps/ops-run/manifests, so the manifests are the
// source of truth for what ops-run touches.
//
// WHAT OPS-RUN SENDS. A DML step sends count, aggregate and a multi update on
// its manifest ns (and hello, which needs no privilege); its pre-apply dump
// sends aggregate and a paged find with a projection on the same ns. MongoDB
// authorizes count, aggregate and find with the find action and update with
// the update action, so the grant is find and update on each manifest ns and
// nothing else: never insert or remove (the ops-run command guard refuses
// delete and findAndModify in every phase, and insert everywhere but
// sync_barrier), never readWrite. On the server, find and update also
// authorize findAndModify in its update form (no remove, no upsert), which
// can change nothing update cannot; an upsert or a remove still needs insert
// or remove and is refused with code 13.
//
// THE BARRIER. The sync-barrier step (#3016) writes no collection of the map:
// it runs as the fixed ops_barrier role (insert on sync_barrier only,
// lib/g6-roles.mjs), sends hello, a listCollections for sync_barrier with
// authorizedCollections, and one insert of a {_id, at} document, which the
// guard allows into sync_barrier and nowhere else. So it is classified
// "barrier", gets no ops grant, and its insert is the one write on the target
// that ops_barrier, not gogocash_ops_rw, models.
//
// WHAT STAYS OUT. collMod (images-on, images-off), replSetResizeOplog and
// setClusterParameter (oplog-retention) are DDL or cluster commands. They are
// not collection DML, so they never reach gogocash_ops_rw; they belong to a
// separate, time-boxed ops DDL role (gogocash_ops_ddl) that is a founder
// decision (#3042, apps/ops-run/README.md decision 3). The same holds for the
// cluster-level reads of the check steps and oplog-retention (listDatabases,
// replSetGetStatus, serverStatus, getCmdLineOpts, getClusterParameter, and the
// local.oplog.rs and config.system.preimages reads): none is a collection of
// the plan database, so none is granted here.
//
// THE PIN. opsRunCoverageProblems compares the live ops-run registry and
// command guard with these grants, so a new step that writes a collection the
// grants miss, a grant no step needs, or a guard that starts allowing another
// write fails a test instead of failing in production with code 13. The
// guard's writes come from its own WRITE_COMMANDS map (opsRunGuardWrites),
// not from a list of command names, and any write outside the ones the ops
// roles model (update, collMod and the barrier insert on the target,
// replSetResizeOplog and setClusterParameter on admin, and createRole /
// updateRole / dropRole on admin for the G6 role-plan steps) is a problem, so
// an admin-level bulkWrite or the findandmodify alias cannot slip past it. The
// barrier insert is a problem too while no barrier step is live.
//
// VALUE-FREE AND DETERMINISTIC. This module never imports the driver and never
// connects. Errors name the rule that failed and a position, never a manifest
// value, a path or file content; the same manifests always give the same
// grants in the same order.

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { G6RoleError, isGrantableCollection } from "./g6-roles.mjs";

/** The committed ops-run manifests, one JSON file per DML step. */
export const OPS_RUN_MANIFESTS = new URL(
  "../../../apps/ops-run/manifests/",
  import.meta.url,
);

/** The ops-run command guard, whose WRITE_COMMANDS map lists every write ops-run may send. */
export const OPS_RUN_COMMANDS = new URL(
  "../../../apps/ops-run/src/commands.ts",
  import.meta.url,
);

/** The guard's write map: one top-level `const WRITE_COMMANDS ... = new Map<...>([ ... ]);`. */
const WRITE_MAP_DECLARATION =
  /^(?:export\s+)?const\s+WRITE_COMMANDS\b[^=\n]*=\s*new\s+Map(?:<[^>\n]*>)?\(\[([\s\S]*?)\]\);/gm;
/** One `["name", "database"]` entry of the write map. */
const WRITE_MAP_ENTRY =
  /\[\s*"([A-Za-z][A-Za-z0-9]{0,63})"\s*,\s*"([a-z]+)"\s*\]/g;

const guardError = (rule) => new G6RoleError("G6_OPS_GUARD_INVALID", rule);

/**
 * `source` without block comments, whole-line comments and trailing
 * ` // ` comments, so a commented-out entry is not a write and a comment that
 * happens to contain "]);" cannot end the map early.
 */
function withoutComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .map((line) => line.replace(/\s\/\/\s.*$/, ""))
    .join("\n");
}

/**
 * Every write the ops-run command guard allows, read from the WRITE_COMMANDS
 * map in its source (apps/ops-run/src/commands.ts by default) rather than
 * from a list of command names someone thought to try: [{database, name}],
 * sorted by database then name, deep-frozen. classifyCommand returns "write"
 * only for a name in that map, so a write added to the guard reaches the pin
 * whatever its name. Comments are ignored. Throws
 * G6_OPS_GUARD_INVALID, never quoting the source or the path, when the file
 * cannot be read, when there is not exactly one declaration, when an entry is
 * not a ["name", "database"] string literal, when an entry repeats, or when
 * the source changes the map after declaring it.
 */
export function opsRunGuardWrites(file = OPS_RUN_COMMANDS) {
  let source;
  try {
    source = readFileSync(file instanceof URL ? file : String(file), "utf8");
  } catch {
    throw guardError("the ops-run command guard cannot be read");
  }
  const code = withoutComments(source);
  const declarations = [...code.matchAll(WRITE_MAP_DECLARATION)];
  if (declarations.length !== 1) {
    throw guardError(
      `the guard must declare WRITE_COMMANDS once as new Map([...]); found ${declarations.length}`,
    );
  }
  if (/\bWRITE_COMMANDS\s*\.\s*(?:set|delete|clear)\b/.test(code)) {
    throw guardError(
      "the guard must not change WRITE_COMMANDS after declaring it",
    );
  }
  const body = declarations[0][1];
  if (!/^[\s,]*$/.test(body.replace(WRITE_MAP_ENTRY, ""))) {
    throw guardError(
      'every WRITE_COMMANDS entry must be a ["name", "database"] string literal',
    );
  }
  const writes = new Map();
  for (const [, name, database] of body.matchAll(WRITE_MAP_ENTRY)) {
    const key = `${database}\u0000${name}`;
    if (writes.has(key)) {
      throw guardError(
        `WRITE_COMMANDS entry ${writes.size + 1} repeats an earlier entry`,
      );
    }
    writes.set(key, Object.freeze({ database, name }));
  }
  return Object.freeze([...writes.keys()].sort().map((key) => writes.get(key)));
}

/**
 * The actions an ops-run DML step needs on its collection: find covers count,
 * aggregate and the pre-apply dump's paged find; update covers the multi
 * update. hello needs no privilege.
 */
export const OPS_RUN_DML_ACTIONS = Object.freeze(["find", "update"]);

/**
 * Every live ops-run step and the kind of privilege it needs: "dml" steps
 * write one collection and get OPS_RUN_DML_ACTIONS on it, "ddl" steps send
 * collMod or cluster commands and belong to the separate DDL role, "barrier"
 * steps insert into sync_barrier only and run as the fixed ops_barrier role,
 * "roles" steps createRole / updateRole / dropRole the g6-roles/v1 plan on
 * admin (break-glass today), and "check" steps only read. A new step must be
 * added here before the pin passes.
 */
export const OPS_RUN_STEP_CLASSES = Object.freeze({
  "backfill-gototrack-detection-retention": "dml",
  "g6-roles-create": "roles",
  "g6-roles-drift": "check",
  "g6-roles-revoke": "roles",
  "images-coverage": "check",
  "images-off": "ddl",
  "images-on": "ddl",
  "oplog-retention": "ddl",
  "oplog-window": "check",
  "preimage-storage": "check",
  "purge-identity-documents": "dml",
  "sync-barrier": "barrier",
});

const STEP_CLASSES = new Set(["barrier", "check", "ddl", "dml", "roles"]);
/**
 * Every write the ops-run guard may allow, as name@database, and the role
 * that authorizes it: update on the target is gogocash_ops_rw's
 * (OPS_RUN_DML_ACTIONS on the manifest collections); collMod on the target
 * and replSetResizeOplog and setClusterParameter on admin are the proposed
 * gogocash_ops_ddl role's (lib/g6-ops-ddl-role.mjs, whose test maps each to
 * an action the role holds); insert on the target is the fixed ops_barrier
 * role's (insert on sync_barrier only), and the guard allows it into
 * sync_barrier alone; createRole / updateRole / dropRole on admin are the
 * G6 role-plan steps' (g6-roles-create, g6-roles-revoke), run as break-glass
 * until founder decision 3 names another principal. Any other write the
 * guard allows, whatever its name or database (bulkWrite, the findandmodify
 * alias, delete, insert on admin), is one no ops role models, so the pin
 * reports it.
 */
const MODELED_WRITES = new Set([
  "collMod@target",
  "createRole@admin",
  "dropRole@admin",
  "insert@target",
  "replSetResizeOplog@admin",
  "setClusterParameter@admin",
  "update@target",
  "updateRole@admin",
]);
/** The barrier insert, modelled only while a barrier step needs it. */
const BARRIER_WRITE = "insert@target";
/** Role-plan writes, modelled only while a roles step is live. */
const ROLE_WRITES = new Set([
  "createRole@admin",
  "dropRole@admin",
  "updateRole@admin",
]);

const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const manifestError = (rule) =>
  new G6RoleError("G6_OPS_MANIFEST_INVALID", rule);

/**
 * The gogocash_ops_rw grants for the manifests in `dir`: one entry per
 * distinct manifest `ns`, sorted by collection, each with
 * OPS_RUN_DML_ACTIONS, deep-frozen. Throws G6_OPS_MANIFEST_INVALID for an
 * unreadable directory or file, a file that is not JSON, or a manifest whose
 * ns is missing or breaks the collection rule (including system.* and
 * sync_barrier).
 */
export function opsRunGrants(dir = OPS_RUN_MANIFESTS) {
  let path;
  let files;
  try {
    // A file: URL or a path, with or without a trailing slash.
    path = dir instanceof URL ? fileURLToPath(dir) : String(dir);
    files = readdirSync(path)
      .filter((name) => name.endsWith(".json"))
      .sort();
  } catch {
    throw manifestError("the ops-run manifest directory cannot be read");
  }
  const collections = new Set();
  files.forEach((name, index) => {
    const where = `manifest ${index + 1} of ${files.length} (sorted by file name)`;
    let text;
    try {
      text = readFileSync(join(path, name), "utf8");
    } catch {
      throw manifestError(`${where}: cannot be read`);
    }
    let manifest;
    try {
      manifest = JSON.parse(text);
    } catch {
      // JSON.parse quotes the input in its message, so it is not passed on.
      throw manifestError(`${where}: not valid JSON`);
    }
    if (!isObject(manifest) || !isGrantableCollection(manifest.ns)) {
      throw manifestError(
        `${where}: ns must be a collection name matching ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,119}$, not system.* and not sync_barrier`,
      );
    }
    collections.add(manifest.ns);
  });
  return Object.freeze(
    [...collections].sort().map((collection) =>
      Object.freeze({
        collection,
        actions: Object.freeze([...OPS_RUN_DML_ACTIONS]),
      }),
    ),
  );
}

/** The collections a step names: its inputs.ns and each pre-apply dump part's ns. */
function namedCollections(step) {
  const names = [];
  if (isObject(step.inputs) && step.inputs.ns !== undefined) {
    names.push(step.inputs.ns);
  }
  if (Array.isArray(step.preApplyDump)) {
    for (const part of step.preApplyDump) names.push(part?.ns);
  }
  return names;
}

/**
 * Why the ops-run registry, its command guard and the ops grants disagree,
 * as a sorted list of problems naming step ids, collections and commands
 * (all committed names, never data); empty when every write is covered and
 * nothing is over-granted.
 *
 * `steps` are shaped like registry.get(id): {id, kind, inputs, preApplyDump}.
 * `grants` are shaped like opsRunGrants(). `writeCommands` lists
 * {database, name} for every command the guard classifies as a write, as
 * opsRunGuardWrites() reads them from the guard's WRITE_COMMANDS map.
 */
export function opsRunCoverageProblems({
  steps,
  grants,
  classes = OPS_RUN_STEP_CLASSES,
  writeCommands,
}) {
  const problems = new Set();
  if (!Array.isArray(steps)) problems.add("steps: must be an array");
  if (!Array.isArray(grants)) problems.add("grants: must be an array");
  if (!isObject(classes)) problems.add("classes: must be an object");
  if (!Array.isArray(writeCommands)) {
    problems.add("writeCommands: must be an array");
  }
  if (problems.size > 0) return [...problems].sort();

  const granted = new Map();
  for (const grant of grants) {
    const collection = grant?.collection;
    const actions = Array.isArray(grant?.actions) ? grant.actions : [];
    granted.set(
      collection,
      new Set([...(granted.get(collection) ?? []), ...actions]),
    );
    for (const action of actions) {
      if (!OPS_RUN_DML_ACTIONS.includes(action)) {
        problems.add(
          `grant ${collection}: holds ${action}, beyond ${OPS_RUN_DML_ACTIONS.join(" and ")}`,
        );
      }
    }
  }

  const live = new Set();
  const written = new Set();
  for (const step of steps) {
    const id = step?.id;
    live.add(id);
    if (!Object.hasOwn(classes, id)) {
      problems.add(`step ${id}: not classified in OPS_RUN_STEP_CLASSES`);
      continue;
    }
    const stepClass = classes[id];
    if ((stepClass === "check") !== (step.kind === "check")) {
      problems.add(
        `step ${id}: classified ${stepClass} but its kind is ${step.kind ?? "absent"}`,
      );
    }
    const named = namedCollections(step);
    if (stepClass !== "dml") {
      if (named.length > 0 || step.preApplyDump !== undefined) {
        problems.add(
          `step ${id}: a ${stepClass} step names a collection in inputs.ns or preApplyDump; classify it dml`,
        );
      }
      continue;
    }
    if (!isObject(step.inputs) || typeof step.inputs.ns !== "string") {
      problems.add(
        `step ${id}: a dml step must name its collection in inputs.ns`,
      );
    }
    for (const collection of named) {
      written.add(collection);
      const actions = granted.get(collection);
      if (actions === undefined) {
        problems.add(
          `step ${id}: names ${collection}, which no ops grant covers`,
        );
        continue;
      }
      for (const action of OPS_RUN_DML_ACTIONS) {
        if (!actions.has(action)) {
          problems.add(
            `grant ${collection}: lacks ${action}, which step ${id} needs`,
          );
        }
      }
    }
  }

  for (const [id, stepClass] of Object.entries(classes)) {
    if (!STEP_CLASSES.has(stepClass)) {
      problems.add(
        `class ${id}: ${stepClass} is not barrier, check, ddl, dml or roles`,
      );
    }
    if (!live.has(id)) problems.add(`class ${id}: no live step has this id`);
  }
  for (const collection of granted.keys()) {
    if (!written.has(collection)) {
      problems.add(
        `grant ${collection}: no dml step names it (over-privilege)`,
      );
    }
  }

  const barrierLive = steps.some(
    (step) =>
      Object.hasOwn(classes, step?.id) && classes[step.id] === "barrier",
  );
  const rolesLive = steps.some(
    (step) =>
      Object.hasOwn(classes, step?.id) && classes[step.id] === "roles",
  );
  for (const command of writeCommands) {
    const database = command?.database;
    const name = command?.name;
    const write = `${name}@${database}`;
    if (!MODELED_WRITES.has(write)) {
      problems.add(
        `guard: allows ${name} on ${database}, which no ops role (gogocash_ops_rw, gogocash_ops_ddl, ops_barrier or the G6 role-plan steps) models`,
      );
    } else if (write === BARRIER_WRITE && !barrierLive) {
      problems.add(
        `guard: allows ${name} on ${database}, which only a barrier step needs, and none is live (over-privilege)`,
      );
    } else if (ROLE_WRITES.has(write) && !rolesLive) {
      problems.add(
        `guard: allows ${name} on ${database}, which only a roles step needs, and none is live (over-privilege)`,
      );
    }
  }
  return [...problems].sort();
}
