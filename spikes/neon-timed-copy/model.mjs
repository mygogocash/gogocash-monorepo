/**
 * The shared model of the timed copy (Neon move, Stage 0, S0.4, #6343).
 *
 * The only inputs are S0.10's table in docs/migration/stage-0-evidence.md
 * (#6348): per collection the document count, the average BSON size and the
 * index names with their flags. Shapes: `usermycashbacks`, `conversions` and
 * `withdraws` get typed columns from their Mongoose schemas (named beside
 * each); every other collection is one jsonb document holding the fields its
 * indexes name. Every value is synthetic and seeded.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { parse as parseConnection } from "pg-connection-string";

export const SCHEMA = "timed_copy";
export const BUDGET_MS = 10 * 60 * 1000;
// `gogocash-spike` (summer-wildflower-08153938) has one compute, and its id is
// the first label of the direct host (#6343, comment 6886755666). The
// `gogocash` project is refused by its id as well.
export const THROWAWAY_ENDPOINT = "ep-broad-frost-a1bjfgbw";
export const REFUSED_PROJECT = "quiet-wind-76450848";

export class Refused extends Error {
  constructor(reason) {
    super(reason);
    this.name = "Refused";
  }
}

/** Where a URL points, or a Refused that never quotes the URL. */
export function assertTarget(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Refused("not a connection URL");
  }
  if (!["postgres:", "postgresql:"].includes(url.protocol))
    throw new Refused("not a postgres URL");
  if (raw.includes(REFUSED_PROJECT)) throw new Refused("the gogocash project");
  // pg-connection-string lets a `host` parameter replace the URL's host, so
  // refuse host parameters, then check the host pg itself would connect to.
  for (const key of url.searchParams.keys())
    if (["host", "hostaddr"].includes(key.toLowerCase())) throw new Refused("a host parameter in the URL");
  let host;
  try {
    host = parseConnection(raw).host;
  } catch {
    throw new Refused("not a connection URL");
  }
  if (host !== url.hostname.replace(/^\[(.+)\]$/, "$1"))
    throw new Refused("the host pg would use is not the URL's host");
  if (["localhost", "127.0.0.1", "::1"].includes(host)) return "local";
  const endpoint = host.endsWith(".neon.tech") ? host.split(".")[0] : null;
  if (endpoint === null)
    throw new Refused("neither localhost nor the throwaway Neon endpoint");
  if (endpoint === `${THROWAWAY_ENDPOINT}-pooler`)
    throw new Refused("the pooled endpoint; use the direct one");
  if (endpoint !== THROWAWAY_ENDPOINT)
    throw new Refused("a Neon endpoint outside the throwaway project");
  const option = /endpoint=([\w-]+)/.exec(url.searchParams.get("options") ?? "");
  if (option && option[1] !== THROWAWAY_ENDPOINT)
    throw new Refused("an endpoint option outside the throwaway project");
  return "neon-throwaway-direct";
}

/** S0.10's "Every collection" table: name, documents, average bytes, indexes. */
export function parseCollections(markdown) {
  const lines = markdown.split("\n");
  const section = Math.max(0, lines.findIndex((l) => l.startsWith("## S0.10")));
  const start = lines.findIndex((l, i) => i >= section && l.startsWith("### Every collection"));
  if (start < 0) throw new Error("no S0.10 collection table");
  const rows = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("</details>") || line.startsWith("## ")) break;
    const cells = line.split("|").map((c) => c.trim());
    const name = /^`([^`]+)`$/.exec(cells[1] ?? "");
    if (!name || cells.length < 6) continue;
    rows.push({
      name: name[1],
      docs: Number(cells[2].replaceAll(",", "")),
      avgBytes: cells[3] === "-" ? null : Number(cells[3]),
      indexes: cells[4].split(/,\s*/).map((cell) => {
        const index = /^`([^`]+)`\s*([A-Z]*)$/.exec(cell);
        if (!index) throw new Error(`unreadable index list: ${name[1]}`);
        return { name: index[1], flags: index[2] };
      }),
    });
  }
  return rows;
}

