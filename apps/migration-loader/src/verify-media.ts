// The non-gating media-reference report in the D3 verify suite (#3022, plan
// section 6 step 3: "a non-gating media-reference report, in which dangling
// references must not increase").
//
// Founder decision on #3022 (2026-10-04): a dangling reference is any
// stored-media value that is neither empty nor a canonical R2 ref (gcs,
// local, drive_id, other; media-targets.ts). Per (namespace, field) of the
// api's stored-media fields, every value is classified on two sides: the
// disposed archive documents the load wrote, and the documents rebuilt from
// the target (every parent row, extra rows included), the two sides the
// orphans check reads. A field fails as `dangling-increase` when the target
// holds more dangling values than the archive. With --previous-verify, it
// also fails as `dangling-increase:previous` when the target holds more than
// the previous report's target did; a field that report does not name
// counts 0 there. Fewer dangling values never fail.
//
// The report is printed but gating:false: it never fails the verify's
// result or exit code, the rehearsal record leaves it out of the clean
// decision, and it is never SKIPPED. Whether each R2 object exists is not
// checked: that needs a media-bucket list credential (a founder step).
//
// Values: every spec field is a top-level field, in the api's database
// (--expect-db) only. A missing, null or undefined field is `empty`, and a
// string is classified as the api classifies it, with a canonical R2 ref
// split out of `other` (a string that is not valid UTF-8 is `other`). Any
// other BSON type is `other`: the api classifies String(value), which this
// walk does not decode, and no such value names an R2 object. An array field
// counts each item of an array value and nothing for any other value, as the
// api's inventory does. A name stored twice is read at its last copy, the
// one the api sees (js-bson keeps the last), not the first that mongod and
// the census read.
//
// The report is value-free: namespaces, the spec's field names, kinds and
// counts; id is null.

import { BSON_TYPE, walkDocument, type BsonElement } from "../../../packages/data-model/src/bson-walk.ts";
import { DANGLING_KINDS, MEDIA_KINDS, mediaKindOf, STORED_MEDIA_TARGET_SPECS, type MediaKind } from "./media-targets.ts";

type Counts = Record<MediaKind, number>;

/** One stored-media field's counts on each side. */
export interface MediaField {
  readonly ns: string;
  readonly field: string;
  readonly archive: Counts;
  readonly target: Counts;
}

/** The report's counts, value-free. */
export interface MediaReport {
  /** Every stored-media field of every loaded namespace the spec names, sorted by namespace. */
  readonly fields: readonly MediaField[];
  /** True when a --previous-verify report was compared too. */
  readonly previous: boolean;
}

/** A previous report's target dangling count per (namespace, field). */
export type PreviousMedia = ReadonlyMap<string, number>;

interface MediaSample {
  readonly ns: string;
  readonly id: null;
  readonly path: string;
  readonly kind: string;
}

interface FieldPlan {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly array: boolean;
}

const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const ascii = (name: string) => Uint8Array.from(name, (c) => c.charCodeAt(0));
const keyOf = (ns: string, field: string) => `${ns}\u0000${field}`;
const zero = (): Counts => Object.fromEntries(MEDIA_KINDS.map((kind) => [kind, 0])) as Counts;
const dangling = (counts: Readonly<Counts>) => DANGLING_KINDS.reduce((sum, kind) => sum + counts[kind], 0);

/** The last element named `name`: js-bson, through which the api reads, keeps a duplicated name's last copy. */
function named(raw: Uint8Array, elements: readonly BsonElement[], name: Uint8Array): BsonElement | null {
  let found: BsonElement | null = null;
  outer: for (const el of elements) {
    if (el.nameEnd - el.nameStart !== name.length) continue;
    for (let i = 0; i < name.length; i += 1) {
      if (raw[el.nameStart + i] !== name[i]) continue outer;
    }
    found = el;
  }
  return found;
}

function kindOf(raw: Uint8Array, el: BsonElement | null): MediaKind {
  if (el === null || el.type === BSON_TYPE.null || el.type === BSON_TYPE.undefined) return mediaKindOf(null);
  if (el.type !== BSON_TYPE.string) return "other";
  let text: string;
  try {
    text = UTF8.decode(raw.subarray(el.valueStart + 4, el.valueEnd - 1));
  } catch {
    return "other";
  }
  return mediaKindOf(text);
}

