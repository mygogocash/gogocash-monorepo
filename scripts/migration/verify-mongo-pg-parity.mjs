#!/usr/bin/env node
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  JSONB_NULL,
  TABLE_SPECS,
  addExactDecimals,
  assertSchemaName,
  canonicalJson,
  canonicalizeDecimalString,
  classifyError,
  coded,
  confirmMatchesPgTarget,
  expandDecimalString,
  extractMongoDbName,
  formatScaledDecimal,
  isObjectIdLike,
  loadDrivers,
  parseCommonArgs,
  parseExactDecimal,
  readEnvUri,
  redactId,
  resolveTableList,
  toObjectIdHex,
} from "./mongo-to-pg-copy.mjs";

export const SUM_SPECS = {
  conversions: {
    groupCols: ["currency", "conversion_status"],
    sumCols: [
      "sale_amount",
      "payout",
      "base_payout",
      "bonus_payout",
      "locked_cashback",
    ],
  },
  withdraws: {
    groupCols: ["currency", "status"],
    sumCols: [
      "amount_total",
      "amount_net",
      "withdraw_fee_base",
      "withdraw_fee_discount",
      "withdraw_fee_final",
      "gogopass_fee_waiver",
    ],
  },
  wallet_adjustments: {
    groupCols: ["currency", "type"],
    sumCols: ["amount"],
  },
  points: {
    groupCols: ["type", "action"],
    sumCols: ["point"],
    isDoubleWithInf: true,
  },
  quest_conversion_score_events: {
    groupCols: ["status", "fx_currency"],
    sumCols: ["frozen_score", "delta"],
  },
  quest_conversion_score_states: {
    groupCols: ["status", "fx_currency"],
    sumCols: ["frozen_score"],
  },
  quest_user_score_projections: {
    groupCols: ["quest_id"],
    sumCols: [
      "conversion_points",
      "merchant_bonus_points",
      "threshold_bonus_points",
      "referral_points",
      "social_points",
      "score",
    ],
  },
  quest_task_contributions: {
    groupCols: ["source_type", "original_currency"],
    sumCols: ["delta_value", "original_amount_minor", "normalized_thb_minor"],
  },
  quest_task_conversion_state: {
    groupCols: ["status"],
    sumCols: ["active_value", "active_thb_minor"],
  },
  quest_task_progress: {
    groupCols: ["task_type"],
    sumCols: [
      "current_value",
      "target_value",
      "active_awarded_points",
      "active_gogopass_bonus_points",
    ],
  },
  partner_circuit_breaker_events: {
    groupCols: ["partner_key", "reason"],
    sumCols: ["attempted_points", "cap_points"],
  },
  partner_event_receipts: {
    groupCols: ["partner_key", "outcome"],
    sumCols: ["amount_minor"],
  },
  rewarded_ad_permits: {
    groupCols: ["status"],
    sumCols: ["reward_points"],
  },
  referralpayouts: {
    groupCols: ["referrer_id"],
    sumCols: ["source_amount", "source_net_cashback", "bonus_amount"],
  },
  spend_import_jobs: {
    groupCols: ["status"],
    sumCols: ["parsed_sum_minor", "file_sum_minor"],
  },
  catalog_products: {
    groupCols: ["currency", "status"],
    sumCols: ["price_amount"],
  },
  commerce_carts: {
    groupCols: ["currency", "status"],
    sumCols: ["subtotal_amount"],
  },
  commerce_payment_attempts: {
    groupCols: ["currency", "status"],
    sumCols: ["amount"],
  },
};

function resolveParityTables(tablesRaw) {
  const baseTables = resolveTableList(tablesRaw, {
    includeDerivedChildren: true,
  });
  if (tablesRaw === undefined) return baseTables;
  const expanded = [];
  const seen = new Set();
  for (const name of baseTables) {
    if (!seen.has(name)) {
      seen.add(name);
      expanded.push(name);
    }
    const child = TABLE_SPECS[name]?.childTable;
    if (child && !seen.has(child)) {
      seen.add(child);
      expanded.push(child);
    }
  }
  return expanded;
}

