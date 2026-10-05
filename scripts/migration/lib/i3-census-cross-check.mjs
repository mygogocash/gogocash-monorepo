// I3 census.json cross-check (#3029, plan errata 11).
//
// A pure function over already-loaded JSON. It compares a money-conversion
// anomaly register with the census money-rule residue buckets per
// (collection, path, residue_class). No archive, no network, no document
// values and no ids.
//
// Exact where the path is judged at one scale. On a by-field path the bound
// is the census `scale_unchecked` count (missing, null or unrecognised
// currency), reported as `currency_unjudged`. A caller that already counted
// rows the census judged at another scale (a case or space variant, or a
// market currency such as VND) passes that number as `currency_unjudged` on
// the field; it replaces the derived bound. NaN and ±Infinity stay exact and
// count against register rows whose residue_class is null. `not_exact_at_scale`
// is not compared. A field marked `untyped: true` is reported under `untyped`
// and not compared; a register row on it fails as `register-only`.
//
// `nan` and `infinity` are the census counters as recorded. A caller that
// needs Decimal128 non-finite values left out passes double-only counters.

import { BASE_VOCABULARY, assertValueFree, isReportableCollection, isReportableNamespace } from "./reporter.mjs";
import { isReportableSegment, pointerOf } from "./walker.mjs";

export const I3_CROSS_CHECK_SCHEMA = "census-i3-cross-check/v1";

const RESIDUE = Object.freeze(["le_1e_7", "le_1e_6", "gt_1e_6"]);
const KINDS = Object.freeze([
  "non-finite",
  "register-only",
  "unknown-class",
  "total:unjudged-bound",
  ...RESIDUE,
  ...RESIDUE.map((name) => `${name}:unjudged-bound`),
]);

const VOCABULARY = new Set([
  ...BASE_VOCABULARY,
  I3_CROSS_CHECK_SCHEMA,
  "PASS",
  "FAIL",
  "result",
  "reconciliation",
  "register_rows",
  "census_rows",
  "currency_unjudged",
  "untyped",
  "failures",
  "kind",
  ...KINDS,
]);

export class I3CrossCheckError extends Error {
  constructor(code, at) {
    super(`${code} ${at}`);
    this.name = "I3CrossCheckError";
    this.code = code;
    this.at = at;
  }
}

function countAt(value, at) {
  if (!Number.isSafeInteger(value) || value < 0) throw new I3CrossCheckError("COUNT", at);
  return value;
}

function pathAt(path, at) {
  if (!Array.isArray(path) || !path.every((segment) => isReportableSegment(segment))) {
    throw new I3CrossCheckError("PATH", at);
  }
  return path;
}

function blank() {
  return { le_1e_7: 0, le_1e_6: 0, gt_1e_6: 0, nonFinite: 0, unknown: 0 };
}

function residueSum(counts) {
  return RESIDUE.reduce((sum, name) => sum + counts[name], 0);
}

/**
 * @param {object} census a migration-census result, already loaded
 * @param {{ rows: object[] }} register grouped counts, already loaded
 */