export const readInputs = (
  file = new URL("../../docs/migration/stage-0-evidence.md", import.meta.url),
) => parseCollections(readFileSync(file, "utf8"));

/** The keys of a name MongoDB generated (`a_1_b_-1`, `f_text`); null for a custom name. */
export function indexKeys(name) {
  const text = /^([A-Za-z][\w.]*)_text$/.exec(name);
  if (text) return [{ field: text[1], text: true }];
  const keys = [];
  for (let rest = name; rest.length > 0; ) {
    const key = /^(.+?)_(-?1)(?:_|$)/.exec(rest);
    if (!key || !/^[A-Za-z][\w.]*$/.test(key[1])) return null;
    keys.push({ field: key[1], desc: key[2] === "-1" });
    rest = rest.slice(key[0].length);
  }
  return keys.length > 0 ? keys : null;
}

/** Postgres's jsonb text for strings that need no escaping, integers, booleans and null. */
export function jsonbText(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return `[${value.map(jsonbText).join(", ")}]`;
  if (typeof value === "object") {
    const keys = Object.keys(value).sort(
      (a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0),
    );
    return `{${keys.map((k) => `"${k}": ${jsonbText(value[k])}`).join(", ")}}`;
  }
  return typeof value === "string" ? `"${value}"` : String(value);
}

/** The first 8 bytes of md5(line) as a signed 64-bit integer; check.mjs sums the same in SQL. */
export const rowHash = (line) =>
  BigInt.asIntN(64, BigInt(`0x${createHash("md5").update(line).digest("hex").slice(0, 16)}`));

// Field kinds: u unique text, r<N> one of N texts, e:a|b one of the words,
// b boolean, n row number, i<N> integer below N, t timestamp, o<P> unique text
// on P% of rows (null on the rest), a two unique keys (text[]).
const TYPES = { u: "text", r: "text", e: "text", o: "text", b: "boolean", n: "bigint", i: "bigint", t: "timestamptz", a: "text[]" };
const TYPED = {
  // apps/api/src/user/schemas/user-my-cashback.schema.ts, plus userId, avatar
  // and created_at: production indexes them, today's schema no longer names them.
  usermycashbacks: {
    columns: ["buyerId:u", "buyerToken:u", "phoneNumber:u", "email:u", "publisherId:r40", "binded:b", "userId:u", "avatar:u", "created_at:t", "createdAt:t", "updatedAt:t"],
    rest: ["firstName:r900", "lastName:r900", "gender:e:M|F|O", "rating:i6", "banned:b", "creditScoreType:i4", "metadata.currentLanguage:e:th|en|vi", "metadata.gotFirstTimeBonus:b", "flags.isRedirectedFromBrowser:b"],
    custom: {},
  },
  // apps/api/src/withdraw/schemas/conversion.schema.ts
  conversions: {
    columns: ["conversion_id:n", "offer_id:i700", "merchant_id:i700", "user_id:r1046", "conversion_status:e:approved|pending|rejected|paid", "datetime_conversion:t", "market:e:TH|VN|MY|ID|PH|SG", "currency:e:THB|VND|MYR|IDR|PHP|SGD", "sale_amount:i5000000", "payout:i200000", "source:e:involve|manual", "provider_conversion_id:u", "reward_idempotency_key:o5", "referral_bonus_payout_key:o2", "order_number_keys:a", "createdAt:t", "updatedAt:t"],
    rest: ["offer_name:r700", "affiliate_remarks:r50", "flagged:b", "add_point:b", "raw.aff_sub1:r1046", "raw.adv_sub1:u"],
    custom: {
      uniq_conversion_reward_idempotency_key: `("reward_idempotency_key") WHERE "reward_idempotency_key" > ''`,
      uniq_referral_bonus_payout: `("referral_bonus_payout_key") WHERE "referral_bonus_payout_key" IS NOT NULL`,
      conversion_order_number_keys_v1: `USING gin ("order_number_keys")`,
    },
  },
  // apps/api/src/withdraw/schemas/withdraw.schema.ts
  withdraws: {
    columns: ["user_id:u", "status:e:pending|approved|paid|rejected", "method:e:bank|metamask|coinbase", "withdraw_mode:e:auto|manual", "market:e:TH|VN", "currency:e:THB|USDC", "amount_total:i500000", "tx_hash:o60", "authorization_request_hash:o40", "authorization_expires_at:t", "authorization_slot_active:b", "chain_record_chain_id:i3", "chain_record_broadcast_hash:o40", "chain_record_state:e:reserved|processing|broadcast|recorded|failed", "chain_record_lease_until:t", "idempotency_key:o50", "parent_withdraw_id:o10", "createdAt:t", "updatedAt:t"],
    rest: ["address:u", "account_name:r165", "bank_name:r20", "rate:i100", "flagged:b"],
    custom: {
      uniq_withdraw_authorization_request: `("user_id", "authorization_request_hash") WHERE "authorization_request_hash" > ''`,
      uniq_withdraw_tx_hash_ci: `(lower("tx_hash")) WHERE "tx_hash" > ''`,
      user_id_1_withdraw_mode_1_status_1: `("user_id", "withdraw_mode", "status") WHERE "withdraw_mode" = 'manual' AND "status" = 'pending'`,
      uniq_active_withdraw_authorization_per_user: `("user_id") WHERE "authorization_slot_active"`,
      uniq_withdraw_chain_broadcast_hash: `("chain_record_chain_id", "chain_record_broadcast_hash") WHERE "chain_record_chain_id" IS NOT NULL AND "chain_record_broadcast_hash" > ''`,
      uniq_withdraw_user_idempotency_key: `("user_id", "idempotency_key") WHERE "idempotency_key" > ''`,
    },
  },
};

