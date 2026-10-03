// Scan 8, money part (#3029, plan §3): the money-audit rules over raw BSON.
//
// The field list is the committed inventory, apps/api/scripts/money-field-
// inventory.ts (the same file audit-money-precision.ts and the #3044 contract
// generator read). The rules are those of audit-money-precision.ts's
// classifyMoneyRow, ported from decoded JS values onto raw elements, with one
// deliberate change: its tolerance test (1e-7 minor units plus 16 ULPs) is
// replaced by plan I3's exactness test from @gogocash/money,
//
//   not_exact_at_scale  <=>  scale(shortest_decimal(v)) > asset scale,
//
// whose residue (the exact distance to the nearest minor unit) is bucketed
// <= 1e-7, <= 1e-6 and > 1e-6. The tolerance test calls 0.1 + 0.2 in scale at
// 2 dp; I3 registers it, so the census does too.
//
// Rows, as the audit counts them. A field without `$[]` gives one row per
// document. A `$[]` field gives one row per array element, and one row for a
// document whose array is missing, null or empty (container_empty) or holds
// something else (container_not_array). An element that is not an object, or
// a dotted step through a non-object, is a missing value; a dotted step
// through an array reads an array, as an aggregation `$a.b` does. When a name
// is duplicated in one object the first occurrence is classified; the edge
// census counts duplicate names, so such a document already carries a counter
// that needs a disposition.
//
// Counters per row:
//   - the BSON type (types), plus missing, null and other;
//   - nan, infinity and negative_zero (doubles and Decimal128);
//   - numeric_string for a plain decimal string, and
//     non_canonical_numeric_string when it is not the canonical text
//     @gogocash/money writes (no '+', no leading zeros, no trailing fraction
//     zeros, a digit before the point, never '-0');
//   - for a finite number or a numeric string: negative, zero, the value
//     scale (fraction digits of its shortest decimal), and against the asset
//     scale not_exact_at_scale, beyond_safe_integer (|v| * 10^scale above
//     2^53 - 1; numbers only, as in the audit) and exceeds_numeric_78
//     (on-chain base units only);
//   - residue buckets for doubles only: they are what I3's anomaly register
//     describes. A string with too many fraction digits is counted in
//     not_exact_at_scale alone.
// A by-field scale reads the currency from the same object, trimmed and
// case-insensitive, like the audit. A missing or unrecognised currency, and
// every finite Decimal128 (this census has no decimal text decoder), counts
// in scale_unchecked instead of being judged against a guessed scale.
//
// Values never leave the process: the section holds paths, the inventory's
// own labels (asset scale kinds, currency codes) and counts.
//
// The index half of scan 8 (archive index metadata against listIndexes) runs
// with the restored mongod in the census workflow and is not part of this
// module.

import { registerHooks } from "node:module";

import {
  BSON_TYPE,
  walkDocument,
} from "../../../packages/data-model/src/bson-walk.ts";

import { splitNamespace } from "./engine.mjs";
import {
  ARRAY_SEGMENT,
  decimal128Of,
  decodeUtf8,
  doubleBitsOf,
  int64Of,
  isReportableSegment,
  pointerOf,
  stringContentOf,
} from "./walker.mjs";

// @gogocash/money is written for bundler resolution: its files import each
// other without an extension ("./float64"), which Node's ESM resolver
// refuses, and its package.json declares no module type, so Node warns on
// every load. Until the package adopts `.ts` specifiers, these hooks add the
// extension and the module format, and only for files inside
// packages/money/src (and the type-less money inventory). Nothing else
// resolves or loads differently.
const MONEY_SOURCE = new URL("../../../packages/money/src/", import.meta.url)
  .href;
const INVENTORY_SOURCE = new URL(
  "../../../apps/api/scripts/money-field-inventory.ts",
  import.meta.url,
).href;
const EXTENSIONLESS_RELATIVE = /^\.{1,2}\/(?:[^./?#]+\/)*[^./?#]+$/;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.startsWith(MONEY_SOURCE) &&
      EXTENSIONLESS_RELATIVE.test(specifier)
    ) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (
      (url.startsWith(MONEY_SOURCE) && url.endsWith(".ts")) ||
      url === INVENTORY_SOURCE
    ) {
      return nextLoad(url, { ...context, format: "module-typescript" });
    }
    return nextLoad(url, context);
  },
});

