// I3, money exactness, in the D3 verify suite (#3022, plan section 0 I3).
//
// It reads only the archive and the loaded target, and it compares numbers
// with packages/money's exact decimals, never through a binary float, SQL
// SUM, float8 or float8::numeric: a numeric cell is read as text (scanTable)
// and parsed exactly, and an archive double is its raw bits.
//
// Per value, for each archive document matched to its parent row, every
// money value of BSON type double, int32 or int64 that the model gives a
// column (a scalar, tagged or money-text slot, in the parent or a child
// table, or a money copy: a subdocument's, or a Mixed money leaf's own value
// in a child table) is found in the disposed archive bytes by walking them
// with bson-walk, not with toPg, and checked against its cell:
//   - a finite double: the cell is its shortest round-trip decimal (the text
//     toShortestDecimal writes, compared exactly), else `value`, or
//     `not-canonical` when the value is equal but the text is not that one;
//   - -0: the cell is '0' and, beside a primary column, <col>_neg_zero is
//     true (`neg-zero`); no other value may carry the flag;
//   - NaN and the infinities: the cell is NULL (the value went to the row's
//     fidelity columns) or the matching 'NaN', 'Infinity', '-Infinity'
//     (`non-finite`);
//   - an int32 or int64: the cell is its integer text;
//   - a NULL cell, or no child row, for any of these is `not-in-numeric`:
//     the runtime reads the column, so a value only the fidelity columns hold
//     fails closed.
// Money strings and Decimal128 values are I2's (fidelity), not compared here.
//
// The register: each money double that is not exact at its asset scale
// (moneyScale of the value's currency, classifyAtScale of its bits) must have
// one sync.money_conversion_anomalies row at (collection, _id, path) with the
// same f8_bits (`anomaly-missing`, `anomaly-bits`); every row no such value
// claims is `anomaly-extra`.
//
// Per sum: the finite doubles, int32 and int64 values are summed exactly per
// (document, user, currency as the runtime reads it, field), archive minus
// target, and every group that is not 0 is `sum`. The user is the
// namespace's top-level user-key field (USER_KEY_FIELDS, the listed sources
// of scripts/migration/lib/references.mjs) or nobody; the currency is the
// stored value of the slot's currency field, with missing, null and undefined
// read as 'THB', as the runtime reads them; the field is the contract path.
// Keeping the document in the key refines the plan's (user, currency, field)
// groups: equal sums on every finer group give equal sums on every plan
// group, a value moved between two documents of one user still fails, and the
// check streams inside the merge join with constant memory. The target side
// counts every row the merge scans, matched or not, and reads its user and
// currency from the target's own cells (decodeSlot), so a changed currency
// cell, an extra row or an orphan child row moves a sum. A money copy is
// compared per value but left out of the sums: #3026 keeps the fidelity
// column (<f>_ejson) authoritative until the flip and the copy derived from
// it, so I2 already compares the authoritative value exactly, and the copy
// column carries no BSON type, so a Decimal128 there could not be told apart
// from a double. A subdocument's copy reads its currency from the root
// document, as the codec registers it; a Mixed leaf's copy reads it beside
// the value, like any child slot.
//
// The report stays value-free: kinds, value-free paths, contract field
// paths, and HMAC ids under the per-run key.

import { BSON_TYPE, walkDocument, type BsonElement } from "../../../packages/data-model/src/bson-walk.ts";
import { childCodec } from "../../../packages/data-model/src/transform/children.ts";
import { decodeSlot, type DecodeContext } from "../../../packages/data-model/src/transform/codec.ts";
import {
  negZeroCell,
  type MoneyRule,
  type SlotModel,
  type TransformModel,
} from "../../../packages/data-model/src/transform/model.ts";
import { moneyScale } from "../../../packages/data-model/src/transform/money.ts";
import type { PgCell, PgRow } from "../../../packages/data-model/src/transform/rows.ts";
import {
  addExact,
  classifyAtScale,
  EXACT_ZERO,
  exactEquals,
  exactFromDouble,
  exactFromInteger,
  isExactZero,
  parseExactDecimal,
  subtractExact,
  toShortestDecimal,
  type ExactDecimal,
} from "../../../packages/money/src/index.ts";
import { quoteTable, type LoaderPort, type QualifiedTable } from "./ports/types.ts";