const quote = (name) => `"${name.replaceAll('"', '""')}"`;
const jsonPath = (field) =>
  field.includes(".") ? `(doc #>> '{${field.split(".").join(",")}}')` : `(doc ->> '${field}')`;

function field(spec) {
  const at = spec.indexOf(":");
  const name = spec.slice(0, at);
  const [kind, arg] = [spec[at + 1], spec.slice(at + 2)];
  const tag = name.split(".").at(-1).replace(/[^a-z]/gi, "").slice(0, 3).toLowerCase() || "f";
  return { name, kind, tag, type: TYPES[kind], arg: kind === "e" ? arg.slice(1).split("|") : Number(arg) };
}

/** The table, its COPY columns, its indexes and its checksum query. */
export function planCollection(collection, ordinal) {
  const { name, docs, avgBytes } = collection;
  const table = `${SCHEMA}.${quote(name)}`;
  const shape = TYPED[name];
  const typedColumns = shape ? shape.columns.map(field) : [];
  const docFields = new Map();
  const expr = (key) => {
    if (!shape) return jsonPath(key);
    if (!typedColumns.some((c) => c.name === key)) throw new Error(`${name}: no column ${key}`);
    return quote(key);
  };
  const indexSql = collection.indexes.map((index, n) => {
    const head = `CREATE ${index.flags.includes("U") ? "UNIQUE " : ""}INDEX ${quote(`t${ordinal}_${n}`)} ON ${table}`;
    if (index.name === "_id_") return `CREATE UNIQUE INDEX ${quote(`t${ordinal}_${n}`)} ON ${table} (id)`;
    if (shape?.custom[index.name]) return `${head} ${shape.custom[index.name]}`;
    // A custom name on a jsonb table: S0.10 has no keys for it, so one
    // stand-in field named after the index carries it.
    const keys = indexKeys(index.name) ?? (shape ? null : [{ field: index.name, desc: false }]);
    if (!keys) throw new Error(`${name}: no keys for ${index.name}`);
    for (const key of keys) {
      const kind = index.flags.includes("U") ? "u" : /(At|_at|_until|Date|_date|expires)$/.test(key.field) ? "t" : `r${Math.max(2, Math.ceil(docs / 8))}`;
      if (docFields.get(key.field)?.kind !== "u") docFields.set(key.field, field(`${key.field}:${kind}`));
    }
    if (keys[0].text) return `${head} USING gin (to_tsvector('simple', ${expr(keys[0].field)}))`;
    const where = /[PS]/.test(index.flags) ? ` WHERE ${keys.map((k) => `${expr(k.field)} IS NOT NULL`).join(" AND ")}` : "";
    return `${head} (${keys.map((k) => expr(k.field) + (k.desc ? " DESC" : "")).join(", ")})${where}`;
  });
  const columns = [
    { name: "id", type: "text" },
    ...typedColumns,
    shape ? { name: "rest", type: "jsonb" } : { name: "doc", type: "jsonb" },
  ];
  const render = ({ name: column, type }) => {
    const q = quote(column);
    const text = type === "timestamptz" ? `to_char(${q} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')` : type === "text" ? q : `${q}::text`;
    return `coalesce(${text}, '\\N')`;
  };
  return {
    name,
    table,
    rows: docs,
    avgBytes: avgBytes ?? 0,
    columns: columns.map(({ name: n, type }) => ({ name: n, type })),
    typedColumns,
    otherFields: shape ? shape.rest.map(field) : [...docFields.values()],
    createSql: `CREATE TABLE ${table} (${columns.map((c) => `${quote(c.name)} ${c.type}${c.name === "id" ? " NOT NULL" : ""}`).join(", ")})`,
    indexSql,
    checksumSql: `SELECT count(*) AS n, coalesce(sum(('x' || substr(md5(concat_ws(E'\\t', ${columns.map(render).join(", ")})), 1, 16))::bit(64)::bigint), 0)::text AS s FROM ${table}`,
  };
}

