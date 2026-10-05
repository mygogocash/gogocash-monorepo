#!/usr/bin/env node
/**
 * d0-exit — the D0 exit evaluator (#3029, plan §3 exit).
 *
 *   node scripts/migration/d0-exit.mjs --census <census output directory> \
 *     --out <new or empty directory outside the repository>
 *
 * WHAT IT READS. One census output directory, as census.mjs writes it:
 * census.json and contracts/<db>.<collection>.json, each contract checked
 * with validateContract. Nothing else: no database, no network, no GitHub.
 * census.mjs writes every disposition `unknown`, so decided dispositions are
 * evaluated by replacing those preview contracts in contracts/ with decided
 * ones first (census.md, "Decided contracts"); an unedited output never
 * meets the exit.
 *
 * WHAT IT DECIDES. Each criterion of the plan §3 exit, as met or not met
 * with a count and a fixed reason (CRITERIA, in report order):
 *   census-blockers          the census's own blockers are 0
 *   namespaces-have-contracts
 *                            every namespace the writer map reconciles
 *                            (code-known, or unknown to code) has a contract;
 *                            the unknown ones are also listed for review, and
 *                            their contracts' dispositions decide them
 *   dispositions-decided     no contract or contract path is `unknown`, and
 *                            every path the key census observed is listed
 *                            in its namespace's contract
 *   edges-disposed           every nonzero edge counter has a disposition in
 *                            lib/edge-dispositions.mjs that is neither
 *                            `block` nor `unknown`; a kind with no entry
 *                            fails closed
 *   duplicates-ticketed      no duplicate key and no cross-user mycashback
 *                            collision is left: each needs a filed ticket;
 *                            and every unique check was evaluated
 *   orphans-ticketed         no orphan or unresolvable reference of a listed
 *                            source is left, likewise
 *   reconciled-count-recorded, user-key-map-recorded and
 *   usermycashbacks-disposition-recorded
 *                            the writer-map reconciliation and the user-key
 *                            map are in the census, and the usermycashbacks
 *                            contract has a decided disposition
 * The exit is met only when every criterion is met. It never files a ticket
 * and cannot see filed ones, so a duplicate or an orphan keeps its criterion
 * not met (`drafts-to-file`) until it is fixed in Mongo and a new census no
 * longer finds it; a group the census left out of its tickets is
 * `groups-left-out`, and a unique check the census could not evaluate (its
 * duplicates unknown) is `checks-not-evaluated`. A `pending` decision in the
 * table (decision 12 for -0) is listed under pending_decisions and does not
 * block the exit.
 *
 * WHAT IT WRITES. In `--out`: d0-exit.json and d0-exit.md, the value-free
 * report, and tickets/<kind>-<NNN>.md, one draft per duplicate check,
 * mycashback collision set and orphaned reference source, in the house issue
 * style (title, labels, What, Why it matters, Where to look, Pre-existing,
 * Related). The census's own ticket caps carry over; what it left out is
 * counted in the draft. `--out` follows census.mjs's rules: outside this
 * repository and its worktrees, an existing parent, new or empty and not a
 * symbolic link, mode 700, files mode 600 written exclusively, and re-checked
 * by device, inode and real path before each write. Everything is evaluated
 * and rendered before `--out` is created, so a failure writes nothing.
 *
 * VALUE-FREE. The report passes the census reporter's assertValueFree:
 * namespaces, normalised paths, counter kinds, fixed labels, counts and HMAC
 * ids. A counter kind the edge census never reports is printed as
 * UNLISTED_COUNTER, never echoed. Every value a draft interpolates is checked
 * the same way (a namespace, a path segment, an HMAC id, a count or a label
 * the census itself emits), and the rest of a draft is fixed prose.
 *
 * Exit 0 the exit is met (report written), 3 not met (report and drafts
 * written), 1 a census or contract that is malformed or invalid, or a
 * value-free check that failed, 2 a usage error, a census directory without
 * census.json or contracts/, a census file the process cannot read (by error
 * code only) or a refused --out.
 */
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { validateContract } from "../../packages/db/src/validate-contract.ts";

import {
  CODEC_COLUMNS,
  DISPOSITIONS,
  EDGE_DISPOSITIONS,
  PENDING_DECISIONS,
  dispositionOf,
} from "./lib/edge-dispositions.mjs";
import { edgeCensusScan } from "./lib/edge-census.mjs";
import { isHmacId } from "./lib/hmac-ids.mjs";
import { insideAny, realPathOf, repositoryRootIdentities } from "./lib/out-path.mjs";
import { referencesScan } from "./lib/references.mjs";
import { BASE_VOCABULARY, ValueFreeError, isReportableNamespace, renderReport } from "./lib/reporter.mjs";
import { CENSUS_SCHEMA } from "./lib/types.mjs";
import { uniquenessScan } from "./lib/uniqueness.mjs";
import { isReportableSegment, pointerOf } from "./lib/walker.mjs";