function canonicalColumnFragment(colSpec, val, { fromPg = false } = {}) {
  if (colSpec.kind === "jsonb" || colSpec.kind === "json") {
    if (val === JSONB_NULL) return "jsonb:null";
    if (val === undefined || val === null) return "null";
    if (fromPg) {
      if (typeof val === "string" && val.trim() === "null") return "jsonb:null";
      const parsed = typeof val === "string" ? JSON.parse(val) : val;
      if (parsed === null) return "jsonb:null";
      return colSpec.kind === "json"
        ? JSON.stringify(parsed)
        : canonicalJson(parsed);
    }
    return colSpec.kind === "json" ? JSON.stringify(val) : canonicalJson(val);
  }
  if (val === undefined || val === null) return "null";
  switch (colSpec.kind) {
    case "objectid":
    case "objectid_or_text":
    case "text":
    case "timestamptz":
    case "bigint":
      return JSON.stringify(String(val));
    case "boolean":
      return val ? "true" : "false";
    case "integer":
      return JSON.stringify(Number(val));
    case "exact_decimal":
      return JSON.stringify(expandDecimalString(String(val), colSpec.name));
    case "double": {
      if (val === Infinity || val === "Infinity")
        return JSON.stringify("Infinity");
      if (val === -Infinity || val === "-Infinity")
        return JSON.stringify("-Infinity");
      const raw =
        typeof val === "number" && Object.is(val, -0) ? "0" : String(val);
      return JSON.stringify(canonicalizeDecimalString(raw, colSpec.name));
    }
    case "text[]":
    case "objectid[]":
    case "objectid_or_text[]":
    case "bigint[]":
    case "timestamptz[]": {
      if (!Array.isArray(val))
        throw coded("ParityInvalidArray", `ParityInvalidArray:${colSpec.name}`);
      return `[${val.map((item) => JSON.stringify(String(item))).join(",")}]`;
    }
    case "bytea": {
      if (fromPg) return JSON.stringify(String(val));
      const buf = Buffer.isBuffer(val) ? val : Buffer.from(val.buffer ?? val);
      return JSON.stringify(buf.toString("hex"));
    }
    default:
      throw coded("InternalColumnKind", `InternalColumnKind:${colSpec.kind}`);
  }
}

export function buildCanonicalRow(spec, row, { fromPg = false } = {}) {
  const activeCols = spec.columns.filter((c) => !c.identity);
  const colFragments = {};
  const parts = [];
  for (const c of activeCols) {
    const frag = canonicalColumnFragment(c, row[c.name], { fromPg });
    colFragments[c.name] = frag;
    parts.push(`${JSON.stringify(c.name)}:${frag}`);
  }
  const canonical = `{${parts.join(",")}}`;
  if (spec.idKind === "keyless_identity") {
    const key = createHash("sha256").update(canonical).digest("hex");
    const primaryId = String(row.__cursor_id ?? row.id ?? key.slice(0, 12));
    return { key, primaryId, canonical, colFragments };
  }
  const keyCols = spec.orderByCols ?? ["id"];
  const key = keyCols.map((k) => String(row[k])).join(":");
  const primaryId = String(row[keyCols[0]]);
  return {
    key,
    primaryId,
    canonical,
    colFragments,
  };
}

function selectColumnExpr(c) {
  const q = `"${c.name}"`;
  switch (c.kind) {
    case "timestamptz":
      return (
        `CASE WHEN ${q} IS NULL THEN NULL ` +
        `WHEN EXTRACT(YEAR FROM ${q} AT TIME ZONE 'UTC') < 0 ` +
        `THEN to_char(${q} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') || ' BC' ` +
        `ELSE to_char(${q} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END AS ${q}`
      );
    case "timestamptz[]":
      return (
        `CASE WHEN ${q} IS NULL THEN NULL ` +
        `WHEN cardinality(${q}) = 0 THEN ARRAY[]::text[] ` +
        `ELSE (SELECT array_agg(` +
        `CASE WHEN u.v IS NULL THEN NULL ` +
        `WHEN EXTRACT(YEAR FROM u.v AT TIME ZONE 'UTC') < 0 ` +
        `THEN to_char(u.v AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') || ' BC' ` +
        `ELSE to_char(u.v AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END ` +
        `ORDER BY u.ord) ` +
        `FROM unnest(${q}) WITH ORDINALITY AS u(v, ord)) END AS ${q}`
      );
    case "jsonb":
    case "json":
    case "double":
    case "exact_decimal":
    case "bigint":
      return `${q}::text AS ${q}`;
    case "bigint[]":
      return `${q}::text[] AS ${q}`;
    case "bytea":
      return `encode(${q}, 'hex') AS ${q}`;
    default:
      return q;
  }
}

const TEXT_SORT_KINDS = new Set(["text", "objectid", "objectid_or_text"]);

