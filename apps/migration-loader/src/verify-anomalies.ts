// The anomaly reconciliation in the D3 verify suite (#3022, plan section 6
// step 3; plan I3 as the errata read it).
//
// Two independent implementations judge the same money doubles:
//   - the census's money rules (moneyRulesScan in
//     scripts/migration/lib/money-rules.mjs, scan 8), run through the census
//     engine over the disposed archive documents the load wrote in contract
//     namespaces (the documents I6 and the orphans check read);
//   - the toPg anomaly detection behind the register the load wrote,
//     sync.money_conversion_anomalies, read back from the target.
// Per (collection, path, residue_class) the register's rows must equal the
// census's residue buckets, which count doubles only: le_1e_7, le_1e_6 and
// gt_1e_6, and the census's NaN and infinities against the rows with a NULL
// residue_class (`non-finite`). The census's not_exact_at_scale is not
// compared: it also counts numeric strings, which the register never holds
// (founder decision on #3022, 2026-10-04, item 2). A Decimal128 NaN or
// infinity is in the census's nan and infinity but is no double, so the walk
// below counts those and takes them off.
//
// Exact where the census judges every row (decision item 1). On a by-field
// path the census and toPg can read one currency at two scales. The census
// trims and upper-cases the code, and leaves a missing, null or unrecognised
// one unjudged (scale_unchecked). toPg reads a missing currency as THB, an
// exact ASSET_SCALES code at its scale and any other text at the contract's
// scale. So a case or space variant of THB, or a market currency such as VND,
// is judged at one scale by the census and at another by toPg. The walk
// counts, per path, the finite doubles with a fraction whose currency the
// two do not read at one scale: the currency-unjudged rows. On a path with
// none, each class must match exactly. On a path with U of them, each class
// and the total may differ by at most U, because each such row moves at most
// one count on each side. NaN and the infinities need no scale and stay
// exact, and a whole number is exact at every scale, so neither is a
// currency-unjudged row. I3 still checks every register row one by one under
// the missing = THB rule.
//
// A money path whose value the model gives no numeric cell (a structured
// field with no money copy, kept in its ejson) has no register row by
// design: its census counts are reported as `untyped` and not compared, and a
// register row on it fails as `register-only`. No committed contract has one
// since #3026 gave the Mixed rewardlists data.*.reward a derived numeric. A
// path whose currency toPg would read from anywhere but the census's sibling
// field fails closed as `not-evaluated`; no committed contract has one.
//
// Failures, one per (namespace, path), with an entry per difference:
// `<class>` on an exact path, `<class>:unjudged-bound` and
// `total:unjudged-bound` on a bounded one, `non-finite`, `register-only` for
// register rows no compared path claims, `unknown-class` for a residue_class
// outside the register's classes, and `not-evaluated`.
//
// The report stays value-free: namespaces, census paths (JSON pointers of the
// inventory's names, `*` for an array), class names and counts; id is null.
// A register row's path is printed only when its namespace's contract
// declares it; any other row is named by the register's table, and rows of a
// collection no loaded contract namespace claims by `*` and the table.
//
// Cost: the census and the walk each read the money fields of every document
// in a money collection once more. Memory: per path a few counters, and the
// register grouped by (collection, path, residue_class).

import type { Contract } from "../../../packages/db/src/contract.ts";
import { BSON_TYPE, walkDocument, type BsonElement } from "../../../packages/data-model/src/bson-walk.ts";
import type { MoneyRule, SlotModel, TransformModel } from "../../../packages/data-model/src/transform/model.ts";
import { moneyScale } from "../../../packages/data-model/src/transform/money.ts";
import type { ResidueClass } from "../../../packages/money/src/index.ts";
import { createCensus } from "../../../scripts/migration/lib/engine.mjs";
import { MONEY_FIELDS, moneyRulesScan } from "../../../scripts/migration/lib/money-rules.mjs";
import { isReportableNamespace } from "../../../scripts/migration/lib/reporter.mjs";
import { decimal128Of, pointerOf } from "../../../scripts/migration/lib/walker.mjs";
import { quoteTable, type LoaderPort, type QualifiedTable } from "./ports/types.ts";
import type { NamespaceTarget } from "./target.ts";