export const D0_EXIT_SCHEMA = "d0-exit/v1";

/** How a counter kind the edge census never reports is printed. */
export const UNLISTED_COUNTER = "<unlisted-counter>";

export const CRITERIA = Object.freeze([
  "census-blockers",
  "namespaces-have-contracts",
  "dispositions-decided",
  "edges-disposed",
  "duplicates-ticketed",
  "orphans-ticketed",
  "reconciled-count-recorded",
  "user-key-map-recorded",
  "usermycashbacks-disposition-recorded",
]);

const REASONS = [
  "census-blockers",
  "namespaces-without-contract",
  "unknown-dispositions",
  "blocking-or-undisposed",
  "drafts-to-file",
  "groups-left-out",
  "checks-not-evaluated",
  "missing",
  "no-contract",
  "undecided",
  "no-table-entry",
  "unknown",
];

const USAGE =
  "usage: node scripts/migration/d0-exit.mjs --census <census output directory> --out <new or empty directory outside the repository>\n";

/** Every counter kind the edge census can report (its vocabulary holds other labels too). */
const KNOWN_COUNTERS = new Set(edgeCensusScan.vocabulary);
/** The labels a draft may print: those the uniqueness and references scans emit. */
const CENSUS_LABELS = new Set([...uniquenessScan.vocabulary, ...referencesScan.vocabulary]);
const CONTRACT_FILE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,250}\.json$/;
const DOCUMENT_COUNTERS = ["documents_over_8mb", "documents_over_16mb"];
const JUDGED = new Set(["fidelity", "type-tag", "block"]);
/** A writer-map namespace status (writer-map.mjs); only the first two need a contract. */
const WRITER_MAP_STATUSES = ["code-known", "unknown", "view", "canary"];

/** A malformed census or contract: exit 1, with a code and a location, never a value. */
class D0ExitError extends Error {
  constructor(code, detail) {
    super(`${code} ${detail}`);
    this.name = "D0ExitError";
    this.code = code;
  }
}