/** The top-level fields that key a document to a user, in the order tried. */
const USER_KEY_FIELDS: readonly string[] = Object.freeze([
  "user_id",
  "assigned_user_id",
  "referrer_id",
  "converted_user_id",
  "referred_by",
]);
/** support_threads keys a thread to its member by this field (references.mjs). */
const SUPPORT_THREAD_USER = "gogocash_user_id";

type MoneyFailureKind =
  | "value"
  | "not-canonical"
  | "neg-zero"
  | "non-finite"
  | "not-in-numeric"
  | "anomaly-missing"
  | "anomaly-bits"
  | "anomaly-extra"
  | "sum";

/** A money layout this check cannot read without guessing. Names only. */
export class MoneyLayoutError extends Error {
  readonly code = "unsupported-layout";

  constructor(path: string) {
    super(`unsupported-layout: ${path}`);
    this.name = "MoneyLayoutError";
  }
}

// ------------------------------------------------------------------ plan

/** Where one money value sits in the target. */
interface MoneyPlace {
  /** The contract path: the sum's field, value-free. */
  readonly field: string;
  /** The stored name of the slot that holds it. */
  readonly slotName: string;
  readonly rule: MoneyRule;
  /** The numeric column. */
  readonly column: string;
  /** Its -0 flag column; null for a copy, which has none. */
  readonly negZero: string | null;
  /** The BSON type tag column beside it, if any. */
  readonly tag: string | null;
  /** A scalar column's one BSON type; null otherwise. */
  readonly declaredType: number | null;
  /** A money copy: compared per value, not summed. */
  readonly copy: boolean;
  /** For a copy, the segments below the structured field; empty for the slot's own value. */
  readonly below: readonly string[] | null;
  /** True when no column says the value is summable (an untagged money-text slot). */
  readonly stringsOnly: boolean;
}

interface TableMoney {
  /** Child table name; null for the parent. */
  readonly table: string | null;
  /** Element name (latin1 bytes) -> the money places it feeds. */
  readonly byName: ReadonlyMap<string, readonly MoneyPlace[]>;
  /** Slots by stored name, to read a currency from the target. */
  readonly slots: ReadonlyMap<string, SlotModel>;
  /** A child table of scalar elements: its one slot is the element itself. */
  readonly scalarElement: boolean;
}

interface ChildMoney extends TableMoney {
  readonly table: string;
  /** The array field's stored name. */
  readonly field: string;
}

interface MoneyPlan {
  readonly collection: string;
  readonly parent: TableMoney;
  /** Array field name (latin1 bytes) -> its child table's money. */
  readonly children: ReadonlyMap<string, ChildMoney>;
  readonly childrenByTable: ReadonlyMap<string, ChildMoney>;
  readonly userSlot: SlotModel | null;
}

const latin1 = (bytes: Uint8Array, start = 0, end = bytes.length) =>
  Buffer.from(bytes.buffer, bytes.byteOffset + start, end - start).toString("latin1");
const nameKeyOf = (slot: SlotModel) => latin1(slot.nameBytes);
const elementName = (bytes: Uint8Array, el: BsonElement) => latin1(bytes, el.nameStart, el.nameEnd);

function placeOf(slot: SlotModel, rule: MoneyRule): MoneyPlace | null {
  const shape = slot.shape;
  const base = { field: slot.mongoPath, slotName: slot.name, rule, copy: false, below: null };
  switch (shape.kind) {
    case "scalar":
      return {
        ...base,
        column: shape.column,
        negZero: shape.sql === "numeric" || shape.sql === "double" ? negZeroCell(shape.column) : null,
        tag: null,
        declaredType: shape.type,
        stringsOnly: false,
      };
    case "tagged":
      // A tagged text column holds a double as its shortest text too, and
      // the codec registers it, so a non-numeric tagged slot is read alike.
      return {
        ...base,
        column: shape.column,
        negZero: negZeroCell(shape.column),
        tag: shape.tag,
        declaredType: null,
        stringsOnly: false,
      };
    case "money-text":
      return {
        ...base,
        column: shape.numeric,
        negZero: negZeroCell(shape.text),
        tag: shape.tag,
        declaredType: null,
        stringsOnly: shape.tag === null,
      };
    default:
      // A structured field's own money lives in its ejson (I2); a children
      // slot's money is planned per child slot.
      return null;
  }
}