const RESIDUE_CLASSES: readonly ResidueClass[] = Object.freeze(["le_1e_7", "le_1e_6", "gt_1e_6"]);
const NON_FINITE = "non-finite";
type Bucket = ResidueClass | typeof NON_FINITE;
const BUCKETS: readonly Bucket[] = Object.freeze([...RESIDUE_CLASSES, NON_FINITE]);

interface AnomalySample {
  readonly ns: string;
  readonly id: null;
  readonly path: string;
  readonly kind: string;
}

/** The reconciliation's counts, value-free. */
export interface AnomalyTotals {
  /** Money paths whose register rows were compared with the census. */
  readonly paths: number;
  /** Rows in the register. */
  readonly register_rows: number;
  /** On the compared paths: the census's inexact doubles, NaN and infinities (no Decimal128). */
  readonly census_rows: number;
  /** Finite, non-integral doubles whose currency the census and toPg do not read at one scale. */
  readonly currency_unjudged: number;
  /** Census inexact and non-finite counts on money paths the register does not cover. */
  readonly untyped: number;
}

/** One inventory field as money-rules.mjs exports it. */
interface InventoryField {
  readonly collection: string;
  readonly segments: readonly string[];
  readonly currencySegments: readonly string[] | null;
  readonly assetScale: { readonly kind: string; readonly scales?: Readonly<Record<string, number>> };
}

/** One census money field, as much of it as the check reads. */
interface CensusField {
  readonly path: readonly string[];
  readonly nan: number;
  readonly infinity: number;
  readonly residue: Readonly<Record<ResidueClass, number>>;
}

interface MoneySection {
  readonly namespaces: readonly { readonly ns: string; readonly fields: readonly CensusField[] }[];
}

/** A money slot toPg registers: its rule, and whether it is a subdocument's copy. */
export interface RegisteredMoney {
  readonly rule: MoneyRule;
  /**
   * A subdocument's copy reads its currency from the root document (codec
   * registerMoney); a Mixed money leaf's copy of its own value reads it
   * beside the value, like a plain slot, so it is not one here.
   */
  readonly copy: boolean;
}

/**
 * The money paths (dotted, `*` for an array) whose doubles toPg can register,
 * as the codec calls registerMoney: every money slot that is neither
 * structured nor a children slot, in the parent and the child tables, and
 * every structured field's money copy.
 */
export function registeredMoney(model: TransformModel): Map<string, RegisteredMoney> {
  const out = new Map<string, RegisteredMoney>();
  const visit = (slots: readonly SlotModel[]) => {
    for (const slot of slots) {
      const shape = slot.shape;
      if (shape.kind === "structured") {
        for (const copy of shape.copies) {
          out.set(copy.mongoPath, { rule: copy.rule, copy: copy.below.length > 0 });
        }
      } else if (shape.kind === "children") {
        visit(shape.child.slots);
      } else if (slot.money !== null) {
        out.set(slot.mongoPath, { rule: slot.money, copy: false });
      }
    }
  };
  visit(model.slots);
  return out;
}

interface Step {
  readonly name: Uint8Array;
  readonly unwind: boolean;
}

interface FieldPlan {
  readonly pointer: string;
  readonly steps: readonly Step[];
  /** By-field: the currency's name beside the value, and the census's code -> scale. */
  readonly currency: Uint8Array | null;
  readonly codes: readonly (readonly [string, number])[] | null;
  /** toPg's rule here; null when the model gives the value no numeric cell. */
  readonly registered: RegisteredMoney | null;
  /** False when toPg reads the currency from somewhere other than the census's sibling. */
  readonly readable: boolean;
  unjudged: number;
  decimalNonFinite: number;
}

interface Space {
  readonly ns: string;
  readonly collection: string;
  readonly reportable: boolean;
  readonly fields: readonly FieldPlan[];
  /** Pointers of every path the namespace's contract declares, for naming register rows. */
  readonly declared: ReadonlySet<string>;
}