/** A refused --out or an unreadable census directory: exit 2. */
class Refusal extends Error {
  constructor(code, detail) {
    super(`${code} ${detail}`);
    this.name = "Refusal";
    this.code = code;
  }
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const sum = (values) => values.reduce((a, b) => a + b, 0);
const byKey = (key) => (a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0);

function expect(condition, at) {
  if (!condition) throw new D0ExitError("CENSUS_SHAPE", at);
}

const arrayAt = (value, at) => {
  expect(Array.isArray(value), at);
  return value;
};
const objectAt = (value, at) => {
  expect(isObject(value), at);
  return value;
};
const countAt = (value, at) => {
  expect(isCount(value), at);
  return value;
};
const nsAt = (value, at) => {
  expect(isReportableNamespace(value), at);
  return value;
};
const pathAt = (value, at) => {
  expect(Array.isArray(value) && value.every(isReportableSegment), at);
  return [...value];
};

// ---------------------------------------------------------------------------
// Contracts

/** Each contract checked: valid, and in the file its namespace names. */
function checkedContracts(contracts) {
  const byNs = new Map();
  for (const { file, contract } of contracts) {
    const name = typeof file === "string" && CONTRACT_FILE.test(file) ? file : "a contract file";
    const checked = validateContract(contract);
    const ns = `${contract?.namespace?.db}.${contract?.namespace?.collection}`;
    if (!checked.ok || !isReportableNamespace(ns) || `${ns}.json` !== file || byNs.has(ns)) {
      throw new D0ExitError("CONTRACT_INVALID", name);
    }
    byNs.set(ns, contract);
  }
  return byNs;
}

// ---------------------------------------------------------------------------
// Edges

function judgeEdges(census, canary, dispositions) {
  const kinds = new Map();
  const blocking = [];
  const undisposed = [];
  const pending = [];
  const judge = (ns, scope, path, kind, count) => {
    if (count === 0) return;
    const entry = dispositionOf(kind, dispositions);
    const counter = entry !== null || KNOWN_COUNTERS.has(kind) ? kind : UNLISTED_COUNTER;
    const disposition = entry === null ? "none" : JUDGED.has(entry.disposition) ? entry.disposition : "unknown";
    const summary = kinds.get(counter) ?? {
      counter,
      disposition,
      columns: entry === null ? [] : entry.columns.filter((c) => CODEC_COLUMNS.includes(c)),
      ...(entry?.pending ? { pending: entry.pending } : {}),
      entries: 0,
      count: 0,
    };
    summary.entries += 1;
    summary.count += count;
    kinds.set(counter, summary);
    const row = { ns, scope, path, counter, count };
    if (disposition === "none") undisposed.push({ ...row, reason: "no-table-entry" });
    else if (disposition === "unknown") undisposed.push({ ...row, reason: "unknown" });
    else if (disposition === "block") blocking.push(row);
    else if (entry.pending) pending.push({ ...row, decision: entry.pending });
  };
  const edges = objectAt(census.sections.edges, "sections.edges");
  arrayAt(edges.namespaces, "sections.edges.namespaces").forEach((n, i) => {
    const at = `sections.edges.namespaces[${i}]`;
    const ns = nsAt(n?.ns, `${at}.ns`);
    if (canary.has(ns)) return;
    for (const [field, scope] of [
      ["paths", "path"],
      ["levels", "level"],
    ]) {
      arrayAt(n[field], `${at}.${field}`).forEach((entry, j) => {
        const where = `${at}.${field}[${j}]`;
        const path = pathAt(entry?.path, `${where}.path`);
        for (const [kind, count] of Object.entries(objectAt(entry.counters, `${where}.counters`))) {
          judge(ns, scope, path, kind, countAt(count, `${where}.counters`));
        }
      });
    }
    for (const kind of DOCUMENT_COUNTERS) judge(ns, "document", [], kind, countAt(n[kind], `${at}.${kind}`));
  });
  return {
    kinds: [...kinds.values()].sort(byKey("counter")),
    blocking,
    undisposed,
    pending_decisions: pending,
  };
}

// ---------------------------------------------------------------------------
// Ticket drafts

/** A value a draft prints, checked for its kind first. */
const show = {
  ns(value) {
    if (!isReportableNamespace(value)) throw new ValueFreeError("namespace", "ticket draft");
    return `\`${value}\``;
  },
  path(value) {
    if (!Array.isArray(value) || !value.every(isReportableSegment)) throw new ValueFreeError("segment", "ticket draft");
    return `\`${pointerOf(value)}\``;
  },
  index(value) {
    if (!Array.isArray(value) || value.length === 0 || !value.every(isReportableSegment)) {
      throw new ValueFreeError("segment", "ticket draft");
    }
    return `\`${value.join(".")}\``;
  },
  label(value) {
    if (!CENSUS_LABELS.has(value)) throw new ValueFreeError("string", "ticket draft");
    return `\`${value}\``;
  },
  ids(value) {
    if (!Array.isArray(value) || !value.every(isHmacId)) throw new ValueFreeError("string", "ticket draft");
    return value.length === 0 ? "none" : value.map((id) => `\`${id}\``).join(", ");
  },
  id(value) {
    if (!isHmacId(value)) throw new ValueFreeError("string", "ticket draft");
    return `\`${value}\``;
  },
  n(value) {
    if (!isCount(value)) throw new ValueFreeError("number", "ticket draft");
    return String(value);
  },
};

/** `n word` or `n words`, the count checked. */
const counted = (n, word, words = `${word}s`) => `${show.n(n)} ${n === 1 ? word : words}`;

const PREAMBLE =
  "<!-- D0 ticket draft from scripts/migration/d0-exit.mjs (#3029). Not filed. Value-free: namespaces, paths, counts and per-run HMAC ids only. Review it, then file it in the house issue style. -->";
const KEY_CUSTODY =
  "The HMAC ids name documents only under the census run's per-run key; its custody, or a recompute path, is an open decision (docs/migration/census.md).";
const PRE_EXISTING =
  "Yes. The census reads stored data, so this predates the census run; no pull request introduced it.";
const RELATED = "- Part of #3029 (the D0 census), under #3009.";

function draftText({ title, priority, what, why, where }) {
  return `${[
    PREAMBLE,
    "",
    `# Migration D0: ${title}`,
    "",
    `Labels: \`migration\`, \`database\`, \`${priority}\`, \`solve: both\``,
    "",
    "## What",
    "",
    ...what,
    "",
    "## Why it matters",
    "",
    why,
    "",
    "## Where to look",
    "",
    where,
    "",
    "## Pre-existing",
    "",
    PRE_EXISTING,
    "",
    "## Related",
    "",
    RELATED,
  ].join("\n")}\n`;
}

const leftOutLine = (omitted, cap) =>
  omitted === 0
    ? []
    : [
        "",
        `The census left ${show.n(omitted)} more ${cap} out of its tickets (its per-check cap); fix these, then run it again to list the rest.`,
      ];

function duplicateDraft(ns, check, leftOut) {
  const index = show.index(check.index?.segments);
  const options =
    Array.isArray(check.options) && check.options.length > 0 ? check.options.map(show.label).join(", ") : "none";
  const rows = check.tickets.map(
    (t, i) => `| ${i + 1} | ${show.n(t.documents)} | ${show.ids(t.ids)} | ${show.n(t.ids_omitted)} |`,
  );
  return draftText({
    title: `duplicate keys under the unique check ${index} in ${show.ns(ns)}`,
    priority: "p1",
    what: [
      `The D0 census re-checked the unique ${index} (source ${show.label(check.source)}; options: ${options}) over ${show.ns(ns)}: ${counted(check.indexed_documents, "indexed document")}, ${counted(check.duplicate_keys, "duplicated key")} held by ${counted(check.duplicate_documents, "document")}.`,
      "",
      "| Key group | Documents | Document ids (HMAC-SHA-256, per-run key) | Ids not listed |",
      "| --- | --- | --- | --- |",
      ...rows,
      ...leftOutLine(leftOut, "key groups"),
    ],
    why: "Plan §3 exits D0 only when every duplicate has a ticket, fixed in Mongo first through `ops-run` or modeled in the target schema. Postgres builds this unique after the load (plan §4), so a duplicate left in place fails the D3 constraint build (I6).",
    where: `The run's \`census.json\`, section \`uniqueness\`, namespace ${show.ns(ns)}, check ${index}. ${KEY_CUSTODY}`,
  });
}