const { classifyAtScale, toShortestDecimal } =
  await import("../../../packages/money/src/index.ts");
const { MONEY_FIELD_INVENTORY } =
  await import("../../../apps/api/scripts/money-field-inventory.ts");

const INVENTORY_ARRAY = "$[]";
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const NUMERIC_78_DIGITS = 78;
/** The audit's plain decimal: optional sign, digits, optional fraction, no exponent. */
const NUMERIC_STRING = /^[+-]?(?:[0-9]+(?:[.][0-9]*)?|[.][0-9]+)$/;
/** The canonical text of @gogocash/money's shortest decimal. */
const CANONICAL_NUMERIC = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]*[1-9])?$/;

const toSegments = (dotted) =>
  dotted
    .split(".")
    .map((segment) => (segment === INVENTORY_ARRAY ? ARRAY_SEGMENT : segment));

function fieldOf(entry) {
  const segments = toSegments(entry.field);
  const label = `${entry.collection}.${entry.field}`;
  if (
    segments[0] === ARRAY_SEGMENT ||
    segments.some(
      (s, i) => s === ARRAY_SEGMENT && segments[i + 1] === ARRAY_SEGMENT,
    )
  ) {
    throw new Error(
      `MONEY_INVENTORY_PATH_INVALID: ${label} has an array marker without a field name`,
    );
  }
  for (const segment of segments) {
    if (
      segment !== ARRAY_SEGMENT &&
      (segment.startsWith("<") || !isReportableSegment(segment))
    ) {
      throw new Error(
        `MONEY_INVENTORY_PATH_INVALID: ${label} is not a reportable path`,
      );
    }
  }
  let currencySegments = null;
  if (entry.assetScale.kind === "by-field") {
    currencySegments = toSegments(entry.assetScale.currencyField);
    const parent = pointerOf(segments.slice(0, -1));
    if (
      pointerOf(currencySegments.slice(0, -1)) !== parent ||
      currencySegments[currencySegments.length - 1] === ARRAY_SEGMENT
    ) {
      throw new Error(`MONEY_INVENTORY_CURRENCY_NOT_SIBLING: ${label}`);
    }
  }
  return Object.freeze({
    collection: entry.collection,
    segments: Object.freeze(segments),
    currencySegments:
      currencySegments === null ? null : Object.freeze(currencySegments),
    assetScale: entry.assetScale,
  });
}

/** The inventory, one entry per money field, with census path segments. */
export const MONEY_FIELDS = Object.freeze(MONEY_FIELD_INVENTORY.map(fieldOf));

const FIELDS_BY_COLLECTION = new Map();
for (const field of MONEY_FIELDS) {
  const list = FIELDS_BY_COLLECTION.get(field.collection) ?? [];
  list.push(field);
  FIELDS_BY_COLLECTION.set(field.collection, list);
}

const CURRENCY_CODES = [
  ...new Set(
    MONEY_FIELDS.flatMap((f) =>
      f.assetScale.kind === "by-field" ? Object.keys(f.assetScale.scales) : [],
    ),
  ),
];

const COUNTERS = Object.freeze([
  "rows",
  "container_empty",
  "container_not_array",
  "missing",
  "null",
  "other",
  "numeric_string",
  "non_canonical_numeric_string",
  "nan",
  "infinity",
  "negative_zero",
  "negative",
  "zero",
  "not_exact_at_scale",
  "scale_unchecked",
  "beyond_safe_integer",
  "exceeds_numeric_78",
  "currency_missing",
  "currency_unrecognized",
]);
const RESIDUE_CLASSES = Object.freeze(["le_1e_7", "le_1e_6", "gt_1e_6"]);
const VALUE_SCALES = Object.freeze([
  "scale_0",
  "scale_1",
  "scale_2",
  "scale_3_6",
  "scale_gt_6",
]);
const ASSET_SCALE_KINDS = Object.freeze([
  "fixed",
  "by-field",
  "points",
  "onchain-base-units",
]);

function valueScaleOf(fractionDigits) {
  if (fractionDigits <= 2) return VALUE_SCALES[fractionDigits];
  return fractionDigits <= 6 ? "scale_3_6" : "scale_gt_6";
}

/** The ASCII bytes of a field name, for comparing against raw names. */
function nameBytes(name) {
  return Uint8Array.from(name, (c) => c.charCodeAt(0));
}