const ascii = (name: string) => Uint8Array.from(name, (c) => c.charCodeAt(0));
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function named(raw: Uint8Array, elements: readonly BsonElement[], name: Uint8Array): BsonElement | null {
  outer: for (const el of elements) {
    if (el.nameEnd - el.nameStart !== name.length) continue;
    for (let i = 0; i < name.length; i += 1) {
      if (raw[el.nameStart + i] !== name[i]) continue outer;
    }
    return el;
  }
  return null;
}

function planOf(field: InventoryField, registered: Map<string, RegisteredMoney>): FieldPlan {
  const steps: Step[] = [];
  field.segments.forEach((segment, i) => {
    if (segment !== "*") steps.push({ name: ascii(segment), unwind: field.segments[i + 1] === "*" });
  });
  const scale = field.assetScale;
  const byField = scale.kind === "by-field" && field.currencySegments !== null;
  const currencyName = byField ? field.currencySegments!.at(-1)! : null;
  const entry = registered.get(field.segments.join(".")) ?? null;
  const rule = entry?.rule ?? null;
  return {
    pointer: pointerOf(field.segments),
    steps,
    currency: currencyName === null ? null : ascii(currencyName),
    codes: byField ? Object.entries(scale.scales ?? {}) : null,
    registered: entry,
    readable:
      !byField ||
      (entry !== null &&
        !entry.copy &&
        rule!.currency !== null &&
        !rule!.currencyFromRoot &&
        rule!.currency.length === 1 &&
        rule!.currency[0] === currencyName),
    unjudged: 0,
    decimalNonFinite: 0,
  };
}

/** Every value of one field in one document with the element beside it, as the census reads rows. */
function eachValue(
  raw: Uint8Array,
  field: FieldPlan,
  out: (value: BsonElement, currency: BsonElement | null) => void,
): void {
  const visit = (start: number, depth: number, index: number): void => {
    const elements = walkDocument(raw, start, depth);
    const step = field.steps[index]!;
    const el = named(raw, elements, step.name);
    const last = index === field.steps.length - 1;
    if (step.unwind) {
      // A missing, null, empty or non-array container holds no value.
      if (el === null || el.type !== BSON_TYPE.array) return;
      for (const item of walkDocument(raw, el.valueStart, depth + 1)) {
        if (last) out(item, null);
        else if (item.type === BSON_TYPE.object) visit(item.valueStart, depth + 2, index + 1);
      }
      return;
    }
    if (last) {
      if (el !== null) out(el, field.currency === null ? null : named(raw, elements, field.currency));
      return;
    }
    if (el !== null && el.type === BSON_TYPE.object) visit(el.valueStart, depth + 1, index + 1);
  };
  visit(0, 0, 0);
}

/** A string element's text, or null when it is not valid UTF-8. */
function textOf(raw: Uint8Array, el: BsonElement): string | null {
  try {
    return UTF8.decode(raw.subarray(el.valueStart + 4, el.valueEnd - 1));
  } catch {
    return null;
  }
}

/**
 * True when the census and toPg read this currency at one scale. The census
 * (money-rules.mjs scaleFor) trims and upper-cases a string and judges only
 * an inventory code; toPg takes moneyScale of the stored text.
 */
function sameScale(raw: Uint8Array, field: FieldPlan, currency: BsonElement | null): boolean {
  if (currency === null || currency.type !== BSON_TYPE.string) return false;
  const text = textOf(raw, currency);
  if (text === null) return false;
  const normalized = text.trim().toUpperCase();
  const code = field.codes!.find(([name]) => name.toUpperCase() === normalized);
  return code !== undefined && code[1] === moneyScale(field.registered!.rule.money, text);
}