function moneyRiskDraft(links, leftOut) {
  const ns = links.ns;
  const collisions = objectAt(links.cross_user_collisions, "mycashback_links.cross_user_collisions");
  const rows = links.tickets.map(
    (t, i) =>
      `| ${i + 1} | ${show.id(t.mycashback_id)} | ${show.n(t.documents)} | ${show.ids(t.ids)} | ${show.n(t.ids_omitted)} |`,
  );
  return draftText({
    title: `mycashback ids held by more than one user in ${show.ns(ns)} (money risk)`,
    priority: "p0",
    what: [
      `In ${show.ns(ns)}, ${counted(collisions.ids, "normalised mycashback id is", "normalised mycashback ids are each")} held by more than one user (${counted(collisions.users, "user")}; ${show.n(collisions.exact_key)} stored as the same BSON value, ${show.n(collisions.normalised_only)} equal only after normalisation).`,
      "",
      "| Collision | Mycashback id (HMAC-SHA-256, per-run key) | Holders | Holder ids | Ids not listed |",
      "| --- | --- | --- | --- | --- |",
      ...rows,
      ...leftOutLine(leftOut, "collisions"),
    ],
    why: "Plan §3 scan 6: each cross-user collision is a money-risk ticket, because two users could settle against one balance. D0 exits only when every one has a ticket, fixed in Mongo first through `ops-run` or modeled.",
    where: `The run's \`census.json\`, section \`uniqueness\`, \`mycashback_links\` for ${show.ns(ns)}. ${KEY_CUSTODY}`,
  });
}

function orphanDraft(source, leftOut) {
  const rows = source.tickets.map((t, i) => {
    const missing = t.reason === "orphan" ? show.id(t.missing_id) : "none";
    return `| ${i + 1} | ${show.label(t.reason)} | ${missing} | ${show.n(t.references)} | ${show.n(t.documents)} | ${show.ids(t.ids)} | ${show.n(t.ids_omitted)} |`;
  });
  const target = objectAt(source.target, "user_key_map.target");
  const targetNs = target.ns === undefined ? "no target collection" : show.ns(target.ns);
  return draftText({
    title: `orphaned ${show.label(source.relation)} references in ${show.ns(source.ns)} at ${show.path(source.path)}`,
    priority: "p2",
    what: [
      `The ${show.label(source.relation)} source at ${show.path(source.path)} in ${show.ns(source.ns)} points at ${targetNs} (status ${show.label(target.status)}): ${counted(source.references, "reference")}, ${counted(source.orphans, "orphan")} across ${counted(source.orphan_targets, "missing target")}, ${show.n(source.unresolvable)} unresolvable.`,
      "",
      "| Group | Reason | Missing target id (HMAC-SHA-256, per-run key) | References | Documents | Document ids | Ids not listed |",
      "| --- | --- | --- | --- | --- | --- | --- |",
      ...rows,
      ...leftOutLine(leftOut, "groups"),
    ],
    why: "Plan §3 exits D0 only when every orphan has a ticket, fixed in Mongo first through `ops-run` or modeled. The user-key map feeds the erasure scan (I5) and the parity oracle (§9.5), and a foreign key in Postgres needs every reference to resolve or be modeled.",
    where: `The run's \`census.json\`, section \`references\`, \`user_key_map\` row for ${show.ns(source.ns)} at ${show.path(source.path)}. ${KEY_CUSTODY}`,
  });
}