function tableMoney(
  slots: readonly SlotModel[],
  table: string | null,
  scalarElement: boolean,
  where: string,
): TableMoney {
  const byName = new Map<string, MoneyPlace[]>();
  const byStored = new Map(slots.map((slot) => [slot.name, slot]));
  const add = (slot: SlotModel, place: MoneyPlace) => {
    const key = nameKeyOf(slot);
    byName.set(key, [...(byName.get(key) ?? []), place]);
  };
  for (const slot of slots) {
    const shape = slot.shape;
    if (shape.kind === "structured") {
      for (const copy of shape.copies) {
        add(slot, {
          field: copy.mongoPath,
          slotName: slot.name,
          rule: copy.rule,
          column: copy.column,
          negZero: null,
          tag: null,
          declaredType: null,
          copy: true,
          below: copy.below,
          stringsOnly: false,
        });
      }
    }
    if (slot.money === null) continue;
    const place = placeOf(slot, slot.money);
    if (place === null) continue;
    const currency = slot.money.currency;
    if (currency !== null && !slot.money.currencyFromRoot && !scalarElement && !byStored.has(currency[0]!)) {
      // A currency the target keeps in no column of this table.
      throw new MoneyLayoutError(`${where}${slot.mongoPath}`);
    }
    add(slot, place);
  }
  return { table, byName, slots: byStored, scalarElement };
}

/**
 * The money layout of one model, or null when it has no numeric money cell.
 * Throws a MoneyLayoutError for a currency field the target keeps in no
 * column it can read.
 */
export function moneyPlanOf(model: TransformModel): MoneyPlan | null {
  const parent = tableMoney(model.slots, null, false, "");
  const children = new Map<string, ChildMoney>();
  const childrenByTable = new Map<string, ChildMoney>();
  for (const slot of model.slots) {
    if (slot.shape.kind !== "children") continue;
    const child = slot.shape.child;
    const money = tableMoney(child.slots, child.table, child.scalarElement, `${child.table}:`);
    if (money.byName.size === 0) continue;
    const entry: ChildMoney = { ...money, table: child.table, field: slot.name };
    children.set(nameKeyOf(slot), entry);
    childrenByTable.set(child.table, entry);
  }
  // A root currency must be a parent column too. A copy of the slot's own
  // value reads its currency beside it, and is never summed, so it needs none.
  for (const table of [parent, ...children.values()]) {
    for (const places of table.byName.values()) {
      for (const place of places) {
        const currency = place.rule.currency;
        const ownCopy = place.copy && place.below?.length === 0;
        const fromRoot = !ownCopy && (place.rule.currencyFromRoot || place.copy || table.scalarElement);
        if (currency !== null && fromRoot && !parent.slots.has(currency[0]!)) {
          throw new MoneyLayoutError(place.field);
        }
      }
    }
  }
  if (parent.byName.size === 0 && children.size === 0) return null;
  const userName =
    model.namespace.collection === "support_threads"
      ? SUPPORT_THREAD_USER
      : USER_KEY_FIELDS.find((name) => parent.slots.has(name));
  return {
    collection: model.namespace.collection,
    parent,
    children,
    childrenByTable,
    userSlot: userName === undefined ? null : (parent.slots.get(userName) ?? null),
  };
}

// --------------------------------------------------------- shared reading

const hex = (bytes: Uint8Array, start = 0, end = bytes.length) =>
  Buffer.from(bytes.buffer, bytes.byteOffset + start, end - start).toString("hex");