export function buildPgSelectSql(schema, spec, { hasCursor = false } = {}) {
  assertSchemaName(schema);
  const activeCols = spec.columns.filter((c) => !c.identity);
  const selectParts = activeCols.map(selectColumnExpr);
  if (spec.idKind === "keyless_identity") {
    selectParts.unshift(`"id"::text AS "__cursor_id"`);
    const whereClause = hasCursor ? `WHERE "id" > $1::bigint ` : "";
    const limitParam = hasCursor ? "$2" : "$1";
    return (
      `SELECT ${selectParts.join(", ")} FROM "${schema}"."${spec.table}" ` +
      `${whereClause}ORDER BY "id" ASC LIMIT ${limitParam}`
    );
  }

  const selectList = selectParts.join(", ");
  const keyCols = spec.orderByCols ?? ["id"];

  if (keyCols.length === 1) {
    const k0 = `"${keyCols[0]}"`;
    const whereClause = hasCursor ? `WHERE ${k0} COLLATE "C" > $1 ` : "";
    const limitParam = hasCursor ? "$2" : "$1";
    return (
      `SELECT ${selectList} FROM "${schema}"."${spec.table}" ` +
      `${whereClause}ORDER BY ${k0} COLLATE "C" ASC LIMIT ${limitParam}`
    );
  }

  if (keyCols.length === 2) {
    const k0 = `"${keyCols[0]}"`;
    const k1Spec = activeCols.find((c) => c.name === keyCols[1]);
    const k1Expr =
      k1Spec && TEXT_SORT_KINDS.has(k1Spec.kind)
        ? `"${keyCols[1]}" COLLATE "C"`
        : `"${keyCols[1]}"`;
    const whereClause = hasCursor
      ? `WHERE (${k0} COLLATE "C" > $1 OR (${k0} COLLATE "C" = $1 AND ${k1Expr} > $2)) `
      : "";
    const limitParam = hasCursor ? "$3" : "$1";
    return (
      `SELECT ${selectList} FROM "${schema}"."${spec.table}" ` +
      `${whereClause}ORDER BY ${k0} COLLATE "C" ASC, ${k1Expr} ASC LIMIT ${limitParam}`
    );
  }

  throw coded("UnsupportedKeyShape", `UnsupportedKeyShape:${spec.table}`);
}

function buildMongoCursorFilter(mongoSortFields, lastCursorValues) {
  if (!lastCursorValues) return {};
  if (mongoSortFields.length === 1) {
    const k0 = mongoSortFields[0];
    return { [k0]: { $gt: lastCursorValues[0] } };
  }
  const [k0, k1] = mongoSortFields;
  return {
    $or: [
      { [k0]: { $gt: lastCursorValues[0] } },
      { [k0]: lastCursorValues[0], [k1]: { $gt: lastCursorValues[1] } },
    ],
  };
}

async function* streamMongoCanonicalRows({
  mongoDb,
  spec,
  batchSize,
  ObjectIdCtor,
}) {
  const sourceName = spec.derivedFromParent ?? spec.table;
  const sourceSpec = TABLE_SPECS[sourceName];
  const mongoIdKind = sourceSpec.mongoIdKind ?? sourceSpec.idKind ?? "objectid";
  const sortSpec = sourceSpec.mongoSort ?? { _id: 1 };
  const sortFields = Object.keys(sortSpec);
  const collection = mongoDb.collection(sourceSpec.collection);
  let lastCursorValues = null;

  for (;;) {
    const filter = buildMongoCursorFilter(sortFields, lastCursorValues);
    const docs = await collection
      .find(filter)
      .sort(sortSpec)
      .limit(batchSize)
      .toArray();
    if (docs.length === 0) break;

    for (const doc of docs) {
      const mapped = sourceSpec.mapDoc(doc);
      if (spec.derivedFromParent) {
        for (const childRow of mapped.childRows) {
          yield {
            rawRow: childRow,
            encoded: buildCanonicalRow(spec, childRow, { fromPg: false }),
          };
        }
      } else {
        const row = sourceSpec.childTable ? mapped.row : mapped;
        yield {
          rawRow: row,
          encoded: buildCanonicalRow(spec, row, { fromPg: false }),
        };
      }
    }

    const lastDoc = docs[docs.length - 1];
    if (sortFields.length === 1 && sortFields[0] === "_id") {
      if (mongoIdKind === "objectid") {
        lastCursorValues = [
          new ObjectIdCtor(toObjectIdHex(lastDoc._id, `${sourceName}._id`)),
        ];
      } else if (mongoIdKind === "mixed") {
        lastCursorValues = [
          isObjectIdLike(lastDoc._id)
            ? new ObjectIdCtor(toObjectIdHex(lastDoc._id, `${sourceName}._id`))
            : String(lastDoc._id),
        ];
      } else {
        lastCursorValues = [String(lastDoc._id)];
      }
    } else {
      lastCursorValues = sortFields.map((f) => lastDoc[f]);
    }
    if (docs.length < batchSize) break;
  }
}

async function* streamPgCanonicalRows({ pgPool, schema, spec, batchSize }) {
  const keyCols =
    spec.idKind === "keyless_identity"
      ? ["__cursor_id"]
      : (spec.orderByCols ?? ["id"]);
  let lastCursor = null;

  for (;;) {
    const sql = buildPgSelectSql(schema, spec, {
      hasCursor: lastCursor !== null,
    });
    const params = lastCursor ? [...lastCursor, batchSize] : [batchSize];
    const res = await pgPool.query(sql, params);
    if (res.rows.length === 0) break;

    for (const pgRow of res.rows) {
      yield {
        rawRow: pgRow,
        encoded: buildCanonicalRow(spec, pgRow, { fromPg: true }),
      };
    }

    const lastRow = res.rows[res.rows.length - 1];
    lastCursor = keyCols.map((k) => lastRow[k]);
    if (res.rows.length < batchSize) break;
  }
}

function makeGroupKey(row, groupCols) {
  return JSON.stringify(
    groupCols.map((c) => (row[c] === undefined ? null : row[c])),
  );
}