function nameIs(bytes, el, expected) {
  if (el.nameEnd - el.nameStart !== expected.length) return false;
  for (let i = 0; i < expected.length; i += 1) {
    if (bytes[el.nameStart + i] !== expected[i]) return false;
  }
  return true;
}

function firstNamed(bytes, elements, expected) {
  for (const el of elements) if (nameIs(bytes, el, expected)) return el;
  return null;
}

const TYPE_NAMES = new Map(
  Object.entries(BSON_TYPE).map(([name, byte]) => [byte, name]),
);
const typeNameOf = (byte) => TYPE_NAMES.get(byte) ?? "unknown";

/** A dotted step through an array: the row reads an array value. */
const ARRAY_VALUE = Symbol("array value");

/** What the classifier needs from a field, computed once. */
function planOf(field) {
  const steps = [];
  for (let i = 0; i < field.segments.length; i += 1) {
    const segment = field.segments[i];
    if (segment === ARRAY_SEGMENT) continue;
    steps.push({
      name: nameBytes(segment),
      unwind: field.segments[i + 1] === ARRAY_SEGMENT,
    });
  }
  const scale = field.assetScale;
  return {
    field,
    steps,
    currency:
      field.currencySegments === null
        ? null
        : nameBytes(field.currencySegments[field.currencySegments.length - 1]),
    codes: scale.kind === "by-field" ? Object.keys(scale.scales) : [],
    maxScale:
      scale.kind === "by-field"
        ? Math.max(...Object.values(scale.scales))
        : scale.kind === "onchain-base-units"
          ? 0
          : scale.decimals,
    onchain: scale.kind === "onchain-base-units",
  };
}

const PLANS = new Map(
  [...FIELDS_BY_COLLECTION].map(([collection, fields]) => [
    collection,
    fields.map(planOf),
  ]),
);

/**
 * Every row of one field in one document, as
 * { kind: "row", value: element | null | ARRAY_VALUE, currency } or
 * { kind: "container_empty" | "container_not_array" }.
 */
function rowsOf(plan, walk) {
  const rows = [];
  const visit = (start, depth, stepIndex) => {
    const elements = walk(start, depth);
    const step = plan.steps[stepIndex];
    const el = firstNamed(walk.bytes, elements, step.name);
    const last = stepIndex === plan.steps.length - 1;
    if (step.unwind) {
      if (el === null || el.type === BSON_TYPE.null) {
        rows.push({ kind: "container_empty" });
        return;
      }
      if (el.type !== BSON_TYPE.array) {
        rows.push({ kind: "container_not_array" });
        return;
      }
      const items = walk(el.valueStart, depth + 1);
      if (items.length === 0) {
        rows.push({ kind: "container_empty" });
        return;
      }
      for (const item of items) {
        if (last) rows.push({ kind: "row", value: item, currency: null });
        else if (item.type === BSON_TYPE.object)
          visit(item.valueStart, depth + 2, stepIndex + 1);
        else
          rows.push({
            kind: "row",
            value: item.type === BSON_TYPE.array ? ARRAY_VALUE : null,
            currency: null,
          });
      }
      return;
    }
    if (last) {
      const currency =
        plan.currency === null
          ? null
          : firstNamed(walk.bytes, elements, plan.currency);
      rows.push({ kind: "row", value: el, currency });
      return;
    }
    if (el !== null && el.type === BSON_TYPE.object) {
      visit(el.valueStart, depth + 1, stepIndex + 1);
      return;
    }
    rows.push({
      kind: "row",
      value: el?.type === BSON_TYPE.array ? ARRAY_VALUE : null,
      currency: null,
    });
  };
  visit(0, 0, 0);
  return rows;
}

function blankCounts(plan) {
  const counts = Object.fromEntries(COUNTERS.map((name) => [name, 0]));
  counts.types = new Map();
  counts.residue = Object.fromEntries(RESIDUE_CLASSES.map((name) => [name, 0]));
  counts.valueScale = Object.fromEntries(VALUE_SCALES.map((name) => [name, 0]));
  counts.currencies = new Map(
    plan.codes.map((code) => [code, { rows: 0, not_exact_at_scale: 0 }]),
  );
  return counts;
}

function readInt32(el) {
  return new DataView(
    el.bytes.buffer,
    el.bytes.byteOffset + el.valueStart,
    4,
  ).getInt32(0, true);
}