/** The duplicate, money-risk and orphan drafts, numbered per kind in census order. */
function ticketDrafts(census) {
  const uniqueness = objectAt(census.sections.uniqueness, "sections.uniqueness");
  const references = objectAt(census.sections.references, "sections.references");
  const drafts = { duplicate: [], "money-risk": [], orphan: [] };
  const totals = {
    duplicate: 0,
    moneyRisk: 0,
    orphan: 0,
    leftOut: 0,
    duplicateLeftOut: 0,
    orphanLeftOut: 0,
    candidates: 0,
    notEvaluated: 0,
  };

  arrayAt(uniqueness.namespaces, "sections.uniqueness.namespaces").forEach((n, i) => {
    const at = `sections.uniqueness.namespaces[${i}]`;
    const ns = nsAt(n?.ns, `${at}.ns`);
    arrayAt(n.checks, `${at}.checks`).forEach((check, j) => {
      const where = `${at}.checks[${j}]`;
      // A unique the census could not evaluate carries no tickets or counts:
      // its duplicates are unknown, which census-blockers counts and
      // duplicates-ticketed keeps not met.
      expect(check?.status === "evaluated" || check?.status === "not_evaluated", `${where}.status`);
      if (check.status === "not_evaluated") {
        totals.notEvaluated += 1;
        return;
      }
      const tickets = arrayAt(check.tickets, `${where}.tickets`);
      const keys = countAt(check.duplicate_keys, `${where}.duplicate_keys`);
      const leftOut = Math.max(countAt(check.tickets_omitted, `${where}.tickets_omitted`), keys - tickets.length);
      totals.duplicate += tickets.length;
      totals.duplicateLeftOut += leftOut;
      if (tickets.length + leftOut > 0) drafts.duplicate.push(duplicateDraft(ns, check, leftOut));
    });
  });
  arrayAt(uniqueness.mycashback_links, "sections.uniqueness.mycashback_links").forEach((links, i) => {
    const where = `sections.uniqueness.mycashback_links[${i}]`;
    nsAt(links?.ns, `${where}.ns`);
    const tickets = arrayAt(links.tickets, `${where}.tickets`);
    const ids = countAt(links.cross_user_collisions?.ids, `${where}.cross_user_collisions.ids`);
    const leftOut = Math.max(countAt(links.tickets_omitted, `${where}.tickets_omitted`), ids - tickets.length);
    totals.moneyRisk += tickets.length;
    totals.duplicateLeftOut += leftOut;
    if (tickets.length + leftOut > 0) drafts["money-risk"].push(moneyRiskDraft(links, leftOut));
  });
  arrayAt(references.user_key_map, "sections.references.user_key_map").forEach((source, i) => {
    const where = `sections.references.user_key_map[${i}]`;
    nsAt(source?.ns, `${where}.ns`);
    pathAt(source.path, `${where}.path`);
    if (source.kind !== "listed") {
      totals.candidates += countAt(source.orphans ?? 0, `${where}.orphans`);
      return;
    }
    const tickets = arrayAt(source.tickets, `${where}.tickets`);
    for (const field of ["references", "orphans"]) countAt(source[field], `${where}.${field}`);
    const expected =
      countAt(source.orphan_targets, `${where}.orphan_targets`) +
      (countAt(source.unresolvable, `${where}.unresolvable`) > 0 ? 1 : 0);
    const leftOut = Math.max(countAt(source.tickets_omitted, `${where}.tickets_omitted`), expected - tickets.length);
    totals.orphan += tickets.length;
    totals.orphanLeftOut += leftOut;
    if (tickets.length + leftOut > 0) drafts.orphan.push(orphanDraft(source, leftOut));
  });

  const files = [];
  for (const [kind, texts] of Object.entries(drafts)) {
    texts.forEach((text, i) => files.push({ file: `${kind}-${String(i + 1).padStart(3, "0")}.md`, text }));
  }
  totals.leftOut = totals.duplicateLeftOut + totals.orphanLeftOut;
  return { files, totals };
}

// ---------------------------------------------------------------------------
// The evaluation

function criterion(id, met, count, reason) {
  return met ? { criterion: id, status: "met", count } : { criterion: id, status: "not_met", count, reason };
}

/**
 * Evaluates the plan §3 exit over one census result and its contracts
 * (`[{ file, contract }]`). Returns the value-free report and the ticket
 * drafts (`[{ file, text }]`); writes nothing. `dispositions` replaces the
 * edge-disposition table for tests.
 */