/** A BSON string value's bytes: int32 length, UTF-8, NUL. */
function bsonString(text: string): Uint8Array {
  const body = Buffer.from(text, "utf8");
  const out = new Uint8Array(body.length + 5);
  new DataView(out.buffer).setInt32(0, body.length + 1, true);
  out.set(body, 4);
  return out;
}

/** The runtime reads a missing currency as THB (plan I3), as moneyScale does. */
const THB_KEY = `${BSON_TYPE.string}:${hex(bsonString("THB"))}`;
/** A path with no currency field: one currency group. */
const NO_CURRENCY_KEY = "-";
const NO_USER_KEY = "-";
const UNREADABLE_KEY = "?";
const UTF8 = new TextDecoder("utf-8", { fatal: true });

interface Typed {
  readonly type: number;
  readonly value: Uint8Array;
}

const isAbsent = (value: Typed | null) =>
  value === null || value.type === BSON_TYPE.null || value.type === BSON_TYPE.undefined;

function currencyKeyOf(value: Typed | null): string {
  return isAbsent(value) ? THB_KEY : `${value!.type}:${hex(value!.value)}`;
}

/** The currency text moneyScale takes: a string's content, else null (codec currencyOf). */
function currencyTextOf(value: Typed | null): string | null {
  if (value === null || value.type !== BSON_TYPE.string) return null;
  try {
    const text = UTF8.decode(value.value.subarray(4, value.value.length - 1));
    return text.includes("\u0000") ? null : text;
  } catch {
    return null;
  }
}

const userKeyOf = (value: Typed | null) => (isAbsent(value) ? NO_USER_KEY : `${value!.type}:${hex(value!.value)}`);

/** The first element at `segments`, entering embedded documents only (codec findElement). */
function findIn(
  bytes: Uint8Array,
  start: number,
  depth: number,
  segments: readonly string[],
): BsonElement | undefined {
  const [head, ...rest] = segments;
  if (head === undefined) return undefined;
  const key = latin1(Buffer.from(head, "utf8"));
  for (const el of walkDocument(bytes, start, depth)) {
    if (elementName(bytes, el) !== key) continue;
    if (rest.length === 0) return el;
    if (el.type !== BSON_TYPE.object) return undefined;
    return findIn(bytes, el.valueStart, depth + 1, rest);
  }
  return undefined;
}

const typedAt = (bytes: Uint8Array, el: BsonElement | undefined): Typed | null =>
  el === undefined ? null : { type: el.type, value: bytes.subarray(el.valueStart, el.valueEnd) };

// ----------------------------------------------------------- archive side

interface ArchiveValue {
  readonly place: MoneyPlace;
  /** Child table, or null for the parent row. */
  readonly table: string | null;
  readonly ordinal: number | null;
  /** The register's path: dotted with positions, as the codec writes it. */
  readonly anomalyPath: string;
  /** Relation v1 form, for reportPath. */
  readonly reportPath: string;
  readonly type: number;
  /** A double's raw bits. */
  readonly bits: bigint | null;
  /** An int32 or int64. */
  readonly integer: bigint | null;
  readonly currency: Typed | null;
}

interface ArchiveDocument {
  readonly user: string;
  readonly values: readonly ArchiveValue[];
}

const MONEY_TYPES: ReadonlySet<number> = new Set([BSON_TYPE.double, BSON_TYPE.int, BSON_TYPE.long]);

