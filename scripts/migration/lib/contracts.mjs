// Live data contracts (#3029, plan §3 "Output"): one contract per archive
// namespace, in the shape of packages/db/contracts/contract.schema.json, and
// each one checked with @gogocash/db's validateContract before it is
// returned.
//
// Inputs. Only the value-free CensusResult (its namespaces and keys
// sections) and the committed code contracts (packages/db/contracts/code).
// Nothing here reads a document, so a contract can hold nothing the census
// reporter did not already let through, plus code-derived names.
//
// What each contract says:
//   - namespace.db and namespace.collection from the archive, and the
//     run's source, "preview" or "live" (required; "code" is the
//     generator's);
//   - code_refs, options, indexes and versions from the collection's code
//     contract. Indexes keep their `source: "code"`: the live index list is
//     the index half of scan 8, which runs with the restored mongod. A
//     namespace no code names gets no refs, no indexes and the options of no
//     Mongoose model at all (no timestamps, autoIndex, versionKey or strict
//     mode; the name is taken literally);
//   - one path per observed path, with observed_types and presence counts
//     from the key census and source set to the run's, joined with its code
//     path when one exists (declared types, money scale, fidelity, type tag,
//     null meaning and constraints); and one path per declared path the
//     census never saw, with source "code", observed_types {} and presence
//     null;
//   - every disposition `unknown`: D0 decides them (plan §3 exit).
//
// mongo_enforced is filled only where the census knows it. Required, enum,
// min, max and match exist only in Mongoose unless the collection has a
// validator; without one they are "no", and with one they are "unknown",
// which the schema refuses for a live contract, so a live run with a
// validator fails closed until someone evaluates it. Immutable, default-null
// and ref constraints have no Mongo form: always "no". Anything else (an
// index-backed unique or ttl) is "unknown" until the index half of scan 8.

import { validateContract } from "../../../packages/db/src/validate-contract.ts";

import { splitNamespace } from "./engine.mjs";
import { pointerOf } from "./walker.mjs";
import { loadCodeContracts } from "./writer-map.mjs";

const CONTRACT_SOURCES = Object.freeze(["preview", "live"]);
const SCHEMA_ONLY_KINDS = new Set(["required", "enum", "min", "max", "match"]);
const NEVER_MONGO_KINDS = new Set(["immutable", "default-null"]);
const NO_MODEL_OPTIONS = Object.freeze({
  timestamps: false,
  autoIndex: false,
  versionKey: false,
  strict: false,
  collection_resolution: "explicit",
});

/** Emission failures carry a code and value-free locations only. */
export class ContractEmitError extends Error {
  constructor(code, detail, failures = []) {
    super(`${code}: ${detail}`);
    this.name = "ContractEmitError";
    this.code = code;
    this.failures = failures;
  }
}

function mongoEnforced(kind, hasValidator) {
  if (SCHEMA_ONLY_KINDS.has(kind)) return hasValidator ? "unknown" : "no";
  if (NEVER_MONGO_KINDS.has(kind) || kind.startsWith("ref:")) return "no";
  return "unknown";
}

function pathsOf(observedPaths, declaredPaths, source, hasValidator) {
  const observed = new Map(observedPaths.map((p) => [pointerOf(p.path), p]));
  const declared = new Map(
    declaredPaths.map((p) => [pointerOf(p.segments), p]),
  );
  const pointers = [
    ...new Set([...observed.keys(), ...declared.keys()]),
  ].sort();
  return pointers.map((pointer) => {
    const seen = observed.get(pointer);
    const code = declared.get(pointer);
    return {
      segments: [...(seen?.path ?? code.segments)],
      declared_types: [...(code?.declared_types ?? [])],
      observed_types: seen === undefined ? {} : { ...seen.types },
      presence: seen === undefined ? null : { ...seen.presence },
      disposition: "unknown",
      null_meaning_post_flip: code?.null_meaning_post_flip ?? "undecided",
      fidelity: code?.fidelity ?? "none",
      type_tag: code?.type_tag ?? false,
      money: code?.money ? structuredClone(code.money) : null,
      constraints: (code?.constraints ?? []).map((c) => ({
        kind: c.kind,
        mongo_enforced: mongoEnforced(c.kind, hasValidator),
        ref: c.ref,
      })),
      source: seen === undefined ? "code" : source,
    };
  });
}

function contractFor(entry, code, keys, source) {
  const { db, collection } = splitNamespace(entry.ns);
  const hasValidator =
    Array.isArray(entry.options) && entry.options.includes("validator");
  return {
    contract_version: code?.contract_version ?? 1,
    transform_version: code?.transform_version ?? 0,
    relation: "v1",
    namespace: { db, collection },
    source,
    code_refs: code === undefined ? [] : structuredClone(code.code_refs),
    options:
      code === undefined
        ? { ...NO_MODEL_OPTIONS }
        : structuredClone(code.options),
    paths: pathsOf(keys?.paths ?? [], code?.paths ?? [], source, hasValidator),
    indexes: code === undefined ? [] : structuredClone(code.indexes),
    collection_disposition: "unknown",
  };
}

let committed = null;

/**
 * One contract per namespace of `result` outside the system databases,
 * views excepted, as `{ ns, file, contract, json }` sorted by namespace.
 * `file` is `<db>.<collection>.json` (plan §3). Throws ContractEmitError when
 * the source is not "preview" or "live", a section is missing, or any
 * contract fails validateContract; nothing is returned in that case.
 */
export function emitContracts(result, { source, codeContracts } = {}) {
  if (!CONTRACT_SOURCES.includes(source)) {
    throw new ContractEmitError(
      "SOURCE_INVALID",
      "the contract source must be preview or live",
    );
  }
  const namespaces = result?.sections?.namespaces;
  const keys = result?.sections?.keys;
  if (
    !Array.isArray(namespaces?.namespaces) ||
    !Array.isArray(keys?.namespaces)
  ) {
    throw new ContractEmitError(
      "SECTION_MISSING",
      "the census result needs its namespaces and keys sections",
    );
  }
  if (codeContracts === undefined) {
    committed ??= loadCodeContracts();
    codeContracts = committed;
  }
  const code = new Map(codeContracts.map((c) => [c.namespace.collection, c]));
  const keysByNamespace = new Map(keys.namespaces.map((n) => [n.ns, n]));
  const statusOf = new Map(
    (namespaces.databases ?? []).map((d) => [d.db, d.status]),
  );

  const emitted = [];
  const failures = [];
  for (const entry of [...namespaces.namespaces].sort((a, b) =>
    a.ns < b.ns ? -1 : 1,
  )) {
    const { db, collection } = splitNamespace(entry.ns);
    if (statusOf.get(db) === "system" || entry.type === "view") continue;
    const contract = contractFor(
      entry,
      code.get(collection),
      keysByNamespace.get(entry.ns),
      source,
    );
    const checked = validateContract(contract);
    if (!checked.ok) {
      for (const error of checked.errors)
        failures.push({ ns: entry.ns, at: error.at, rule: error.rule });
      continue;
    }
    emitted.push({
      ns: entry.ns,
      file: `${entry.ns}.json`,
      contract,
      json: `${JSON.stringify(contract, null, 2)}\n`,
    });
  }
  if (failures.length > 0) {
    const shown = failures
      .slice(0, 20)
      .map((f) => `${f.ns} ${f.at} ${f.rule}`)
      .join("; ");
    throw new ContractEmitError(
      "CONTRACT_INVALID",
      `${failures.length} contract check(s) failed: ${shown}`,
      failures,
    );
  }
  return emitted;
}