function initSumBucket(sumSpec, groupValues) {
  const sums = {};
  for (const col of sumSpec.sumCols) {
    sums[col] = { coeff: 0n, scale: 0 };
  }
  const bucket = { groupValues, sums };
  if (sumSpec.isDoubleWithInf) {
    bucket.posInfCount = {};
    bucket.negInfCount = {};
    for (const col of sumSpec.sumCols) {
      bucket.posInfCount[col] = 0n;
      bucket.negInfCount[col] = 0n;
    }
  }
  return bucket;
}

function accumulateRowSum(bucketMap, row, sumSpec) {
  const groupValues = sumSpec.groupCols.map((c) =>
    row[c] === undefined ? null : row[c],
  );
  const key = makeGroupKey(row, sumSpec.groupCols);
  let bucket = bucketMap.get(key);
  if (!bucket) {
    bucket = initSumBucket(sumSpec, groupValues);
    bucketMap.set(key, bucket);
  }
  for (const col of sumSpec.sumCols) {
    const raw = row[col];
    if (raw === null || raw === undefined) continue;
    if (sumSpec.isDoubleWithInf) {
      if (raw === Infinity || raw === "Infinity") {
        bucket.posInfCount[col] += 1n;
        continue;
      }
      if (raw === -Infinity || raw === "-Infinity") {
        bucket.negInfCount[col] += 1n;
        continue;
      }
      const str =
        typeof raw === "number" && Object.is(raw, -0) ? "0" : String(raw);
      const expanded = expandDecimalString(str, col);
      bucket.sums[col] = addExactDecimals(
        bucket.sums[col],
        parseExactDecimal(expanded, col),
      );
    } else {
      bucket.sums[col] = addExactDecimals(
        bucket.sums[col],
        parseExactDecimal(String(raw), col),
      );
    }
  }
}

function serializeSumBucket(bucket, sumSpec) {
  const out = {};
  for (const col of sumSpec.sumCols) {
    out[col] = formatScaledDecimal(bucket.sums[col], {
      trimTrailingZeros: true,
    });
    if (sumSpec.isDoubleWithInf) {
      out[`${col}__pos_inf`] = bucket.posInfCount[col].toString();
      out[`${col}__neg_inf`] = bucket.negInfCount[col].toString();
    }
  }
  return out;
}

async function queryPgSqlSums(pgPool, schema, tableName, sumSpec) {
  assertSchemaName(schema);
  const groupExprs = sumSpec.groupCols.map((c) => `"${c}"`).join(", ");
  const aggExprs = [];
  for (const c of sumSpec.sumCols) {
    if (sumSpec.isDoubleWithInf) {
      aggExprs.push(
        `COALESCE(SUM("${c}"::numeric) FILTER (WHERE "${c}" <> 'Infinity'::double precision AND "${c}" <> '-Infinity'::double precision AND "${c}" = "${c}"), 0)::text AS "${c}"`,
      );
      aggExprs.push(
        `COUNT(*) FILTER (WHERE "${c}" = 'Infinity'::double precision)::text AS "${c}__pos_inf"`,
      );
      aggExprs.push(
        `COUNT(*) FILTER (WHERE "${c}" = '-Infinity'::double precision)::text AS "${c}__neg_inf"`,
      );
    } else {
      aggExprs.push(`COALESCE(SUM("${c}"), 0)::text AS "${c}"`);
    }
  }
  const sql = `SELECT ${groupExprs}, ${aggExprs.join(", ")} FROM "${schema}"."${tableName}" GROUP BY ${groupExprs}`;
  const res = await pgPool.query(sql);
  const map = new Map();
  for (const row of res.rows) {
    const key = makeGroupKey(row, sumSpec.groupCols);
    const out = {};
    for (const c of sumSpec.sumCols) {
      out[c] = formatScaledDecimal(parseExactDecimal(row[c], c), {
        trimTrailingZeros: true,
      });
      if (sumSpec.isDoubleWithInf) {
        out[`${c}__pos_inf`] = String(row[`${c}__pos_inf`]);
        out[`${c}__neg_inf`] = String(row[`${c}__neg_inf`]);
      }
    }
    map.set(key, {
      groupValues: sumSpec.groupCols.map((c) =>
        row[c] === undefined ? null : row[c],
      ),
      sums: out,
    });
  }
  return map;
}