/** The money values of one disposed archive document. */
function archiveDocument(plan: MoneyPlan, bytes: Uint8Array): ArchiveDocument {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const values: ArchiveValue[] = [];
  /** The value's currency element: from the root, or from the subdocument at `start`. */
  const currencyFor = (place: MoneyPlace, start = 0, depth = 0): Typed | null => {
    const segments = place.rule.currency;
    return segments === null ? null : typedAt(bytes, findIn(bytes, start, depth, segments));
  };
  const push = (
    el: BsonElement,
    place: MoneyPlace,
    where: { table: string | null; ordinal: number | null; anomalyPath: string; reportPath: string },
    currency: Typed | null,
  ) => {
    if (!MONEY_TYPES.has(el.type)) return;
    values.push({
      place,
      ...where,
      type: el.type,
      bits: el.type === BSON_TYPE.double ? view.getBigUint64(el.valueStart, true) : null,
      integer:
        el.type === BSON_TYPE.int
          ? BigInt(view.getInt32(el.valueStart, true))
          : el.type === BSON_TYPE.long
            ? view.getBigInt64(el.valueStart, true)
            : null,
      currency,
    });
  };

  let user: Typed | null = null;
  const userKey = plan.userSlot === null ? null : nameKeyOf(plan.userSlot);
  for (const el of walkDocument(bytes, 0, 0)) {
    const name = elementName(bytes, el);
    if (userKey !== null && user === null && name === userKey) user = typedAt(bytes, el);
    for (const place of plan.parent.byName.get(name) ?? []) {
      if (place.below === null) {
        // The codec's path for a top-level slot is its stored name.
        const path = place.slotName;
        const where = { table: null, ordinal: null, anomalyPath: path, reportPath: path };
        push(el, place, where, currencyFor(place));
      } else if (el.type === BSON_TYPE.object) {
        const found = findIn(bytes, el.valueStart, 1, place.below);
        if (found === undefined) continue;
        // The codec registers a copy under its contract path.
        const reportAt = [place.slotName, ...place.below].join(".");
        const where = { table: null, ordinal: null, anomalyPath: place.field, reportPath: reportAt };
        push(found, place, where, currencyFor(place));
      }
    }
    const child = plan.children.get(name);
    if (child === undefined || el.type !== BSON_TYPE.array) continue;
    walkDocument(bytes, el.valueStart, 1).forEach((item, ordinal) => {
      const anomalyAt = `${child.field}.${ordinal}`;
      const reportAt = `${child.field}[${ordinal}]`;
      if (child.scalarElement) {
        // The element is the value; a currency resolves from the root.
        const where = { table: child.table, ordinal, anomalyPath: anomalyAt, reportPath: reportAt };
        for (const places of child.byName.values()) {
          for (const place of places) push(item, place, where, currencyFor(place));
        }
        return;
      }
      if (item.type !== BSON_TYPE.object) return;
      for (const sub of walkDocument(bytes, item.valueStart, 2)) {
        for (const place of child.byName.get(elementName(bytes, sub)) ?? []) {
          const where = {
            table: child.table,
            ordinal,
            anomalyPath: `${anomalyAt}.${place.slotName}`,
            reportPath: `${reportAt}.${place.slotName}`,
          };
          const local = !place.rule.currencyFromRoot;
          push(sub, place, where, local ? currencyFor(place, item.valueStart, 2) : currencyFor(place));
        }
      }
    });
  }
  return { user: plan.userSlot === null ? NO_USER_KEY : userKeyOf(user), values };
}

/** A summable archive value as an exact decimal; null when it is not summed. */
function archiveExact(value: ArchiveValue): ExactDecimal | null {
  if (value.place.copy) return null;
  if (value.bits !== null) return exactFromDouble(value.bits);
  return value.integer === null ? null : exactFromInteger(value.integer);
}

// ------------------------------------------------------------ target side

const EMPTY: ReadonlySet<string> = new Set();
const DECODE_CONTEXT: DecodeContext = { children: new Map(), parentId: "", childCodec, id: undefined };

/** A slot's value as the target's cells hold it, or null (absent, or in the fidelity columns). */
function cellValue(slot: SlotModel, cells: Readonly<Record<string, PgCell>>): Typed | null | "unreadable" {
  try {
    return decodeSlot(slot, cells, EMPTY, DECODE_CONTEXT, "");
  } catch {
    return "unreadable";
  }
}