function countValues(raw: Uint8Array, field: FieldPlan): void {
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  eachValue(raw, field, (value, currency) => {
    if (value.type === BSON_TYPE.decimal) {
      if (decimal128Of({ bytes: raw, valueStart: value.valueStart }).kind !== "finite") field.decimalNonFinite += 1;
      return;
    }
    if (value.type !== BSON_TYPE.double || field.codes === null) return;
    // NaN and the infinities are registered at every scale, and a whole
    // number (-0 included) at none: the scale moves neither side's count.
    const number = view.getFloat64(value.valueStart, true);
    if (!Number.isFinite(number) || Number.isInteger(number)) return;
    if (!sameScale(raw, field, currency)) field.unjudged += 1;
  });
}

/** A register path such as balance.3.amount as a census pointer: each array position becomes `*`. */
const pointerOfRegisterPath = (path: string) =>
  pointerOf(path === "" ? [] : path.split(".").map((segment) => (/^(?:0|[1-9][0-9]*)$/.test(segment) ? "*" : segment)));

const blank = (): Record<Bucket, number> => ({ le_1e_7: 0, le_1e_6: 0, gt_1e_6: 0, [NON_FINITE]: 0 });
const sumOf = (counts: Readonly<Record<Bucket, number>>, buckets: readonly Bucket[]) =>
  buckets.reduce((total, bucket) => total + counts[bucket], 0);

/** The register grouped by collection and census pointer. */
interface RegisterGroup {
  readonly counts: Record<Bucket, number>;
  unknown: number;
}

type Census = ReturnType<typeof createCensus>;

/** The census money rules and the currency walk over the documents the load wrote. */
export class AnomalyCheck {
  private readonly census: Census;
  private readonly spaces = new Map<string, Space>();

  constructor(runKey: Uint8Array, codeContracts: readonly Contract[]) {
    this.census = createCensus({
      runKey,
      scans: [moneyRulesScan],
      options: { codeContracts: [...codeContracts] },
    });
  }

  /** One disposed archive document the load wrote; raw-only namespaces hold no typed money. */
  push(target: NamespaceTarget, bytes: Uint8Array): void {
    if (target.kind !== "contract" || target.contract === null) return;
    let space = this.spaces.get(target.ns);
    if (space === undefined) {
      const collection = target.contract.namespace.collection;
      const registered = registeredMoney(target.model);
      space = {
        ns: target.ns,
        collection,
        reportable: isReportableNamespace(target.ns),
        fields: (MONEY_FIELDS as readonly InventoryField[])
          .filter((field) => field.collection === collection)
          .map((field) => planOf(field, registered)),
        declared: new Set(target.contract.paths.map((path) => pointerOf(path.segments))),
      };
      this.spaces.set(target.ns, space);
    }
    if (!space.reportable || space.fields.length === 0) return;
    this.census.push(target.ns, bytes);
    for (const field of space.fields) {
      if (field.registered !== null && field.readable) countValues(bytes, field);
    }
  }