function compareSumMaps(
  tableName,
  sumSpec,
  mongoMap,
  pgStreamMap,
  pgSqlMap,
  drifts,
) {
  const allKeys = new Set([
    ...mongoMap.keys(),
    ...pgStreamMap.keys(),
    ...pgSqlMap.keys(),
  ]);
  const sortedKeys = [...allKeys].sort();

  for (const key of sortedKeys) {
    const mBucket = mongoMap.get(key);
    const pStreamBucket = pgStreamMap.get(key);
    const pSqlBucket = pgSqlMap.get(key);

    const mVals = mBucket ? serializeSumBucket(mBucket, sumSpec) : null;
    const pStreamVals = pStreamBucket
      ? serializeSumBucket(pStreamBucket, sumSpec)
      : null;
    const pSqlVals = pSqlBucket ? pSqlBucket.sums : null;
    const label = (mBucket ?? pStreamBucket ?? pSqlBucket).groupValues
      .map((v) => (v === null ? "<null>" : String(v)))
      .join("/");

    for (const col of sumSpec.sumCols) {
      const mStr = mVals ? mVals[col] : "0";
      const pStreamStr = pStreamVals ? pStreamVals[col] : "0";
      const pSqlStr = pSqlVals ? pSqlVals[col] : "0";
      if (!mBucket || !pSqlBucket || mStr !== pStreamStr || mStr !== pSqlStr) {
        drifts.push({
          kind: "sum_drift",
          table: tableName,
          bucket: label,
          column: col,
          mongoSum: mBucket ? mStr : "<missing-group>",
          pgStreamSum: pStreamBucket ? pStreamStr : "<missing-group>",
          pgSqlSum: pSqlBucket ? pSqlStr : "<missing-group>",
        });
      }
      if (sumSpec.isDoubleWithInf) {
        for (const suffix of ["__pos_inf", "__neg_inf"]) {
          const mv = mVals ? mVals[`${col}${suffix}`] : "0";
          const pv = pStreamVals ? pStreamVals[`${col}${suffix}`] : "0";
          const sv = pSqlVals ? pSqlVals[`${col}${suffix}`] : "0";
          if (!mBucket || !pSqlBucket || mv !== pv || mv !== sv) {
            drifts.push({
              kind: "sum_inf_drift",
              table: tableName,
              bucket: label,
              column: `${col}${suffix}`,
              mongoSum: mv,
              pgStreamSum: pv,
              pgSqlSum: sv,
            });
          }
        }
      }
    }
  }
}

async function nextChunk(iter, size) {
  const items = [];
  while (items.length < size) {
    const step = await iter.next();
    if (step.done) break;
    items.push(step.value);
  }
  return items;
}

function hashChunk(items) {
  const hash = createHash("sha256");
  for (const item of items) {
    hash.update(item.encoded.canonical);
    hash.update("\n");
  }
  return hash.digest("hex");
}

function findChunkMismatchDetails(spec, mongoChunk, pgChunk) {
  const activeCols = spec.columns.filter((c) => !c.identity);
  let i = 0;
  let j = 0;
  const mismatches = [];

  while (i < mongoChunk.length && j < pgChunk.length) {
    const m = mongoChunk[i].encoded;
    const p = pgChunk[j].encoded;
    if (m.key === p.key) {
      if (m.canonical !== p.canonical) {
        const diffCols = [];
        for (const c of activeCols) {
          if (m.colFragments[c.name] !== p.colFragments[c.name]) {
            diffCols.push(c.name);
          }
        }
        mismatches.push({
          reason: "row_value_drift",
          idPrefix: redactId(m.primaryId),
          diffCols,
        });
      }
      i += 1;
      j += 1;
    } else if (m.key < p.key) {
      mismatches.push({
        reason: "row_missing_in_pg",
        idPrefix: redactId(m.primaryId),
        diffCols: [],
      });
      i += 1;
    } else {
      mismatches.push({
        reason: "row_extra_in_pg",
        idPrefix: redactId(p.primaryId),
        diffCols: [],
      });
      j += 1;
    }
    if (mismatches.length >= 10) break;
  }

  while (mismatches.length < 10 && i < mongoChunk.length) {
    mismatches.push({
      reason: "row_missing_in_pg",
      idPrefix: redactId(mongoChunk[i].encoded.primaryId),
      diffCols: [],
    });
    i += 1;
  }
  while (mismatches.length < 10 && j < pgChunk.length) {
    mismatches.push({
      reason: "row_extra_in_pg",
      idPrefix: redactId(pgChunk[j].encoded.primaryId),
      diffCols: [],
    });
    j += 1;
  }
  return mismatches;
}