/** Sign, zero and the digits either side of the point, from decimal text. */
function factsOf(text) {
  const unsigned = text.replace(/^[+-]/, "");
  const dot = unsigned.indexOf(".");
  const integer = (dot < 0 ? unsigned : unsigned.slice(0, dot)).replace(
    /^0+/,
    "",
  );
  const fraction = dot < 0 ? "" : unsigned.slice(dot + 1).replace(/0+$/, "");
  const zero = integer === "" && fraction === "";
  return { negative: text.startsWith("-") && !zero, zero, integer, fraction };
}

/**
 * The asset scale for one row: a number, or null when a by-field currency is
 * missing or unrecognised (counted on `counts`).
 */
function scaleFor(plan, row, counts) {
  const scale = plan.field.assetScale;
  if (scale.kind !== "by-field") return { scale: plan.maxScale, code: null };
  const el = row.currency;
  if (el === null || el === undefined || el.type === BSON_TYPE.null) {
    counts.currency_missing += 1;
    return null;
  }
  if (el.type !== BSON_TYPE.string) {
    counts.currency_unrecognized += 1;
    return null;
  }
  const { start, end } = stringContentOf(el);
  const text = decodeUtf8(el.bytes, start, end);
  const normalized = text === null ? null : text.trim().toUpperCase();
  if (normalized === "") {
    counts.currency_missing += 1;
    return null;
  }
  const code = plan.codes.find((c) => c.toUpperCase() === normalized);
  if (code === undefined) {
    counts.currency_unrecognized += 1;
    return null;
  }
  return { scale: scale.scales[code], code };
}

/**
 * Counts one finite number or numeric string. `bits` is the double's raw
 * pattern (exactness and residue then come from @gogocash/money); `isNumber`
 * is false for a string.
 */
function countNumeric(plan, row, counts, text, { bits = null, isNumber }) {
  const facts = factsOf(text);
  if (facts.negative) counts.negative += 1;
  if (facts.zero) counts.zero += 1;
  counts.valueScale[valueScaleOf(facts.fraction.length)] += 1;
  if (plan.onchain && facts.integer.length > NUMERIC_78_DIGITS)
    counts.exceeds_numeric_78 += 1;

  const resolved = scaleFor(plan, row, counts);
  const scale = resolved?.scale ?? plan.maxScale;
  if (isNumber) {
    const scaled = BigInt(
      `${facts.integer || "0"}${facts.fraction.slice(0, scale).padEnd(scale, "0")}`,
    );
    if (scaled > MAX_SAFE) counts.beyond_safe_integer += 1;
  }
  if (resolved === null) {
    counts.scale_unchecked += 1;
    return;
  }
  let exact = facts.fraction.length <= resolved.scale;
  if (bits !== null) {
    const check = classifyAtScale(bits, resolved.scale);
    exact = check.exact;
    if (!exact) counts.residue[check.residueClass] += 1;
  }
  if (!exact) counts.not_exact_at_scale += 1;
  if (resolved.code !== null) {
    const perCurrency = counts.currencies.get(resolved.code);
    perCurrency.rows += 1;
    if (!exact) perCurrency.not_exact_at_scale += 1;
  }
}