export function evaluateD0Exit({ census, contracts }, { dispositions = EDGE_DISPOSITIONS } = {}) {
  objectAt(census, "census.json");
  if (census.schema !== CENSUS_SCHEMA)
    throw new D0ExitError("CENSUS_SCHEMA", "census.json is not a migration-census/v1 result");
  objectAt(census.sections, "sections");
  const byNs = checkedContracts(contracts);

  // 1. The census's own blockers.
  const blockers = Object.values(objectAt(census.blockers, "blockers")).map((n) => countAt(n, "blockers"));
  const blockerCount = sum(blockers);

  // 2. Namespaces: each with a contract. One no code names is listed for
  // review; its contract's dispositions (criterion 3) decide it.
  const map = objectAt(census.sections.writer_map, "sections.writer_map");
  const mapped = arrayAt(map.namespaces, "sections.writer_map.namespaces").map((n, i) => {
    const ns = nsAt(n?.ns, `sections.writer_map.namespaces[${i}].ns`);
    expect(WRITER_MAP_STATUSES.includes(n.status), `sections.writer_map.namespaces[${i}].status`);
    return { ns, status: n.status };
  });
  const unknownNamespaces = mapped.filter((n) => n.status === "unknown").map(({ ns }) => ({ ns }));
  const withoutContract = mapped
    .filter((n) => (n.status === "unknown" || n.status === "code-known") && !byNs.has(n.ns))
    .map(({ ns }) => ({ ns }));

  // 3. Dispositions: none unknown, and none missing. A path the key census
  // observed that its contract does not list (a field first seen in a newer
  // archive than the one the contracts were decided over) is undecided too.
  const keys = objectAt(census.sections.keys, "sections.keys");
  const observed = new Map();
  arrayAt(keys.namespaces, "sections.keys.namespaces").forEach((n, i) => {
    const at = `sections.keys.namespaces[${i}]`;
    const ns = nsAt(n?.ns, `${at}.ns`);
    expect(!observed.has(ns), `${at}.ns`);
    observed.set(
      ns,
      arrayAt(n.paths, `${at}.paths`).map((p, j) => pathAt(p?.path, `${at}.paths[${j}].path`)),
    );
  });
  const unknownDispositions = [];
  for (const [ns, contract] of [...byNs].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const paths = contract.paths.filter((p) => p.disposition === "unknown").length;
    const listed = new Set(contract.paths.map((p) => JSON.stringify(p.segments)));
    const unlisted = (observed.get(ns) ?? []).filter((path) => !listed.has(JSON.stringify(path))).length;
    const collection = contract.collection_disposition === "unknown";
    if (paths > 0 || unlisted > 0 || collection) {
      unknownDispositions.push({
        ns,
        collection_disposition: collection ? "unknown" : "decided",
        unknown_paths: paths,
        unlisted_paths: unlisted,
      });
    }
  }
  const unknownCount = sum(
    unknownDispositions.map(
      (u) => u.unknown_paths + u.unlisted_paths + (u.collection_disposition === "unknown" ? 1 : 0),
    ),
  );

  // 4. Edges, against the table. The W0 canary namespace is synthetic.
  const namespacesSection = objectAt(census.sections.namespaces, "sections.namespaces");
  const canary = new Set(
    arrayAt(namespacesSection.canary ?? [], "sections.namespaces.canary").map((c, i) =>
      nsAt(c?.ns, `sections.namespaces.canary[${i}].ns`),
    ),
  );
  const edges = judgeEdges(census, canary, dispositions);
  const edgeGaps = edges.blocking.length + edges.undisposed.length;

  // 5 and 6. Duplicates and orphans, as drafts.
  const { files, totals } = ticketDrafts(census);
  const ticketCriterion = (id, groups, leftOut, notEvaluated = 0) =>
    criterion(
      id,
      groups + leftOut + notEvaluated === 0,
      groups + leftOut + notEvaluated,
      notEvaluated > 0 ? "checks-not-evaluated" : leftOut > 0 ? "groups-left-out" : "drafts-to-file",
    );

  // 7 to 9. What the exit must record.
  const reconciled = ["code_collections", "code_known_namespaces", "unknown_namespaces", "code_only_collections"].every(
    (k) => isCount(map[k]),
  );
  const userKeyMap = census.sections.references.user_key_map;
  const usermycashbacks = [...byNs.values()].filter((c) => c.namespace.collection === "usermycashbacks");
  const undecided = usermycashbacks.filter((c) => c.collection_disposition === "unknown").length;

  const criteria = [
    criterion("census-blockers", blockerCount === 0, blockerCount, "census-blockers"),
    criterion(
      "namespaces-have-contracts",
      withoutContract.length === 0,
      withoutContract.length,
      "namespaces-without-contract",
    ),
    criterion("dispositions-decided", unknownCount === 0, unknownCount, "unknown-dispositions"),
    criterion("edges-disposed", edgeGaps === 0, edgeGaps, "blocking-or-undisposed"),
    ticketCriterion(
      "duplicates-ticketed",
      totals.duplicate + totals.moneyRisk,
      totals.duplicateLeftOut,
      totals.notEvaluated,
    ),
    ticketCriterion("orphans-ticketed", totals.orphan, totals.orphanLeftOut),
    criterion(
      "reconciled-count-recorded",
      reconciled,
      reconciled ? map.code_collections - map.code_only_collections : 0,
      "missing",
    ),
    criterion("user-key-map-recorded", userKeyMap.length > 0, userKeyMap.length, "missing"),
    criterion(
      "usermycashbacks-disposition-recorded",
      usermycashbacks.length > 0 && undecided === 0,
      usermycashbacks.length === 0 ? 0 : undecided || usermycashbacks.length,
      usermycashbacks.length === 0 ? "no-contract" : "undecided",
    ),
  ];
  const report = {
    schema: D0_EXIT_SCHEMA,
    exit: criteria.every((c) => c.status === "met") ? "met" : "not_met",
    criteria,
    edges,
    unknown_namespaces: unknownNamespaces,
    namespaces_without_contract: withoutContract,
    unknown_dispositions: unknownDispositions,
    tickets: {
      duplicate_groups: totals.duplicate,
      money_risk_groups: totals.moneyRisk,
      orphan_groups: totals.orphan,
      groups_left_out: totals.leftOut,
      candidate_orphans: totals.candidates,
      unique_checks_not_evaluated: totals.notEvaluated,
      drafts: files.map((d) => d.file),
    },
  };
  return { report, drafts: files };
}