export async function verifyTableParity({
  mongoDb,
  pgPool,
  schema,
  tableName,
  batchSize,
  ObjectIdCtor,
  io,
}) {
  assertSchemaName(schema);
  const spec = TABLE_SPECS[tableName];
  if (!spec) throw coded("UnknownTable", `UnknownTable:${tableName}`);

  const drifts = [];
  const pgCountRes = await pgPool.query(
    `SELECT COUNT(*)::text AS cnt FROM "${schema}"."${spec.table}"`,
  );
  const pgCount = BigInt(pgCountRes.rows[0].cnt);

  let mongoExpectedCount = null;
  if (!spec.derivedFromParent) {
    const rawCount = await mongoDb
      .collection(spec.collection)
      .countDocuments({});
    mongoExpectedCount = BigInt(rawCount);
    if (mongoExpectedCount !== pgCount) {
      drifts.push({
        kind: "count_drift",
        table: tableName,
        mongoCount: mongoExpectedCount.toString(),
        pgCount: pgCount.toString(),
      });
    }
  }

  const sumSpec = SUM_SPECS[tableName];
  const mongoSumMap = sumSpec ? new Map() : null;
  const pgStreamSumMap = sumSpec ? new Map() : null;

  const mongoIter = streamMongoCanonicalRows({
    mongoDb,
    spec,
    batchSize,
    ObjectIdCtor,
  });
  const pgIter = streamPgCanonicalRows({ pgPool, schema, spec, batchSize });

  const tableMongoHash = createHash("sha256");
  const tablePgHash = createHash("sha256");
  let mongoStreamCount = 0n;
  let pgStreamCount = 0n;
  let chunkIndex = 0;

  for (;;) {
    const [mongoChunk, pgChunk] = await Promise.all([
      nextChunk(mongoIter, batchSize),
      nextChunk(pgIter, batchSize),
    ]);
    if (mongoChunk.length === 0 && pgChunk.length === 0) break;

    chunkIndex += 1;
    mongoStreamCount += BigInt(mongoChunk.length);
    pgStreamCount += BigInt(pgChunk.length);

    if (sumSpec) {
      for (const item of mongoChunk)
        accumulateRowSum(mongoSumMap, item.rawRow, sumSpec);
      for (const item of pgChunk)
        accumulateRowSum(pgStreamSumMap, item.rawRow, sumSpec);
    }

    const mongoDigest = hashChunk(mongoChunk);
    const pgDigest = hashChunk(pgChunk);
    tableMongoHash.update(mongoDigest);
    tablePgHash.update(pgDigest);

    if (mongoDigest !== pgDigest) {
      const details = findChunkMismatchDetails(spec, mongoChunk, pgChunk);
      drifts.push({
        kind: "checksum_drift",
        table: tableName,
        chunk: chunkIndex,
        mongoSha256: mongoDigest,
        pgSha256: pgDigest,
        mismatches: details,
      });
    }
  }

  if (spec.derivedFromParent && mongoStreamCount !== pgCount) {
    drifts.push({
      kind: "count_drift",
      table: tableName,
      mongoCount: mongoStreamCount.toString(),
      pgCount: pgCount.toString(),
    });
  }
  if (mongoExpectedCount !== null && mongoExpectedCount !== mongoStreamCount) {
    drifts.push({
      kind: "mongo_stream_count_drift",
      table: tableName,
      mongoCount: mongoExpectedCount.toString(),
      mongoStreamCount: mongoStreamCount.toString(),
    });
  }
  if (pgCount !== pgStreamCount) {
    drifts.push({
      kind: "pg_stream_count_drift",
      table: tableName,
      pgCount: pgCount.toString(),
      pgStreamCount: pgStreamCount.toString(),
    });
  }

  if (sumSpec) {
    const pgSqlSumMap = await queryPgSqlSums(
      pgPool,
      schema,
      tableName,
      sumSpec,
    );
    compareSumMaps(
      tableName,
      sumSpec,
      mongoSumMap,
      pgStreamSumMap,
      pgSqlSumMap,
      drifts,
    );
  }

  const mongoTableSha = tableMongoHash.digest("hex");
  const pgTableSha = tablePgHash.digest("hex");
  const status = drifts.length === 0 ? "ok" : "drift";

  io?.stdout?.write(
    `parity: table=${tableName} status=${status} mongo_rows=${mongoStreamCount.toString()} pg_rows=${pgCount.toString()} chunks=${chunkIndex} sha256=${mongoTableSha.slice(0, 12)}\n`,
  );

  for (const d of drifts) {
    if (d.kind === "count_drift") {
      io?.stderr?.write(
        `drift: table=${d.table} kind=count mongo=${d.mongoCount} pg=${d.pgCount}\n`,
      );
    } else if (d.kind === "sum_drift" || d.kind === "sum_inf_drift") {
      io?.stderr?.write(
        `drift: table=${d.table} kind=${d.kind} bucket=${d.bucket} col=${d.column} mongo=${d.mongoSum} pg_stream=${d.pgStreamSum} pg_sql=${d.pgSqlSum}\n`,
      );
    } else if (d.kind === "checksum_drift") {
      const desc = d.mismatches
        .map((m) =>
          m.diffCols.length > 0
            ? `${m.reason}:${m.idPrefix}[${m.diffCols.join(",")}]`
            : `${m.reason}:${m.idPrefix}`,
        )
        .join(" ");
      io?.stderr?.write(
        `drift: table=${d.table} kind=checksum chunk=${d.chunk} mongo_sha=${d.mongoSha256.slice(0, 12)} pg_sha=${d.pgSha256.slice(0, 12)} ids=${desc}\n`,
      );
    } else {
      io?.stderr?.write(`drift: table=${d.table} kind=${d.kind}\n`);
    }
  }

  return {
    table: tableName,
    ok: drifts.length === 0,
    mongoRows: mongoStreamCount.toString(),
    pgRows: pgCount.toString(),
    chunks: chunkIndex,
    mongoSha256: mongoTableSha,
    pgSha256: pgTableSha,
    drifts,
  };
}