function targetCurrencyKey(
  place: MoneyPlace,
  table: TableMoney,
  cells: Readonly<Record<string, PgCell>>,
  parent: TableMoney,
  parentCells: Readonly<Record<string, PgCell>> | null,
): string {
  const segments = place.rule.currency;
  if (segments === null) return NO_CURRENCY_KEY;
  const root = place.rule.currencyFromRoot || place.copy || table.scalarElement || table.table === null;
  const scopeCells = root ? parentCells : cells;
  const scope = root ? parent : table;
  if (scopeCells === null) return UNREADABLE_KEY;
  const slot = scope.slots.get(segments[0]!);
  if (slot === undefined) return UNREADABLE_KEY;
  const head = cellValue(slot, scopeCells);
  if (head === "unreadable") return UNREADABLE_KEY;
  if (segments.length === 1) return currencyKeyOf(head);
  if (head === null || head.type !== BSON_TYPE.object) return THB_KEY;
  try {
    return currencyKeyOf(typedAt(head.value, findIn(head.value, 0, 0, segments.slice(1))));
  } catch {
    return UNREADABLE_KEY;
  }
}

/** A target cell's summable value; null when the cell holds nothing the sums count. */
function targetExact(place: MoneyPlace, cells: Readonly<Record<string, PgCell>>): ExactDecimal | null {
  if (place.copy || place.stringsOnly) return null;
  if (place.tag !== null) {
    const tag = cells[place.tag];
    if (typeof tag !== "number" || !MONEY_TYPES.has(tag)) return null;
  } else if (place.declaredType === null || !MONEY_TYPES.has(place.declaredType)) {
    return null;
  }
  const cell = cells[place.column] ?? null;
  if (typeof cell === "number" || typeof cell === "bigint") return exactFromInteger(cell);
  if (typeof cell !== "string") return null;
  try {
    return parseExactDecimal(cell);
  } catch {
    // 'NaN' and the infinities have no decimal and are not summed.
    return null;
  }
}

// ------------------------------------------------------------ per value

const NON_FINITE_TEXT = { nan: "NaN", pos_inf: "Infinity", neg_inf: "-Infinity" } as const;

function exactOfCell(cell: PgCell): ExactDecimal | null {
  if (typeof cell === "number" && Number.isSafeInteger(cell)) return exactFromInteger(cell);
  if (typeof cell === "bigint") return exactFromInteger(cell);
  if (typeof cell !== "string") return null;
  try {
    return parseExactDecimal(cell);
  } catch {
    return null;
  }
}

/** The failure kind of one archive value against its target cells, or null when it is exact. */
export function valueFailure(
  value: { readonly type: number; readonly bits: bigint | null; readonly integer: bigint | null },
  place: { readonly column: string; readonly negZero: string | null },
  cells: Readonly<Record<string, PgCell>> | undefined,
): MoneyFailureKind | null {
  if (cells === undefined) return "not-in-numeric";
  const cell = cells[place.column] ?? null;
  const flagged = place.negZero !== null && cells[place.negZero] === true;
  let expected: string;
  let negZero = false;
  if (value.bits !== null) {
    const shortest = toShortestDecimal(value.bits);
    if (shortest.kind === "nan" || shortest.kind === "pos_inf" || shortest.kind === "neg_inf") {
      if (flagged) return "neg-zero";
      return cell === null || cell === NON_FINITE_TEXT[shortest.kind] ? null : "non-finite";
    }
    expected = shortest.text!;
    negZero = shortest.kind === "neg_zero";
  } else if (value.integer !== null) {
    expected = value.integer.toString();
  } else {
    return null;
  }
  if (cell === null) return "not-in-numeric";
  const actual = exactOfCell(cell);
  if (actual === null || !exactEquals(actual, parseExactDecimal(expected))) return "value";
  if (typeof cell === "string" && cell !== expected) return "not-canonical";
  if (place.negZero !== null && flagged !== negZero) return "neg-zero";
  return null;
}

// ------------------------------------------------------------- the check

interface MoneySample {
  readonly ns: string;
  readonly id: string | null;
  readonly path: string;
  readonly kind: MoneyFailureKind;
}

interface MoneyCheckOptions {
  readonly port: LoaderPort;
  /** The anomaly register, or null when the target has no such table. */
  readonly anomalies: QualifiedTable | null;
  readonly keyId: (key: string) => string;
  /** Records one failure; the caller tallies and samples. */
  readonly fail: (entry: MoneySample) => void;
}