/** The labels a d0-exit report may hold, beside the census base vocabulary. */
function vocabularyFor(report) {
  return new Set([
    ...BASE_VOCABULARY,
    D0_EXIT_SCHEMA,
    "exit",
    "met",
    "not_met",
    "criteria",
    "criterion",
    "status",
    "count",
    "reason",
    ...CRITERIA,
    ...REASONS,
    "edges",
    "kinds",
    "counter",
    "disposition",
    "columns",
    "pending",
    "entries",
    "blocking",
    "undisposed",
    "pending_decisions",
    "decision",
    "scope",
    "level",
    "document",
    "none",
    ...DISPOSITIONS,
    ...CODEC_COLUMNS,
    ...PENDING_DECISIONS,
    ...Object.keys(EDGE_DISPOSITIONS),
    ...KNOWN_COUNTERS,
    UNLISTED_COUNTER,
    "unknown_namespaces",
    "namespaces_without_contract",
    "unknown_dispositions",
    "collection_disposition",
    "decided",
    "unknown_paths",
    "unlisted_paths",
    "tickets",
    "duplicate_groups",
    "money_risk_groups",
    "orphan_groups",
    "groups_left_out",
    "candidate_orphans",
    "unique_checks_not_evaluated",
    "drafts",
    ...report.tickets.drafts,
  ]);
}

/** The report as JSON and markdown, checked value-free. */
function renderD0Exit(report) {
  const { json, markdown } = renderReport(report, { vocabulary: vocabularyFor(report) });
  return { json, markdown: markdown.replace(/^# Migration census\n/, "# Migration D0 exit\n") };
}

// ---------------------------------------------------------------------------
// Input

function lstatOrNull(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return null;
    throw error;
  }
}

function parsed(text, code, detail) {
  try {
    return JSON.parse(text);
  } catch {
    throw new D0ExitError(code, detail);
  }
}

/** `read()`, a filesystem error refused as an unreadable census (exit 2), by code only. */
function readable(label, read) {
  try {
    return read();
  } catch (error) {
    if (typeof error?.code === "string" && /^E[A-Z]+$/.test(error.code)) {
      throw new Refusal("CENSUS_UNREADABLE", `${label} cannot be read (${error.code})`);
    }
    throw error;
  }
}

/** census.json and every contracts/*.json of a census output directory. */
function readCensusDir(dir) {
  const censusFile = join(dir, "census.json");
  const contractsDir = join(dir, "contracts");
  const file = readable("the census directory", () => lstatOrNull(censusFile));
  const directory = readable("the census directory", () => lstatOrNull(contractsDir));
  if (file === null || !file.isFile() || directory === null || !directory.isDirectory()) {
    throw new Refusal(
      "CENSUS_UNREADABLE",
      "--census must name a census output directory holding census.json and contracts/ (no symbolic links)",
    );
  }
  const census = parsed(
    readable("census.json", () => readFileSync(censusFile, "utf8")),
    "CENSUS_SHAPE",
    "census.json is not JSON",
  );
  const contracts = readable("contracts/", () => readdirSync(contractsDir))
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => {
      const label = CONTRACT_FILE.test(name) ? name : "a contract file";
      const stat = readable(label, () => lstatSync(join(contractsDir, name)));
      if (!stat.isFile()) throw new D0ExitError("CONTRACT_INVALID", label);
      return {
        file: name,
        contract: parsed(
          readable(label, () => readFileSync(join(contractsDir, name), "utf8")),
          "CONTRACT_INVALID",
          label,
        ),
      };
    });
  return { census, contracts };
}

// ---------------------------------------------------------------------------
// --out, under census.mjs's rules

const identityOfStat = (stat) => `${stat.dev}:${stat.ino}`;

function checkOut(outArg, roots) {
  const absolute = resolve(outArg);
  if (insideAny(realPathOf(absolute), roots)) {
    throw new Refusal(
      "OUT_INSIDE_REPOSITORY",
      `${absolute}: D0 exit outputs stay outside the repository and its worktrees`,
    );
  }
  let parent = null;
  try {
    parent = statSync(dirname(absolute));
  } catch (error) {
    if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") throw error;
  }
  if (parent === null || !parent.isDirectory())
    throw new Refusal("OUT_PARENT_MISSING", `${absolute}: create its parent first`);
  const stat = lstatOrNull(absolute);
  if (stat !== null) {
    if (stat.isSymbolicLink()) throw new Refusal("OUT_SYMLINK", `${absolute}: name the directory itself`);
    if (!stat.isDirectory()) throw new Refusal("OUT_NOT_DIRECTORY", `${absolute}: name a directory`);
    if (readdirSync(absolute).length > 0)
      throw new Refusal("OUT_NOT_EMPTY", `${absolute}: name a new or empty directory`);
  }
  return absolute;
}