export function crossCheckMoneyAnomalies(census, register) {
  if (census === null || typeof census !== "object") throw new I3CrossCheckError("CENSUS", "census");
  const section = census.sections?.money;
  if (section === null || typeof section !== "object" || !Array.isArray(section.namespaces)) {
    throw new I3CrossCheckError("CENSUS_MONEY", "sections.money");
  }
  if (register === null || typeof register !== "object" || !Array.isArray(register.rows)) {
    throw new I3CrossCheckError("REGISTER", "rows");
  }

  const byCollection = new Map();
  let registerRows = 0;
  register.rows.forEach((row, index) => {
    const at = `rows[${index}]`;
    if (row === null || typeof row !== "object" || Array.isArray(row)) {
      throw new I3CrossCheckError("REGISTER_ROW", at);
    }
    for (const key of Object.keys(row)) {
      if (key !== "collection" && key !== "path" && key !== "residue_class" && key !== "count") {
        throw new I3CrossCheckError("REGISTER_FIELD", `${at}.${key}`);
      }
    }
    if (typeof row.collection !== "string" || !isReportableCollection(row.collection)) {
      throw new I3CrossCheckError("COLLECTION", `${at}.collection`);
    }
    const path = pathAt(row.path, `${at}.path`);
    const count = countAt(row.count, `${at}.count`);
    const residueClass = row.residue_class;
    let bucket;
    if (residueClass === null) bucket = "nonFinite";
    else if (typeof residueClass === "string" && RESIDUE.includes(residueClass)) bucket = residueClass;
    else if (typeof residueClass === "string") bucket = "unknown";
    else throw new I3CrossCheckError("RESIDUE_CLASS", `${at}.residue_class`);
    registerRows += count;
    let groups = byCollection.get(row.collection);
    if (groups === undefined) {
      groups = new Map();
      byCollection.set(row.collection, groups);
    }
    const pointer = pointerOf(path);
    const group = groups.get(pointer) ?? { path, counts: blank() };
    group.counts[bucket] += count;
    groups.set(pointer, group);
  });

  const failures = [];
  const seen = new Set();
  const record = (collection, path, kind) => {
    const key = `${collection}\u0000${pointerOf(path)}\u0000${kind}`;
    if (seen.has(key)) return;
    seen.add(key);
    failures.push({ collection, path, kind });
  };

  let paths = 0;
  let censusRows = 0;
  let currencyUnjudged = 0;
  let untyped = 0;

  const namespaces = [...section.namespaces].sort((a, b) => (a?.ns < b?.ns ? -1 : a?.ns > b?.ns ? 1 : 0));
  namespaces.forEach((entry, index) => {
    const at = `sections.money.namespaces[${index}]`;
    if (typeof entry?.ns !== "string" || !isReportableNamespace(entry.ns)) {
      throw new I3CrossCheckError("NAMESPACE", `${at}.ns`);
    }
    if (!Array.isArray(entry.fields)) throw new I3CrossCheckError("FIELDS", `${at}.fields`);
    const dot = entry.ns.indexOf(".");
    const collection = entry.ns.slice(dot + 1);
    const groups = byCollection.get(collection) ?? byCollection.get(entry.ns) ?? new Map();
    byCollection.delete(collection);
    byCollection.delete(entry.ns);

    for (const [fieldIndex, field] of entry.fields.entries()) {
      const fieldAt = `${at}.fields[${fieldIndex}]`;
      const path = pathAt(field?.path, `${fieldAt}.path`);
      const residue = field.residue;
      if (residue === null || typeof residue !== "object") throw new I3CrossCheckError("RESIDUE", `${fieldAt}.residue`);
      const counts = {};
      for (const name of RESIDUE) counts[name] = countAt(residue[name], `${fieldAt}.residue.${name}`);
      const nan = countAt(field.nan, `${fieldAt}.nan`);
      const infinity = countAt(field.infinity, `${fieldAt}.infinity`);
      const nonFinite = nan + infinity;
      const group = groups.get(pointerOf(path));
      groups.delete(pointerOf(path));
      const censusTotal = residueSum(counts) + nonFinite;

      if (field.untyped === true) {
        untyped += censusTotal;
        if (group !== undefined && residueSum(group.counts) + group.counts.nonFinite + group.counts.unknown > 0) {
          record(collection, path, "register-only");
        }
        continue;
      }

      let bound;
      if (Object.prototype.hasOwnProperty.call(field, "currency_unjudged")) {
        bound = countAt(field.currency_unjudged, `${fieldAt}.currency_unjudged`);
      } else if (field.asset_scale === "by-field") {
        bound = countAt(field.scale_unchecked ?? 0, `${fieldAt}.scale_unchecked`);
      } else {
        bound = 0;
      }
      paths += 1;
      censusRows += censusTotal;
      currencyUnjudged += bound;
      const target = group?.counts ?? blank();
      if (target.unknown > 0) record(collection, path, "unknown-class");
      if (target.nonFinite !== nonFinite) record(collection, path, "non-finite");
      if (bound === 0) {
        for (const name of RESIDUE) {
          if (target[name] !== counts[name]) record(collection, path, name);
        }
        continue;
      }
      for (const name of RESIDUE) {
        if (Math.abs(target[name] - counts[name]) > bound) record(collection, path, `${name}:unjudged-bound`);
      }
      if (Math.abs(residueSum(target) - residueSum(counts)) > bound) {
        record(collection, path, "total:unjudged-bound");
      }
    }
    for (const group of groups.values()) {
      if (residueSum(group.counts) + group.counts.nonFinite + group.counts.unknown > 0) {
        record(collection, group.path, "register-only");
      }
    }
  });

  for (const [collection, groups] of byCollection) {
    for (const group of groups.values()) {
      if (residueSum(group.counts) + group.counts.nonFinite + group.counts.unknown > 0) {
        record(collection, group.path, "register-only");
      }
    }
  }

  failures.sort((a, b) => {
    if (a.collection !== b.collection) return a.collection < b.collection ? -1 : 1;
    const left = pointerOf(a.path);
    const right = pointerOf(b.path);
    if (left !== right) return left < right ? -1 : 1;
    return a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0;
  });

  const report = {
    schema: I3_CROSS_CHECK_SCHEMA,
    result: failures.length === 0 ? "PASS" : "FAIL",
    reconciliation: {
      paths,
      register_rows: registerRows,
      census_rows: censusRows,
      currency_unjudged: currencyUnjudged,
      untyped,
    },
    failures,
  };
  assertValueFree(report, { vocabulary: VOCABULARY });
  return report;
}