export async function verifySignatureReservations({
  mongoDb,
  pgPool,
  schema,
  batchSize = 500,
  io = { stdout: process.stdout, stderr: process.stderr },
}) {
  assertSchemaName(schema);
  const mongoRows = [];
  let lastId = null;
  for (;;) {
    const filter = lastId
      ? { method: "on_chain_signature", _id: { $gt: lastId } }
      : { method: "on_chain_signature" };
    const batch = await mongoDb
      .collection("withdraws")
      .find(filter, {
        projection: {
          _id: 1,
          status: 1,
          authorization_state: 1,
          chain: 1,
          amount_total: 1,
        },
      })
      .sort({ _id: 1 })
      .limit(batchSize)
      .toArray();
    if (batch.length === 0) break;
    mongoRows.push(...batch);
    lastId = batch[batch.length - 1]._id;
    if (batch.length < batchSize) break;
  }

  const groupKey = (status, authState, chain) =>
    canonicalJson([status ?? null, authState ?? null, chain ?? null]);

  const mongoMap = new Map();
  let mongoCount = 0;
  for (const row of mongoRows) {
    mongoCount += 1;
    const status = row.status ?? null;
    const authorizationState = row.authorization_state ?? null;
    const chain = row.chain ?? null;
    const key = groupKey(status, authorizationState, chain);
    let bucket = mongoMap.get(key);
    if (!bucket) {
      bucket = {
        status,
        authorization_state: authorizationState,
        chain,
        count: 0,
        sumScaled: { coeff: 0n, scale: 0 },
      };
      mongoMap.set(key, bucket);
    }
    bucket.count += 1;
    if (row.amount_total !== null && row.amount_total !== undefined) {
      bucket.sumScaled = addExactDecimals(
        bucket.sumScaled,
        parseExactDecimal(String(row.amount_total), "amount_total"),
      );
    }
  }

  const pgRes = await pgPool.query(
    `SELECT status, authorization_state, chain, COUNT(*)::int AS row_count, COALESCE(SUM(amount_total), 0)::text AS amount_total
       FROM "${schema}"."withdraws"
      WHERE method = 'on_chain_signature'
      GROUP BY status, authorization_state, chain`,
  );
  const pgMap = new Map();
  let pgCount = 0;
  for (const row of pgRes.rows) {
    const count = Number(row.row_count ?? 0);
    pgCount += count;
    const status = row.status ?? null;
    const authorizationState = row.authorization_state ?? null;
    const chain = row.chain ?? null;
    const key = groupKey(status, authorizationState, chain);
    pgMap.set(key, {
      status,
      authorization_state: authorizationState,
      chain,
      count,
      amount_total: formatScaledDecimal(
        parseExactDecimal(String(row.amount_total ?? "0"), "amount_total"),
        { trimTrailingZeros: true },
      ),
    });
  }

  const allKeys = new Set([...mongoMap.keys(), ...pgMap.keys()]);
  const drifts = [];
  const buckets = [];

  for (const key of [...allKeys].sort()) {
    const m = mongoMap.get(key) ?? null;
    const p = pgMap.get(key) ?? null;
    const status = (m ?? p).status;
    const authorizationState = (m ?? p).authorization_state;
    const chain = (m ?? p).chain;
    const label = [status, authorizationState, chain]
      .map((v) => (v === null ? "<null>" : String(v)))
      .join("/");
    const mCount = m ? m.count : 0;
    const pCount = p ? p.count : 0;
    const mSum = m
      ? formatScaledDecimal(m.sumScaled, { trimTrailingZeros: true })
      : "0";
    const pSum = p ? p.amount_total : "0";

    buckets.push({
      status,
      authorization_state: authorizationState,
      chain,
      mongoCount: mCount,
      pgCount: pCount,
      mongoAmountTotal: mSum,
      pgAmountTotal: pSum,
    });

    if (mCount !== pCount) {
      drifts.push({
        kind: "signature_reservation_count_drift",
        table: "withdraws",
        bucket: label,
        mongoCount: String(mCount),
        pgCount: String(pCount),
      });
    }
    if (mSum !== pSum) {
      drifts.push({
        kind: "signature_reservation_sum_drift",
        table: "withdraws",
        bucket: label,
        column: "amount_total",
        mongoSum: mSum,
        pgSum: pSum,
      });
    }
  }

  const status = drifts.length === 0 ? "ok" : "drift";
  io?.stdout?.write(
    `parity: signature_reservations status=${status} mongo_rows=${mongoCount} pg_rows=${pgCount} buckets=${buckets.length}\n`,
  );
  for (const d of drifts) {
    if (d.kind === "signature_reservation_count_drift") {
      io?.stderr?.write(
        `drift: table=withdraws kind=${d.kind} bucket=${d.bucket} mongo=${d.mongoCount} pg=${d.pgCount}\n`,
      );
    } else {
      io?.stderr?.write(
        `drift: table=withdraws kind=${d.kind} bucket=${d.bucket} col=${d.column} mongo=${d.mongoSum} pg=${d.pgSum}\n`,
      );
    }
  }

  return {
    ok: drifts.length === 0,
    table: "withdraws_signature_reservations",
    mongoCount,
    pgCount,
    buckets,
    drifts,
  };
}