function prepareOut(outArg, roots) {
  const absolute = checkOut(outArg, roots);
  try {
    mkdirSync(absolute, { mode: 0o700 });
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
  }
  let fd;
  try {
    fd = openSync(absolute, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  } catch (error) {
    if (error?.code === "ELOOP") throw new Refusal("OUT_SYMLINK", `${absolute}: name the directory itself`);
    throw error;
  }
  let identity;
  try {
    fchmodSync(fd, 0o700);
    identity = identityOfStat(fstatSync(fd));
  } finally {
    closeSync(fd);
  }
  const path = realpathSync.native(absolute);
  const guarded = { path, identity };
  assertUnchanged([guarded], roots);
  if (readdirSync(path).length > 0) throw new Refusal("OUT_NOT_EMPTY", `${absolute}: name a new or empty directory`);
  return guarded;
}

function assertUnchanged(guarded, roots) {
  for (const { path, identity } of guarded) {
    let stat;
    let now;
    try {
      stat = lstatSync(path);
      now = realpathSync.native(path);
    } catch {
      throw new Refusal("OUT_CHANGED", `${path}: the output directory was moved or replaced during the run`);
    }
    if (insideAny(now, roots)) throw new Refusal("OUT_INSIDE_REPOSITORY", `${now}: moved into the repository`);
    if (stat.isSymbolicLink() || !stat.isDirectory() || identityOfStat(stat) !== identity || now !== path) {
      throw new Refusal("OUT_CHANGED", `${path}: the output directory was moved or replaced during the run`);
    }
  }
}

function writeOutputs(out, roots, { json, markdown, drafts }) {
  const guarded = [out];
  const write = (path, content) => {
    assertUnchanged(guarded, roots);
    writeFileSync(path, content, { mode: 0o600, flag: "wx" });
  };
  write(join(out.path, "d0-exit.json"), json);
  write(join(out.path, "d0-exit.md"), markdown);
  if (drafts.length === 0) return;
  assertUnchanged(guarded, roots);
  const tickets = join(out.path, "tickets");
  mkdirSync(tickets, { mode: 0o700 });
  const stat = lstatSync(tickets);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Refusal("OUT_CHANGED", `${tickets}: the tickets directory was replaced during the run`);
  }
  guarded.push({ path: tickets, identity: identityOfStat(stat) });
  for (const { file, text } of drafts) write(join(tickets, file), text);
}

// ---------------------------------------------------------------------------
// The CLI

function parseArgs(argv) {
  const args = { census: null, out: null };
  for (let i = 0; i < argv.length; i += 2) {
    const key = { "--census": "census", "--out": "out" }[argv[i]];
    const value = argv[i + 1];
    if (key === undefined || args[key] !== null || value === undefined || value.startsWith("--")) return null;
    args[key] = value;
  }
  return args.census === null || args.out === null ? null : args;
}

/** The CLI. `deps` replaces stdout, stderr and the repository root for tests. */
export async function main(argv, deps = {}) {
  const stdout = deps.stdout ?? ((text) => process.stdout.write(text));
  const stderr = deps.stderr ?? ((text) => process.stderr.write(text));
  const args = parseArgs(argv);
  if (args === null) {
    stderr(USAGE);
    return 2;
  }
  const repoRoot = realPathOf(deps.repoRoot ?? resolve(dirname(fileURLToPath(import.meta.url)), "../.."));
  const roots = repositoryRootIdentities(repoRoot);
  try {
    checkOut(args.out, roots);
    const { report, drafts } = evaluateD0Exit(readCensusDir(args.census));
    const { json, markdown } = renderD0Exit(report);
    const out = prepareOut(args.out, roots);
    writeOutputs(out, roots, { json, markdown, drafts });
    const notMet = report.criteria.filter((c) => c.status !== "met").length;
    stdout(
      `d0-exit: exit ${report.exit === "met" ? "met" : "not met"} (${notMet} of ${CRITERIA.length} criteria not met); wrote d0-exit.json, d0-exit.md and ${drafts.length} ticket drafts to ${out.path}\n`,
    );
    return report.exit === "met" ? 0 : 3;
  } catch (error) {
    if (error instanceof Refusal) {
      stderr(`d0-exit: ${error.message}\n`);
      return 2;
    }
    if (error instanceof D0ExitError) {
      stderr(`d0-exit: ${error.message}\n`);
    } else if (error instanceof ValueFreeError) {
      stderr(`d0-exit: value-free check failed (${error.code} at ${error.at})\n`);
    } else if (typeof error?.code === "string" && /^E[A-Z]+$/.test(error.code)) {
      stderr(`d0-exit: cannot read or write (${error.code})\n`);
    } else {
      stderr(`d0-exit: unexpected failure (${error?.name ?? "Error"})\n`);
    }
    return 1;
  }
}

const invokedDirectly = (() => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (invokedDirectly) process.exitCode = await main(process.argv.slice(2));