/** The pieces of one matched archive document and parent row. */
interface MoneyPair {
  readonly key: string;
  readonly payload: Uint8Array;
  /** The parent row's id cell text, which the register's _id holds. */
  readonly idText: string | null;
  /** The document's HMAC id. */
  readonly id: string | null;
  readonly parent: Readonly<Record<string, PgCell>>;
  readonly children: readonly PgRow[];
}

/** One namespace's I3 state; made per namespace, dropped after it. */
export interface NamespaceMoney {
  archiveOnly(key: string, payload: Uint8Array): void;
  pair(pair: MoneyPair): void;
  targetOnly(key: string, parent: Readonly<Record<string, PgCell>>, children: readonly PgRow[]): void;
  orphanChild(table: string, cells: Readonly<Record<string, PgCell>>): void;
  /** Reports the register rows no value claimed. */
  end(): void;
}

const ANOMALY_TABLE_NAME = (table: QualifiedTable) => `${table.schema}.${table.table}`;

export class MoneyCheck {
  /** Money values compared one by one. */
  values = 0;
  private readonly options: MoneyCheckOptions;
  private readonly collections = new Set<string>();

  constructor(options: MoneyCheckOptions) {
    this.options = options;
  }

  private async register(collection: string): Promise<Map<string, string | null>> {
    const table = this.options.anomalies;
    const rows = new Map<string, string | null>();
    if (table === null) return rows;
    const sql =
      "SELECT _id::text AS id, path::text AS path, f8_bits::text AS f8_bits " +
      `FROM ${quoteTable(table)} WHERE collection = $1`;
    for (const row of await this.options.port.query(sql, [collection])) {
      rows.set(`${row.id ?? ""}\u0000${row.path ?? ""}`, row.f8_bits ?? null);
    }
    return rows;
  }