function countRow(plan, row, counts) {
  counts.rows += 1;
  if (row.kind === "container_empty") {
    counts.container_empty += 1;
    return;
  }
  if (row.kind === "container_not_array") {
    counts.container_not_array += 1;
    return;
  }
  const el = row.value;
  if (el === null) {
    counts.missing += 1;
    return;
  }
  const type = (name) =>
    counts.types.set(name, (counts.types.get(name) ?? 0) + 1);
  if (el === ARRAY_VALUE) {
    type("array");
    counts.other += 1;
    return;
  }
  switch (el.type) {
    case BSON_TYPE.null:
      type("null");
      counts.null += 1;
      return;
    case BSON_TYPE.double: {
      type("double");
      const bits = doubleBitsOf(el);
      const { kind, text } = toShortestDecimal(bits);
      if (kind === "nan") counts.nan += 1;
      else if (kind === "pos_inf" || kind === "neg_inf") counts.infinity += 1;
      else {
        if (kind === "neg_zero") counts.negative_zero += 1;
        countNumeric(plan, row, counts, text, { bits, isNumber: true });
      }
      return;
    }
    case BSON_TYPE.int:
      type("int");
      countNumeric(plan, row, counts, String(readInt32(el)), {
        isNumber: true,
      });
      return;
    case BSON_TYPE.long:
      type("long");
      countNumeric(plan, row, counts, int64Of(el).toString(), {
        isNumber: true,
      });
      return;
    case BSON_TYPE.decimal: {
      type("decimal");
      const decimal = decimal128Of(el);
      if (decimal.kind === "nan") counts.nan += 1;
      else if (decimal.kind === "infinity") counts.infinity += 1;
      else {
        if (decimal.zero) counts.zero += 1;
        if (decimal.zero && decimal.negative) counts.negative_zero += 1;
        if (!decimal.zero && decimal.negative) counts.negative += 1;
        counts.scale_unchecked += 1;
      }
      return;
    }
    case BSON_TYPE.string: {
      type("string");
      const { start, end } = stringContentOf(el);
      // A plain decimal is ASCII; invalid UTF-8 decodes to null and is not one.
      const text = decodeUtf8(el.bytes, start, end);
      if (text === null || !NUMERIC_STRING.test(text)) return;
      counts.numeric_string += 1;
      if (text === "-0" || !CANONICAL_NUMERIC.test(text))
        counts.non_canonical_numeric_string += 1;
      countNumeric(plan, row, counts, text, { isNumber: false });
      return;
    }
    default:
      type(el.typeName);
      counts.other += 1;
  }
}

function report(plan, counts) {
  const scale = plan.field.assetScale;
  const out = { path: [...plan.field.segments], asset_scale: scale.kind };
  if (scale.kind === "by-field") {
    out.currency_path = [...plan.field.currencySegments];
    out.scales = { ...scale.scales };
  } else {
    out.declared_scale = plan.maxScale;
  }
  for (const name of COUNTERS) out[name] = counts[name];
  out.types = Object.fromEntries([...counts.types.entries()].sort());
  out.residue = { ...counts.residue };
  out.value_scale = { ...counts.valueScale };
  if (scale.kind === "by-field")
    out.currencies = Object.fromEntries(counts.currencies);
  return out;
}

export const moneyRulesScan = Object.freeze({
  id: "money",
  vocabulary: Object.freeze([
    "inventory_fields",
    "fields",
    "asset_scale",
    "declared_scale",
    "scales",
    "currency_path",
    "residue",
    "value_scale",
    "currencies",
    ...COUNTERS,
    ...RESIDUE_CLASSES,
    ...VALUE_SCALES,
    ...ASSET_SCALE_KINDS,
    ...CURRENCY_CODES,
  ]),

  create(ctx) {
    const spaces = new Map();
    const space = (ns) => {
      let s = spaces.get(ns);
      if (s === undefined) {
        const plans = PLANS.get(splitNamespace(ns).collection) ?? null;
        s =
          plans === null
            ? null
            : plans.map((plan) => ({ plan, counts: blankCounts(plan) }));
        spaces.set(ns, s);
      }
      return s;
    };

    return {
      document(ns, raw) {
        const fields = space(ns);
        if (fields === null) return;
        // One walk per container per document, shared by every field.
        const walked = new Map();
        const walk = (start, depth) => {
          let elements = walked.get(start);
          if (elements === undefined) {
            elements = walkDocument(raw, start, depth).map((el) => ({
              ...el,
              bytes: raw,
              typeName: typeNameOf(el.type),
            }));
            walked.set(start, elements);
          }
          return elements;
        };
        walk.bytes = raw;
        for (const { plan, counts } of fields) {
          for (const row of rowsOf(plan, walk)) countRow(plan, row, counts);
        }
      },

      finish() {
        const skipped = new Set(ctx.options.skipDatabases ?? []);
        for (const ns of ctx.namespaceNames()) {
          if (!skipped.has(splitNamespace(ns).db)) space(ns);
        }
        const namespaces = [];
        for (const ns of [...spaces.keys()].sort()) {
          const fields = spaces.get(ns);
          if (fields === null) continue;
          namespaces.push({
            ns,
            fields: fields
              .map(({ plan, counts }) => report(plan, counts))
              .sort((a, b) => (pointerOf(a.path) < pointerOf(b.path) ? -1 : 1)),
          });
        }
        return { inventory_fields: MONEY_FIELDS.length, namespaces };
      },
    };
  },
});