function mulberry32(state) {
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (let k = 0; k < text.length; k += 1) hash = Math.imul(hash ^ text.charCodeAt(k), 0x01000193);
  return hash >>> 0;
}

const T0 = Date.UTC(2023, 0, 1);
const SPAN_S = (Date.UTC(2026, 10, 14) - T0) / 1000;
const pads = new Map();
/** 1 MiB of seeded [a-z0-9]: random enough that a row barely compresses. */
function padPool(seed) {
  if (!pads.has(seed)) {
    const rand = mulberry32(fnv1a(`${seed}:pad`));
    const abc = "abcdefghijklmnopqrstuvwxyz0123456789";
    const bytes = Buffer.alloc(1 << 20);
    for (let k = 0; k < bytes.length; k += 1) bytes[k] = abc.charCodeAt(rand() % 36);
    pads.set(seed, bytes.toString("latin1"));
  }
  return pads.get(seed);
}

function value({ kind, tag, arg }, i, rand) {
  const unique = () => `${tag}-${i.toString(36)}-${rand().toString(36)}`;
  if (kind === "u") return unique();
  if (kind === "r") return `${tag}-${(rand() % arg).toString(36)}`;
  if (kind === "e") return arg[rand() % arg.length];
  if (kind === "b") return (rand() & 1) === 1;
  if (kind === "n") return i + 1;
  if (kind === "i") return rand() % arg;
  if (kind === "t") return new Date(T0 + (rand() % SPAN_S) * 1000 + (rand() % 1000)).toISOString();
  if (kind === "o") return rand() % 100 < arg ? unique() : null;
  return [`${tag}-${i.toString(36)}-0`, `${tag}-${i.toString(36)}-1`];
}

