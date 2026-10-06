// Scan 1: namespaces and their options (#3029, plan §3), from the archive's
// namespace metadata.
//
// Per namespace it reports the mongodump type, which collection options are
// set (by name: collation, validator, capped, timeseries, clusteredIndex,
// expireAfterSeconds, viewOn, changeStreamPreAndPostImages, ...), the few
// option values that are sizes or counts, the change-stream image option as
// the label pre_post_images "enabled" or "disabled" (the plan's image option,
// which decides whether the D4 mirror can read pre-images; "unknown" for a
// namespace the prelude did not describe), and index counts by kind. Option
// values that can hold data (a validator, a view pipeline, a partial filter,
// a collation locale) are never reported, only their presence.
//
// Per database it reports a status: "system" (admin, config, local; counted,
// never walked), "expected" (named by --expect-db) or "unexpected". An
// unexpected non-empty database blocks (plan §3 scan 1), as do documents for
// a namespace the prelude did not list and a namespace type this scan does
// not know.
//
// Canary namespaces (ctx.options.canaryNamespaces: the synthetic documents of
// the W0 canary scan, lib/canary-scan.mjs) are counted like any other and
// listed under `canary`, but never raise a blocker: a database that holds
// nothing else gets the status "canary", and only documents outside them make
// an unexpected database block. Without the option the section is unchanged.

import { splitNamespace } from "./engine.mjs";
import { normalizeSegment } from "./walker.mjs";

const NAMESPACE_TYPES = new Set(["collection", "view", "timeseries"]);

/** createCollection options, as listCollections returns them. */
const KNOWN_OPTIONS = [
  "autoIndexId",
  "capped",
  "changeStreamPreAndPostImages",
  "clusteredIndex",
  "collation",
  "comment",
  "encryptedFields",
  "expireAfterSeconds",
  "flags",
  "idIndex",
  "indexOptionDefaults",
  "max",
  "pipeline",
  "recordPreImages",
  "size",
  "storageEngine",
  "timeseries",
  "uuid",
  "validationAction",
  "validationLevel",
  "validator",
  "viewOn",
  "writeConcern",
];
const KNOWN_OPTION_SET = new Set(KNOWN_OPTIONS);

const GRANULARITIES = ["seconds", "minutes", "hours"];

const IMAGE_STATES = ["enabled", "disabled", "unknown"];

/**
 * "enabled" when changeStreamPreAndPostImages (6.0+) or the older
 * recordPreImages (4.4 and 5.0) turns images on; "disabled" when the option
 * is off or absent, which is mongod's default.
 */
function imageState(options) {
  const images = options.changeStreamPreAndPostImages;
  const enabled =
    (isObject(images) && images.enabled === true) || options.recordPreImages === true;
  return enabled ? "enabled" : "disabled";
}

const INDEX_COUNTS = [
  "total",
  "unique",
  "sparse",
  "partial",
  "ttl",
  "text",
  "geo",
  "hashed",
  "wildcard",
  "collation",
  "case_insensitive",
  "hidden",
];