  /**
   * Compares the register on the target with the census; calls `fail` once
   * per (namespace, path) that differs. `table` is null when the target has
   * no register (I1 reports that), which reads as an empty register.
   */
  async finish(
    port: LoaderPort,
    table: QualifiedTable | null,
    fail: (entries: readonly AnomalySample[]) => void,
  ): Promise<AnomalyTotals> {
    const result = this.census.finish() as { sections: Record<string, unknown> };
    const section = result.sections.money as MoneySection;
    const censusFields = new Map(
      section.namespaces.map((entry) => [entry.ns, new Map(entry.fields.map((field) => [pointerOf(field.path), field]))]),
    );
    const tableName = table === null ? "" : `${table.schema}.${table.table}`;

    // The register, grouped by collection and census pointer.
    const register = new Map<string, Map<string, RegisterGroup>>();
    let registerRows = 0;
    if (table !== null) {
      const rows = await port.query(
        "SELECT collection::text AS collection, path::text AS path, residue_class::text AS residue_class, " +
          `count(*)::text AS n FROM ${quoteTable(table)} GROUP BY 1, 2, 3`,
      );
      for (const row of rows) {
        const n = Number(row.n ?? Number.NaN);
        registerRows += n;
        const collection = row.collection ?? "";
        let byPath = register.get(collection);
        if (byPath === undefined) {
          byPath = new Map();
          register.set(collection, byPath);
        }
        const pointer = pointerOfRegisterPath(row.path ?? "");
        let group = byPath.get(pointer);
        if (group === undefined) {
          group = { counts: blank(), unknown: 0 };
          byPath.set(pointer, group);
        }
        const bucket: Bucket | null =
          row.residue_class === null
            ? NON_FINITE
            : (RESIDUE_CLASSES as readonly string[]).includes(row.residue_class)
              ? (row.residue_class as ResidueClass)
              : null;
        if (bucket === null) group.unknown += n;
        else group.counts[bucket] += n;
      }
    }

    const failures = new Map<string, { ns: string; path: string; kinds: string[] }>();
    const record = (ns: string, path: string, kind: string) => {
      const key = `${ns}\u0000${path}`;
      const entry = failures.get(key) ?? { ns, path, kinds: [] };
      if (!entry.kinds.includes(kind)) entry.kinds.push(kind);
      failures.set(key, entry);
    };
    let paths = 0;
    let censusRows = 0;
    let unjudged = 0;
    let untyped = 0;

    const spaces = [...this.spaces.values()].sort((a, b) => (a.ns < b.ns ? -1 : a.ns > b.ns ? 1 : 0));
    for (const space of spaces) {
      const groups = register.get(space.collection) ?? new Map<string, RegisterGroup>();
      register.delete(space.collection);
      const fields = censusFields.get(space.ns);
      if (!space.reportable && space.fields.length > 0) {
        // The census cannot report this namespace, so it never saw it.
        record(space.ns, "", "not-evaluated");
        continue;
      }
      for (const field of space.fields) {
        const group = groups.get(field.pointer);
        groups.delete(field.pointer);
        const counted = fields?.get(field.pointer);
        if (counted === undefined) {
          record(space.ns, field.pointer, "not-evaluated");
          continue;
        }
        const census: Record<Bucket, number> = {
          ...counted.residue,
          [NON_FINITE]: counted.nan + counted.infinity - field.decimalNonFinite,
        };
        if (field.registered === null) {
          // No numeric cell: the register holds none of these by design.
          untyped += sumOf({ ...counted.residue, [NON_FINITE]: counted.nan + counted.infinity }, BUCKETS);
          if (group !== undefined) record(space.ns, field.pointer, "register-only");
          continue;
        }
        if (!field.readable) {
          record(space.ns, field.pointer, "not-evaluated");
          continue;
        }
        paths += 1;
        censusRows += sumOf(census, BUCKETS);
        unjudged += field.unjudged;
        const target = group?.counts ?? blank();
        if (group !== undefined && group.unknown > 0) record(space.ns, field.pointer, "unknown-class");
        if (target[NON_FINITE] !== census[NON_FINITE]) record(space.ns, field.pointer, NON_FINITE);
        if (field.unjudged === 0) {
          for (const bucket of RESIDUE_CLASSES) {
            if (target[bucket] !== census[bucket]) record(space.ns, field.pointer, bucket);
          }
          continue;
        }
        for (const bucket of RESIDUE_CLASSES) {
          if (Math.abs(target[bucket] - census[bucket]) > field.unjudged) {
            record(space.ns, field.pointer, `${bucket}:unjudged-bound`);
          }
        }
        if (Math.abs(sumOf(target, RESIDUE_CLASSES) - sumOf(census, RESIDUE_CLASSES)) > field.unjudged) {
          record(space.ns, field.pointer, "total:unjudged-bound");
        }
      }
      // Register rows on paths no field of this namespace claims.
      for (const pointer of groups.keys()) {
        record(space.ns, space.declared.has(pointer) ? pointer : tableName, "register-only");
      }
    }
    // Register rows of collections no loaded contract namespace claimed.
    if (register.size > 0) record("*", tableName, "register-only");

    for (const key of [...failures.keys()].sort()) {
      const { ns, path, kinds } = failures.get(key)!;
      fail(kinds.sort().map((kind) => ({ ns, id: null, path, kind })));
    }
    return { paths, register_rows: registerRows, census_rows: censusRows, currency_unjudged: unjudged, untyped };
  }
}