  /** The namespace's I3 state, or null when its model has no money cell. */
  async namespace(
    ns: string,
    model: TransformModel,
    report: (path: string) => string,
  ): Promise<NamespaceMoney | null> {
    const plan = moneyPlanOf(model);
    if (plan === null) return null;
    this.collections.add(plan.collection);
    const register = await this.register(plan.collection);
    const { keyId, fail } = this.options;
    const anomalyTable = this.options.anomalies;

    const sums = (docKey: string, groups: Map<string, { field: string; total: ExactDecimal }>) => {
      for (const [group, { field, total }] of groups) {
        if (!isExactZero(total)) fail({ ns, id: keyId(`${docKey}\u0000${group}`), path: field, kind: "sum" });
      }
    };
    const addTo = (
      groups: Map<string, { field: string; total: ExactDecimal }>,
      user: string,
      currency: string,
      field: string,
      amount: ExactDecimal,
      sign: 1 | -1,
    ) => {
      const group = `${user}\u0000${currency}\u0000${field}`;
      const entry = groups.get(group) ?? { field, total: EXACT_ZERO };
      entry.total = sign === 1 ? addExact(entry.total, amount) : subtractExact(entry.total, amount);
      groups.set(group, entry);
    };
    const addArchive = (groups: Map<string, { field: string; total: ExactDecimal }>, doc: ArchiveDocument) => {
      for (const value of doc.values) {
        const amount = archiveExact(value);
        if (amount === null) continue;
        const currency = value.place.rule.currency === null ? NO_CURRENCY_KEY : currencyKeyOf(value.currency);
        addTo(groups, doc.user, currency, value.place.field, amount, 1);
      }
    };
    const addTarget = (
      groups: Map<string, { field: string; total: ExactDecimal }>,
      parent: Readonly<Record<string, PgCell>> | null,
      children: readonly PgRow[],
      user: string,
    ) => {
      const add = (table: TableMoney, cells: Readonly<Record<string, PgCell>>) => {
        for (const places of table.byName.values()) {
          for (const place of places) {
            const amount = targetExact(place, cells);
            if (amount === null) continue;
            const currency = targetCurrencyKey(place, table, cells, plan.parent, parent);
            addTo(groups, user, currency, place.field, amount, -1);
          }
        }
      };
      if (parent !== null) add(plan.parent, parent);
      for (const row of children) {
        const table = plan.childrenByTable.get(row.table);
        if (table !== undefined) add(table, row.cells);
      }
    };
    const targetUser = (parent: Readonly<Record<string, PgCell>>): string => {
      if (plan.userSlot === null) return NO_USER_KEY;
      const value = cellValue(plan.userSlot, parent);
      return value === "unreadable" ? UNREADABLE_KEY : userKeyOf(value);
    };

    return {
      archiveOnly(key, payload) {
        const groups = new Map<string, { field: string; total: ExactDecimal }>();
        addArchive(groups, archiveDocument(plan, payload));
        sums(key, groups);
      },
      pair: (pair) => {
        const doc = archiveDocument(plan, pair.payload);
        const byTable = new Map<string, Map<number, Readonly<Record<string, PgCell>>>>();
        for (const row of pair.children) {
          const ordinal = row.cells.ordinal;
          if (typeof ordinal !== "number") continue;
          let rows = byTable.get(row.table);
          if (rows === undefined) {
            rows = new Map();
            byTable.set(row.table, rows);
          }
          rows.set(ordinal, row.cells);
        }
        for (const value of doc.values) {
          this.values += 1;
          const cells = value.table === null ? pair.parent : byTable.get(value.table)?.get(value.ordinal!);
          const kind = valueFailure(value, value.place, cells);
          if (kind !== null) fail({ ns, id: pair.id, path: report(value.reportPath), kind });
          if (value.bits === null) continue;
          // The register: a double not exact at its scale has its row, with its bits.
          const scale = moneyScale(value.place.rule.money, currencyTextOf(value.currency));
          if (classifyAtScale(value.bits, scale).exact) continue;
          const at = `${pair.idText ?? ""}\u0000${value.anomalyPath}`;
          if (!register.has(at)) {
            fail({ ns, id: pair.id, path: report(value.reportPath), kind: "anomaly-missing" });
            continue;
          }
          const bits = register.get(at);
          register.delete(at);
          if (bits !== BigInt.asIntN(64, value.bits).toString()) {
            fail({ ns, id: pair.id, path: report(value.reportPath), kind: "anomaly-bits" });
          }
        }
        const groups = new Map<string, { field: string; total: ExactDecimal }>();
        addArchive(groups, doc);
        addTarget(groups, pair.parent, pair.children, targetUser(pair.parent));
        sums(pair.key, groups);
      },
      targetOnly(key, parent, children) {
        const groups = new Map<string, { field: string; total: ExactDecimal }>();
        addTarget(groups, parent, children, targetUser(parent));
        sums(key, groups);
      },
      orphanChild(table, cells) {
        const groups = new Map<string, { field: string; total: ExactDecimal }>();
        // No parent: its user and any root currency cannot be read.
        addTarget(groups, null, [{ table, cells }], UNREADABLE_KEY);
        sums(`${table}\u0000${String(cells.parent_id)}\u0000${String(cells.ordinal)}`, groups);
      },
      end() {
        for (const at of register.keys()) {
          fail({
            ns,
            id: keyId(`${plan.collection}\u0000${at}`),
            path: anomalyTable === null ? "" : ANOMALY_TABLE_NAME(anomalyTable),
            kind: "anomaly-extra",
          });
        }
        register.clear();
      },
    };
  }

  /** Register rows of collections no checked namespace claimed are `anomaly-extra`. */
  async finish(): Promise<void> {
    const table = this.options.anomalies;
    if (table === null) return;
    const rows = await this.options.port.query(
      `SELECT DISTINCT collection::text AS collection FROM ${quoteTable(table)}`,
    );
    const others = rows
      .map((row) => row.collection ?? "")
      .filter((collection) => !this.collections.has(collection))
      .sort();
    for (const collection of others) {
      for (const at of (await this.register(collection)).keys()) {
        this.options.fail({
          ns: "*",
          id: this.options.keyId(`${collection}\u0000${at}`),
          path: ANOMALY_TABLE_NAME(table),
          kind: "anomaly-extra",
        });
      }
    }
  }
}
