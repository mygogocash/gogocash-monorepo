// The D4-P workload plan (#3014, P3): which (collection x op) cells the
// scripted workload must drive, and how many times each.
//
// Basis. A collection is a target when its committed code contract lists at
// least one code_ref (packages/db/contracts/code/*.json, loaded by
// writer-map.mjs). As in the writer map, that is "reachable from code", not
// "written by code": the contracts carry no per-op information, so every
// target gets all four ops. A contract with no code_refs is listed in
// `excluded` with its reason instead of being silently dropped.
//
// Value-free. The plan holds collection names from the committed contracts
// (code, not data), the four op names and counts.

export const WORKLOAD_OPS = Object.freeze(["insert", "update", "replace", "delete"]);

const PLAN_SCHEMA = "d4p-workload-plan/v1";
const BASIS = "reachable-from-code-refs";
const MAX_PER_OP = 100;

/**
 * A collection name the workload can create and count: a plain name, not a
 * system collection, and not under the `_d4p_` prefix that the tally ignores
 * (the workload's own markers live there).
 */
const COLLECTION_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,119}$/;

function refuse(path, rule) {
  throw new Error(`${path}: refused (rule ${rule})`);
}

function collectionOf(contract, index) {
  const collection = contract?.namespace?.collection;
  const path = `contracts[${index}].namespace.collection`;
  if (typeof collection !== "string" || !COLLECTION_NAME.test(collection)) {
    refuse(path, "collection-name");
  }
  if (collection.startsWith("system.")) refuse(path, "system-collection");
  if (collection.startsWith("_d4p_")) refuse(path, "reserved-prefix");
  return collection;
}

/**
 * The sorted collections that have code refs, and every other contract with
 * the reason it is not driven.
 */
export function workloadTargets(contracts) {
  const seen = new Set();
  const targets = [];
  const excluded = [];
  [...contracts].forEach((contract, index) => {
    const collection = collectionOf(contract, index);
    if (seen.has(collection)) {
      refuse(`contracts[${index}].namespace.collection`, "duplicate-collection");
    }
    seen.add(collection);
    if (Array.isArray(contract.code_refs) && contract.code_refs.length > 0) {
      targets.push(collection);
    } else {
      excluded.push({ collection, reason: "no-code-refs" });
    }
  });
  const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  targets.sort(byName);
  excluded.sort((a, b) => byName(a.collection, b.collection));
  return { targets, excluded };
}

/**
 * Every target times every op, in that order, each expected `perOp` times.
 * `perOp` is an integer from 1 to 100.
 */
export function buildWorkloadPlan(contracts, { perOp = 1 } = {}) {
  if (!Number.isInteger(perOp) || perOp < 1 || perOp > MAX_PER_OP) {
    throw new RangeError(`perOp must be an integer from 1 to ${MAX_PER_OP}`);
  }
  const { targets, excluded } = workloadTargets(contracts);
  return {
    schema: PLAN_SCHEMA,
    basis: BASIS,
    perOp,
    cells: targets.flatMap((collection) =>
      WORKLOAD_OPS.map((op) => ({ collection, op, expected: perOp })),
    ),
    excluded,
  };
}