export async function runParityVerification(
  { mongoClient, pgPool, mongoDbName, schema, tables, batchSize, ObjectIdCtor },
  io = { stdout: process.stdout, stderr: process.stderr },
) {
  assertSchemaName(schema);
  const mongoDb = mongoClient.db(mongoDbName);
  const results = [];
  for (const tableName of tables) {
    const res = await verifyTableParity({
      mongoDb,
      pgPool,
      schema,
      tableName,
      batchSize,
      ObjectIdCtor,
      io,
    });
    results.push(res);
  }
  let signatureReservations = null;
  if (tables.includes("withdraws")) {
    signatureReservations = await verifySignatureReservations({
      mongoDb,
      pgPool,
      schema,
      batchSize,
      io,
    });
    if (!signatureReservations.ok) {
      const withdrawsRes = results.find((r) => r.table === "withdraws");
      if (withdrawsRes) {
        withdrawsRes.drifts.push(...signatureReservations.drifts);
        withdrawsRes.ok = false;
      }
    }
  }
  const failedTables = results.filter((r) => !r.ok).map((r) => r.table);
  return {
    ok: failedTables.length === 0 && (signatureReservations?.ok ?? true),
    failedTables,
    results,
    ...(signatureReservations ? { signatureReservations } : {}),
  };
}

export async function main(
  argv,
  env = process.env,
  io = { stdout: process.stdout, stderr: process.stderr },
) {
  const args = parseCommonArgs(argv, { allowResume: false });
  const tables = resolveParityTables(args.tablesRaw);

  const mongoUri = readEnvUri(
    env,
    "COPY_MONGO_URI",
    "COPY_MONGO_URI_FILE",
    /^mongodb(?:\+srv)?:\/\//,
    {
      required: !args.dry,
    },
  );
  const pgUri = readEnvUri(
    env,
    "COPY_PG_URI",
    "COPY_PG_URI_FILE",
    /^postgres(?:ql)?:\/\//,
    {
      required: !args.dry,
    },
  );

  if (args.dry) {
    io.stdout.write(
      `dry-run: schema=${args.schema} batch_size=${args.batchSize}\n`,
    );
    io.stdout.write(`dry-run: tables=${tables.join(",")}\n`);
    io.stdout.write(
      `dry-run: sum_tables=${tables.filter((t) => Boolean(SUM_SPECS[t])).join(",")}\n`,
    );
    io.stdout.write(
      `dry-run: uris=${mongoUri && pgUri ? "validated" : "not-all-set"}\n`,
    );
    io.stdout.write("dry-run: no change\n");
    return 0;
  }

  if (!confirmMatchesPgTarget(pgUri, args.confirm)) {
    throw coded("ConfirmTarget", "ConfirmTarget");
  }

  const mongoDbName = args.mongoDb || extractMongoDbName(mongoUri);
  if (!mongoDbName) {
    throw coded("MongoDbMissing", "MongoDbMissing");
  }

  const { mongodb, pg } = loadDrivers();
  const { MongoClient, ObjectId } = mongodb;
  const mongoClient = new MongoClient(mongoUri, {
    readPreference: "secondaryPreferred",
    serverSelectionTimeoutMS: 10_000,
    socketTimeoutMS: 60_000,
  });
  const pgPool = new pg.Pool({
    connectionString: pgUri,
    max: 4,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 60_000,
  });

  try {
    await mongoClient.connect();
    await pgPool.query("SELECT 1");
    const summary = await runParityVerification(
      {
        mongoClient,
        pgPool,
        mongoDbName,
        schema: args.schema,
        tables,
        batchSize: args.batchSize,
        ObjectIdCtor: ObjectId,
      },
      io,
    );
    if (!summary.ok) {
      io.stderr.write(
        `verify-mongo-pg-parity: drift detected in tables=${summary.failedTables.join(",")}\n`,
      );
      return 1;
    }
    io.stdout.write("step: parity verified\n");
    return 0;
  } finally {
    await Promise.all([
      mongoClient.close().catch(() => undefined),
      pgPool.end().catch(() => undefined),
    ]);
  }
}

function sameInvokedFile(invoked, modulePath) {
  try {
    return realpathSync(invoked) === realpathSync(modulePath);
  } catch {
    return false;
  }
}

const here = fileURLToPath(import.meta.url);
if (process.argv[1] && sameInvokedFile(process.argv[1], here)) {
  main(process.argv.slice(2), process.env, {
    stdout: process.stdout,
    stderr: process.stderr,
  })
    .then((code) => {
      process.exit(code);
    })
    .catch((error) => {
      const codeName = classifyError(error);
      if (codeName === "ConfirmTarget") {
        process.stderr.write(
          "verify-mongo-pg-parity: --confirm-target must match the PG URI host\n",
        );
      }
      process.stderr.write(`verify-mongo-pg-parity: failed: ${codeName}\n`);
      process.exit(1);
    });
}