/** A count from canonical EJSON: a number, Int32/Double (.value) or Long. */
function countOf(value) {
  let n = Number.NaN;
  if (typeof value === "number") n = value;
  else if (value !== null && typeof value === "object") {
    if (typeof value.value === "number") n = value.value;
    else if (typeof value.toNumber === "function") n = value.toNumber();
  }
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** A dotted field name from the metadata, as reportable path segments. */
const fieldPath = (field) => String(field).split(".").map((s) => normalizeSegment(s, 0));

function describeIndexes(indexes) {
  const counts = Object.fromEntries(INDEX_COUNTS.map((name) => [name, 0]));
  for (const index of indexes) {
    counts.total += 1;
    if (index.unique === true) counts.unique += 1;
    if (index.sparse === true) counts.sparse += 1;
    if (index.hidden === true) counts.hidden += 1;
    if (isObject(index.partialFilterExpression)) counts.partial += 1;
    if (index.expireAfterSeconds !== undefined) counts.ttl += 1;
    if (isObject(index.collation)) {
      counts.collation += 1;
      const strength = countOf(index.collation.strength);
      if (strength !== null && strength <= 2) counts.case_insensitive += 1;
    }
    const key = isObject(index.key) ? index.key : {};
    const kinds = Object.values(key).map((v) => (typeof v === "string" ? v : null));
    if (kinds.includes("text")) counts.text += 1;
    if (kinds.some((k) => k === "2dsphere" || k === "2d" || k === "geoHaystack")) counts.geo += 1;
    if (kinds.includes("hashed")) counts.hashed += 1;
    if (Object.keys(key).some((field) => field.includes("$**"))) counts.wildcard += 1;
  }
  return counts;
}

function describe(metadata) {
  const type = NAMESPACE_TYPES.has(metadata.type) ? metadata.type : "other";
  const options = metadata.options;
  const names = Object.keys(options);
  const values = {};
  const size = countOf(options.size);
  if (size !== null) values.capped_size_bytes = size;
  const max = countOf(options.max);
  if (max !== null) values.capped_max_documents = max;
  const expire = countOf(options.expireAfterSeconds);
  if (expire !== null) values.expire_after_seconds = expire;
  if (isObject(options.collation)) {
    const strength = countOf(options.collation.strength);
    if (strength !== null) values.collation_strength = strength;
  }
  const entry = {
    type,
    options: names.filter((n) => KNOWN_OPTION_SET.has(n)).sort(),
    unknown_options: names.filter((n) => !KNOWN_OPTION_SET.has(n)).length,
    option_values: values,
    pre_post_images: imageState(options),
    indexes: describeIndexes(metadata.indexes),
  };
  if (isObject(options.timeseries)) {
    const ts = options.timeseries;
    const timeseries = {};
    if (typeof ts.timeField === "string") timeseries.time_field_path = fieldPath(ts.timeField);
    if (typeof ts.metaField === "string") timeseries.meta_field_path = fieldPath(ts.metaField);
    if (GRANULARITIES.includes(ts.granularity)) timeseries.granularity = ts.granularity;
    entry.timeseries = timeseries;
  }
  return entry;
}

export const namespacesScan = Object.freeze({
  id: "namespaces",
  vocabulary: Object.freeze([
    "databases",
    "status",
    "system",
    "expected",
    "unexpected",
    "canary",
    "collections",
    "views",
    "type",
    "collection",
    "view",
    "timeseries",
    "other",
    "no_metadata",
    "options",
    "unknown_options",
    "option_values",
    "capped_size_bytes",
    "capped_max_documents",
    "expire_after_seconds",
    "collation_strength",
    "time_field_path",
    "meta_field_path",
    "granularity",
    ...GRANULARITIES,
    "pre_post_images",
    ...IMAGE_STATES,
    "indexes",
    ...INDEX_COUNTS,
    ...KNOWN_OPTIONS,
    "unexpected_nonempty_databases",
    "namespaces_without_metadata",
    "unknown_namespace_types",
  ]),

  create(ctx) {
    const described = new Map();
    return {
      namespace(ns, metadata) {
        described.set(ns, describe(metadata));
      },

      finish() {
        const expected = new Set(ctx.options.expectedDatabases ?? []);
        const system = new Set(ctx.options.skipDatabases ?? []);
        const canary = new Set(ctx.options.canaryNamespaces ?? []);
        const databases = new Map();
        // Per database, the namespaces and documents outside the canary.
        const archived = new Map();
        const namespaces = [];
        const canaryNamespaces = [];
        let withoutMetadata = 0;
        let unknownTypes = 0;
        for (const ns of ctx.namespaceNames()) {
          const totals = ctx.totals(ns);
          const { db } = splitNamespace(ns);
          const isCanary = canary.has(ns);
          const entry = described.get(ns) ?? {
            type: "no_metadata",
            options: [],
            unknown_options: 0,
            option_values: {},
            pre_post_images: "unknown",
            indexes: describeIndexes([]),
          };
          if (isCanary) {
            canaryNamespaces.push({ ns, documents: totals.documents });
          } else {
            if (!described.has(ns) && totals.documents > 0) withoutMetadata += 1;
            if (entry.type === "other") unknownTypes += 1;
          }
          namespaces.push({ ns, documents: totals.documents, ...entry });

          let database = databases.get(db);
          if (database === undefined) {
            database = {
              db,
              status: system.has(db) ? "system" : expected.has(db) ? "expected" : "unexpected",
              collections: 0,
              views: 0,
              documents: 0,
            };
            databases.set(db, database);
            archived.set(db, { namespaces: 0, documents: 0 });
          }
          if (entry.type === "view") database.views += 1;
          else database.collections += 1;
          database.documents += totals.documents;
          if (!isCanary) {
            archived.get(db).namespaces += 1;
            archived.get(db).documents += totals.documents;
          }
        }
        for (const database of databases.values()) {
          if (database.status === "unexpected" && archived.get(database.db).namespaces === 0) {
            database.status = "canary";
          }
        }
        const listed = [...databases.values()].sort((a, b) => (a.db < b.db ? -1 : 1));
        return {
          databases: listed,
          namespaces,
          ...(canary.size > 0 ? { canary: canaryNamespaces } : {}),
          blockers: {
            unexpected_nonempty_databases: listed.filter(
              (d) => d.status === "unexpected" && archived.get(d.db).documents > 0,
            ).length,
            namespaces_without_metadata: withoutMetadata,
            unknown_namespace_types: unknownTypes,
          },
        };
      },
    };
  },
});