export class MediaCheck {
  /** The spec's fields per namespace of the expected database, in spec order. */
  private readonly plans = new Map<string, FieldPlan[]>();
  private readonly fields = new Map<string, { ns: string; field: string; archive: Counts; target: Counts }>();

  constructor(expectDb: string) {
    for (const spec of STORED_MEDIA_TARGET_SPECS) {
      const ns = `${expectDb}.${spec.collection}`;
      const plan = this.plans.get(ns) ?? [];
      for (const name of spec.fields) plan.push({ name, bytes: ascii(name), array: false });
      for (const name of spec.arrayFields ?? []) plan.push({ name, bytes: ascii(name), array: true });
      this.plans.set(ns, plan);
    }
  }

  /** A disposed archive document the load wrote. */
  archive(ns: string, raw: Uint8Array): void {
    this.push("archive", ns, raw);
  }

  /** A document rebuilt from a target row. */
  target(ns: string, raw: Uint8Array): void {
    this.push("target", ns, raw);
  }

  private push(side: "archive" | "target", ns: string, raw: Uint8Array): void {
    const plan = this.plans.get(ns);
    if (plan === undefined) return;
    const elements = walkDocument(raw);
    for (const field of plan) {
      const key = keyOf(ns, field.name);
      let entry = this.fields.get(key);
      if (entry === undefined) {
        entry = { ns, field: field.name, archive: zero(), target: zero() };
        this.fields.set(key, entry);
      }
      const counts = entry[side];
      const el = named(raw, elements, field.bytes);
      if (!field.array) {
        counts[kindOf(raw, el)] += 1;
      } else if (el !== null && el.type === BSON_TYPE.array) {
        for (const item of walkDocument(raw, el.valueStart, 1)) counts[kindOf(raw, item)] += 1;
      }
    }
  }

  /** Compares each field's dangling counts; calls `fail` once per field that grew. */
  finish(previous: PreviousMedia | null, fail: (entries: readonly MediaSample[]) => void): MediaReport {
    const order = [...this.plans.keys()].sort();
    const fields: MediaField[] = [];
    for (const ns of order) {
      for (const field of this.plans.get(ns)!) {
        const entry = this.fields.get(keyOf(ns, field.name));
        if (entry === undefined) continue;
        fields.push(entry);
        const target = dangling(entry.target);
        const kinds: string[] = [];
        if (target > dangling(entry.archive)) kinds.push("dangling-increase");
        if (previous !== null && target > (previous.get(keyOf(ns, field.name)) ?? 0)) {
          kinds.push("dangling-increase:previous");
        }
        if (kinds.length > 0) fail(kinds.map((kind) => ({ ns, id: null, path: field.name, kind })));
      }
    }
    return { fields, previous: previous !== null };
  }
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/**
 * A previous verify report's media counts: each field's target dangling
 * count. Null unless it is a version 1 report whose media check carries its
 * fields.
 */
export function previousMedia(report: unknown): PreviousMedia | null {
  const parsed = report as { version?: unknown; relation?: unknown; checks?: unknown } | null;
  if (typeof parsed !== "object" || parsed === null || parsed.version !== 1 || parsed.relation !== "v1") return null;
  if (!Array.isArray(parsed.checks)) return null;
  const media = (parsed.checks as { id?: unknown; media?: { fields?: unknown } }[]).find((check) => check?.id === "media");
  const fields = media?.media?.fields;
  if (!Array.isArray(fields)) return null;
  const out = new Map<string, number>();
  for (const entry of fields as { ns?: unknown; field?: unknown; target?: Record<string, unknown> }[]) {
    if (typeof entry?.ns !== "string" || typeof entry.field !== "string") return null;
    const target = entry.target;
    if (typeof target !== "object" || target === null || !MEDIA_KINDS.every((kind) => isCount(target[kind]))) return null;
    out.set(keyOf(entry.ns, entry.field), dangling(target as Counts));
  }
  return out;
}