function setPath(target, path, v) {
  const parts = path.split(".");
  let node = target;
  for (const part of parts.slice(0, -1)) node = node[part] ??= {};
  node[parts.at(-1)] = v;
}

const copyCell = (type, v) =>
  v === null ? "\\N" : type === "text[]" ? `{${v.join(",")}}` : String(v);

/** The COPY text lines of one collection, each as long as its average document. */
export function* rowLines(plan, seed) {
  const rand = mulberry32(fnv1a(`${seed}:${plan.name}`));
  const pool = padPool(seed);
  const collection = fnv1a(plan.name).toString(16).padStart(8, "0");
  for (let i = 0; i < plan.rows; i += 1) {
    const seconds = Math.floor(T0 / 1000 + (i * SPAN_S) / plan.rows);
    const cells = [`${seconds.toString(16).padStart(8, "0")}${collection}${i.toString(16).padStart(8, "0")}`];
    for (const column of plan.typedColumns) cells.push(copyCell(column.type, value(column, i, rand)));
    const doc = plan.typedColumns.length > 0 ? {} : { createdAt: value({ kind: "t" }, i, rand), updatedAt: value({ kind: "t" }, i, rand) };
    for (const f of plan.otherFields) setPath(doc, f.name, value(f, i, rand));
    doc.pad = "";
    const line = `${cells.join("\t")}\t${jsonbText(doc)}`;
    const need = plan.avgBytes - line.length;
    if (need <= 0) {
      yield line;
      continue;
    }
    if (need >= pool.length) throw new Error(`${plan.name}: document larger than the pad pool`);
    const at = rand() % (pool.length - need);
    doc.pad = pool.slice(at, at + need);
    yield `${cells.join("\t")}\t${jsonbText(doc)}`;
  }
}

/** Run `worker(item, slot)` over items with `size` slots at once. */
export async function pool(items, size, worker) {
  let next = 0;
  const run = async (slot) => {
    while (next < items.length) await worker(items[next++], slot);
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, (_, slot) => run(slot)));
}

/** An error as a code only: a driver message can quote a host or a row. */
export const errorCode = (error) =>
  error instanceof Refused ? `refused: ${error.message}` : typeof error?.code === "string" ? error.code : error?.name ?? "error";

export const print = (line) => console.log(JSON.stringify(line));

/** Per table, the rows and checksum read back against the manifest: both must agree. */
export function compareTables(collections, results) {
  const want = new Map(collections.map((c) => [c.name, c]));
  const tables = results.map((r) => {
    const w = want.get(r.table);
    return { ...r, match: w !== undefined && r.rows === w.rows && r.checksum === w.checksum };
  });
  const matched = tables.filter((t) => t.match).length;
  return { tables, matched, ok: matched === collections.length && tables.length === collections.length };
}

/** What check.mjs reads back of a planned index: name, table, unique, partial, method. */
export const indexShape = (sql, table) => ({
  name: /INDEX "([^"]+)"/.exec(sql)[1],
  table,
  unique: sql.startsWith("CREATE UNIQUE"),
  partial: / WHERE /.test(sql),
  method: /USING gin /.test(sql) ? "gin" : "btree",
});

export function compareIndexes(planned, found) {
  const byName = new Map(found.map((f) => [f.name, f]));
  const wrong = planned
    .filter((p) => {
      const f = byName.get(p.name);
      return !f || f.table !== p.table || f.unique !== p.unique || f.partial !== p.partial || f.method !== p.method;
    })
    .map((p) => p.name);
  return { matched: planned.length - wrong.length, wrong, ok: wrong.length === 0 && found.length === planned.length };
}

/** Load plus index build plus check against the budget. */
export function verdict({ load_ms, index_ms }, check_ms, budget_ms = BUDGET_MS) {
  const total_ms = load_ms + index_ms + check_ms;
  return { load_ms, index_ms, check_ms, total_ms, budget_ms, result: total_ms <= budget_ms ? "inside the budget" : "over the budget" };
}
