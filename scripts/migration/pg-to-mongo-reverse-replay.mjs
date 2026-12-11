#!/usr/bin/env node
/**
 * pg-to-mongo-reverse-replay: Postgres -> MongoDB reverse replay for the 72h
 * Stage 4 rollback window (#6429).
 *
 * Captures writes in PostgreSQL via `pg_reverse_write_log` triggers and
 * idempotently replays them back to MongoDB (reconstructing ObjectId,
 * Decimal128, Date, nested fields, `user_mycashback_links`, and
 * `user_mycashback_balances`), failing closed on any unreplayable entry.
 */
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  CORE_TABLE_ORDER,
  DEFAULT_BATCH_SIZE,
  DEFAULT_SCHEMA,
  MAX_BATCH_SIZE,
  TABLE_SPECS,
  assertSchemaName,
  classifyError,
  coded,
  extractMongoDbName,
  loadDrivers,
  parseUriHosts,
  readEnvUri,
  redactId,
  resolveTableList,
  toObjectIdHex,
} from "./mongo-to-pg-copy.mjs";

const SAFE_PG_IDENT = /^[a-z][a-z0-9_]{1,40}$/;
const HEX24_RE = /^[0-9a-f]{24}$/i;
const FORBIDDEN_CLI_URI_RE =
  /(?:mongodb(?:\+srv)?:\/\/|postgres(?:ql)?:\/\/|^--?(?:replay-pg-uri|replay-mongo-uri|pg-uri|mongo-uri|uri)(?:=|$)|^(?:REPLAY_PG_URI|REPLAY_MONGO_URI)(?:_FILE)?=)/i;

const CHILD_ARRAY_TARGETS = {
  user_mycashback_links: {
    parentTable: "users",
    parentCollection: "users",
    parentKeyCol: "user_id",
    arrayField: "mycashback_linked_ids",
  },
  user_mycashback_balances: {
    parentTable: "user_mycashbacks",
    parentCollection: "usermycashbacks",
    parentKeyCol: "user_mycashback_id",
    arrayField: "balance",
  },
};

function assertSafePgIdentifier(name) {
  if (typeof name !== "string" || !SAFE_PG_IDENT.test(name)) {
    throw coded("InvalidIdentifier", `Invalid SQL identifier: ${String(name)}`);
  }
  return name;
}

function takeFlagValue(argv, index, flag, errCode) {
  const arg = String(argv[index]);
  if (arg === flag) {
    const next = argv[index + 1];
    if (next === undefined || String(next).startsWith("--")) {
      throw coded(errCode, errCode);
    }
    return { value: String(next), advance: 1 };
  }
  if (arg.startsWith(`${flag}=`)) {
    return { value: arg.slice(flag.length + 1), advance: 0 };
  }
  return null;
}

export function parseReverseReplayArgs(argv) {
  for (const raw of argv) {
    if (FORBIDDEN_CLI_URI_RE.test(String(raw))) {
      throw coded("UriArgument", "UriArgument");
    }
  }

  let dry = false;
  let installTriggers = false;
  let removeTriggers = false;
  let confirm;
  let sawConfirm = false;
  let tablesRaw;
  let batchSize = DEFAULT_BATCH_SIZE;
  let schema = DEFAULT_SCHEMA;
  let mongoDb;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i]);
    if (arg === "--dry-run") {
      dry = true;
      continue;
    }
    if (arg === "--install-triggers") {
      installTriggers = true;
      continue;
    }
    if (arg === "--remove-triggers") {
      removeTriggers = true;
      continue;
    }

    let parsed = takeFlagValue(argv, i, "--confirm-target", "ConfirmTarget");
    if (parsed) {
      confirm = parsed.value;
      sawConfirm = true;
      i += parsed.advance;
      continue;
    }

    parsed = takeFlagValue(argv, i, "--tables", "BadTables");
    if (parsed) {
      tablesRaw = parsed.value;
      i += parsed.advance;
      continue;
    }

    parsed = takeFlagValue(argv, i, "--batch-size", "BadBatchSize");
    if (parsed) {
      if (!/^[1-9][0-9]*$/.test(parsed.value)) {
        throw coded("BadBatchSize", "BadBatchSize");
      }
      const n = Number(parsed.value);
      if (!Number.isSafeInteger(n) || n < 1 || n > MAX_BATCH_SIZE) {
        throw coded("BadBatchSize", "BadBatchSize");
      }
      batchSize = n;
      i += parsed.advance;
      continue;
    }

    parsed = takeFlagValue(argv, i, "--schema", "BadSchema");
    if (parsed) {
      schema = assertSchemaName(parsed.value);
      i += parsed.advance;
      continue;
    }

    parsed = takeFlagValue(argv, i, "--mongo-db", "MongoDbMissing");
    if (parsed) {
      mongoDb = parsed.value.trim();
      if (!mongoDb) throw coded("MongoDbMissing", "MongoDbMissing");
      i += parsed.advance;
      continue;
    }

    throw coded("UnknownArgument", "UnknownArgument");
  }

  return {
    dry,
    installTriggers,
    removeTriggers,
    confirm: sawConfirm ? confirm : undefined,
    tablesRaw,
    batchSize,
    schema,
    mongoDb,
  };
}

export function confirmMatchesMongoTarget(mongoUri, confirm) {
  const value = String(confirm ?? "")
    .trim()
    .toLowerCase();
  if (!value) return false;
  if (value.includes("@") || value.includes("/") || value.includes("?")) {
    return false;
  }
  const hosts = parseUriHosts(mongoUri, /^mongodb(?:\+srv)?:\/\//);
  if (!hosts || hosts.length === 0) return false;
  const hostTarget = hosts.length === 1 ? hosts[0] : hosts.join(",");
  return hostTarget === value;
}

function readReverseReplayEnv(env = process.env, { required = true } = {}) {
  const pgUri = readEnvUri(
    env,
    "REPLAY_PG_URI",
    "REPLAY_PG_URI_FILE",
    /^postgres(?:ql)?:\/\//i,
    { required },
  );
  const mongoUri = readEnvUri(
    env,
    "REPLAY_MONGO_URI",
    "REPLAY_MONGO_URI_FILE",
    /^mongodb(?:\+srv)?:\/\//i,
    { required },
  );
  return { pgUri, mongoUri };
}

function getReverseTriggerTables(tablesRaw) {
  if (tablesRaw !== undefined) {
    return resolveTableList(tablesRaw, { includeDerivedChildren: true });
  }
  const set = new Set(CORE_TABLE_ORDER);
  for (const child of Object.keys(CHILD_ARRAY_TARGETS)) {
    if (TABLE_SPECS[child]) set.add(child);
  }
  return [...set];
}

function reverseTriggerName(table) {
  const safeTable = assertSafePgIdentifier(table);
  const direct = `trg_r_${safeTable}`;
  if (direct.length <= 41) {
    return direct;
  }
  const hash8 = createHash("sha256")
    .update(safeTable)
    .digest("hex")
    .slice(0, 8);
  return assertSafePgIdentifier(`trg_r_${safeTable.slice(0, 26)}_${hash8}`);
}

export function buildReverseLogDdl({
  schema = DEFAULT_SCHEMA,
  tables = getReverseTriggerTables(),
} = {}) {
  const safeSchema = assertSchemaName(schema);
  const safeTables = tables.map(assertSafePgIdentifier);

  const lines = [
    `CREATE TABLE IF NOT EXISTS "${safeSchema}"."pg_reverse_write_log" (`,
    `  seq BIGSERIAL PRIMARY KEY,`,
    `  table_name text NOT NULL,`,
    `  op text NOT NULL CHECK (op IN ('I', 'U', 'D')),`,
    `  row_id text NOT NULL,`,
    `  row_data jsonb,`,
    `  captured_at timestamptz NOT NULL DEFAULT now()`,
    `);`,
    `CREATE INDEX IF NOT EXISTS idx_pg_reverse_write_log_table_seq ON "${safeSchema}"."pg_reverse_write_log" (table_name, seq);`,
    `CREATE TABLE IF NOT EXISTS "${safeSchema}"."pg_reverse_replay_checkpoints" (`,
    `  id text PRIMARY KEY,`,
    `  last_seq bigint NOT NULL DEFAULT 0,`,
    `  updated_at timestamptz NOT NULL DEFAULT now()`,
    `);`,
    `CREATE OR REPLACE FUNCTION "${safeSchema}".capture_pg_reverse_write() RETURNS trigger AS $$`,
    `DECLARE`,
    `  v_op text;`,
    `  v_data jsonb;`,
    `  v_row_id text;`,
    `BEGIN`,
    `  v_op := CASE TG_OP WHEN 'INSERT' THEN 'I' WHEN 'UPDATE' THEN 'U' ELSE 'D' END;`,
    `  v_data := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;`,
    `  v_row_id := COALESCE(v_data->>'id', v_data->>'user_id', v_data->>'user_mycashback_id', '');`,
    `  INSERT INTO "${safeSchema}"."pg_reverse_write_log" (table_name, op, row_id, row_data)`,
    `  VALUES (TG_TABLE_NAME, v_op, v_row_id, v_data);`,
    `  RETURN COALESCE(NEW, OLD);`,
    `END;`,
    `$$ LANGUAGE plpgsql;`,
  ];

  for (const table of safeTables) {
    const trigName = reverseTriggerName(table);
    lines.push(
      `DROP TRIGGER IF EXISTS "${trigName}" ON "${safeSchema}"."${table}";`,
      `CREATE TRIGGER "${trigName}" AFTER INSERT OR UPDATE OR DELETE ON "${safeSchema}"."${table}" FOR EACH ROW EXECUTE FUNCTION "${safeSchema}".capture_pg_reverse_write();`,
    );
  }

  return lines.join("\n");
}

export async function installReverseTriggers({
  pgPool,
  schema = DEFAULT_SCHEMA,
  tables = getReverseTriggerTables(),
}) {
  const ddl = buildReverseLogDdl({ schema, tables });
  await pgPool.query(ddl);
  return { ok: true, schema, tablesCount: tables.length };
}

export async function removeReverseTriggers({
  pgPool,
  schema = DEFAULT_SCHEMA,
  tables = getReverseTriggerTables(),
}) {
  const safeSchema = assertSchemaName(schema);
  const safeTables = tables.map(assertSafePgIdentifier);
  const stmts = [];
  for (const table of safeTables) {
    const trigName = reverseTriggerName(table);
    stmts.push(
      `DROP TRIGGER IF EXISTS "${trigName}" ON "${safeSchema}"."${table}";`,
    );
  }
  stmts.push(
    `DROP FUNCTION IF EXISTS "${safeSchema}".capture_pg_reverse_write();`,
  );
  await pgPool.query(stmts.join("\n"));
  return { ok: true, schema, tablesCount: safeTables.length };
}

function setByDotPath(target, dotPath, value) {
  const parts = String(dotPath).split(".");
  let curr = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i];
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      throw coded("InvalidPath", "InvalidPath");
    }
    if (
      curr[key] === null ||
      curr[key] === undefined ||
      typeof curr[key] !== "object" ||
      Array.isArray(curr[key])
    ) {
      curr[key] = {};
    }
    curr = curr[key];
  }
  const leaf = parts[parts.length - 1];
  if (leaf === "__proto__" || leaf === "constructor" || leaf === "prototype") {
    throw coded("InvalidPath", "InvalidPath");
  }
  curr[leaf] = value;
}

function toDecimal128(val, Decimal128Ctor) {
  const str = String(val);
  if (!Decimal128Ctor || typeof Decimal128Ctor.fromString !== "function") {
    return str;
  }
  return Decimal128Ctor.fromString(str);
}

function toObjectIdValue(val, ObjectIdCtor) {
  const hex = toObjectIdHex(val);
  if (!hex || !HEX24_RE.test(hex)) {
    throw coded("InvalidObjectId", "InvalidObjectId");
  }
  return ObjectIdCtor ? new ObjectIdCtor(hex) : hex;
}

function convertColumnValue(rawVal, col, { ObjectIdCtor, Decimal128Ctor }) {
  if (rawVal === null || rawVal === undefined) return undefined;
  switch (col.kind) {
    case "objectid":
      return toObjectIdValue(rawVal, ObjectIdCtor);
    case "objectid_or_text": {
      const str = String(rawVal);
      if (HEX24_RE.test(str) && ObjectIdCtor) {
        return new ObjectIdCtor(str.toLowerCase());
      }
      return str;
    }
    case "objectid[]":
      return Array.isArray(rawVal)
        ? rawVal.map((item) => toObjectIdValue(item, ObjectIdCtor))
        : [];
    case "objectid_or_text[]":
      return Array.isArray(rawVal)
        ? rawVal.map((item) =>
            HEX24_RE.test(String(item)) && ObjectIdCtor
              ? new ObjectIdCtor(String(item).toLowerCase())
              : String(item),
          )
        : [];
    case "exact_decimal":
      return toDecimal128(rawVal, Decimal128Ctor);
    case "timestamptz": {
      const d = rawVal instanceof Date ? rawVal : new Date(String(rawVal));
      if (!Number.isFinite(d.getTime())) {
        throw coded("InvalidTimestamp", "InvalidTimestamp");
      }
      return d;
    }
    case "timestamptz[]":
      return Array.isArray(rawVal)
        ? rawVal.map((item) => {
            const d = item instanceof Date ? item : new Date(String(item));
            if (!Number.isFinite(d.getTime())) {
              throw coded("InvalidTimestamp", "InvalidTimestamp");
            }
            return d;
          })
        : [];
    case "integer":
    case "bigint":
    case "double": {
      if (rawVal === "Infinity") return Infinity;
      if (rawVal === "-Infinity") return -Infinity;
      if (rawVal === "NaN") return NaN;
      const n = Number(rawVal);
      if (!Number.isFinite(n) && !col.allowInfinity) {
        throw coded("InvalidNumber", "InvalidNumber");
      }
      return n;
    }
    case "bigint[]":
      return Array.isArray(rawVal) ? rawVal.map((item) => Number(item)) : [];
    case "boolean":
      return Boolean(rawVal);
    case "text[]":
      return Array.isArray(rawVal) ? rawVal.map(String) : [];
    case "jsonb":
    case "json":
      return rawVal;
    case "bytea":
      return Buffer.isBuffer(rawVal)
        ? rawVal
        : Buffer.from(String(rawVal), "base64");
    case "text":
    default:
      return String(rawVal);
  }
}

export function reconstructMongoDoc(
  tableName,
  rowData,
  { ObjectIdCtor, Decimal128Ctor } = {},
) {
  const spec = TABLE_SPECS[tableName];
  if (!spec) {
    throw coded("UnknownTable", "UnknownTable");
  }
  if (!rowData || typeof rowData !== "object" || Array.isArray(rowData)) {
    throw coded("CorruptPayload", "CorruptPayload");
  }

  const doc = {};
  const storedNullKeys = Array.isArray(rowData.stored_null_keys)
    ? new Set(rowData.stored_null_keys.map(String))
    : new Set();

  for (const col of spec.columns) {
    if (col.identity) continue;
    if (
      col.name === "extra" &&
      rowData.extra &&
      typeof rowData.extra === "object"
    ) {
      for (const [k, v] of Object.entries(rowData.extra)) {
        if (k !== "__proto__" && k !== "constructor" && k !== "prototype") {
          doc[k] = v;
        }
      }
      continue;
    }
    if (col.name === "stored_null_keys" || col.name === "stored_absent_keys") {
      continue;
    }
    const mongoPath = col.mongoField ?? col.name;
    if (
      storedNullKeys.has(mongoPath) ||
      rowData[`${col.name}_is_null`] === true
    ) {
      setByDotPath(doc, mongoPath, null);
      continue;
    }
    const rawVal = rowData[col.name];
    if (rawVal === null || rawVal === undefined) {
      if (col.notNull) {
        throw coded(
          "MissingRequiredColumn",
          `MissingRequiredColumn:${col.name}`,
        );
      }
      continue;
    }
    const converted = convertColumnValue(rawVal, col, {
      ObjectIdCtor,
      Decimal128Ctor,
    });
    if (converted !== undefined) {
      setByDotPath(doc, mongoPath, converted);
    }
  }

  const isIdentityTable =
    spec.idKind === "identity_key" || spec.idKind === "keyless_identity";
  if (!isIdentityTable && doc._id === undefined && rowData.id !== undefined) {
    doc._id =
      spec.mongoIdKind === "text"
        ? String(rowData.id)
        : toObjectIdValue(rowData.id, ObjectIdCtor);
  }

  return doc;
}

function buildIdentityFilter(spec, rowData, { ObjectIdCtor, Decimal128Ctor }) {
  const filter = {};
  for (const colName of spec.conflictCols ?? []) {
    const colSpec = spec.columns.find((c) => c.name === colName);
    const mongoField = colSpec?.mongoField ?? colName;
    const rawVal = rowData?.[colName];
    if (rawVal === undefined || rawVal === null) {
      throw coded("MissingIdentityKey", `MissingIdentityKey:${colName}`);
    }
    const converted = colSpec
      ? convertColumnValue(rawVal, colSpec, { ObjectIdCtor, Decimal128Ctor })
      : rawVal;
    if (converted === undefined || converted === null) {
      throw coded("MissingIdentityKey", `MissingIdentityKey:${colName}`);
    }
    filter[mongoField] = converted;
  }
  if (Object.keys(filter).length === 0) {
    throw coded("MissingIdentityKey", "MissingIdentityKey");
  }
  return filter;
}

async function rebuildChildArray({
  pgPool,
  schema,
  childTable,
  parentIdHex,
  mongoDb,
  ObjectIdCtor,
  Decimal128Ctor,
}) {
  const safeSchema = assertSchemaName(schema);
  const safeChild = assertSafePgIdentifier(childTable);
  const meta = CHILD_ARRAY_TARGETS[childTable];
  const parentKeyCol = assertSafePgIdentifier(meta.parentKeyCol);

  const res = await pgPool.query(
    `SELECT * FROM "${safeSchema}"."${safeChild}"
     WHERE "${parentKeyCol}" = $1
     ORDER BY array_index ASC`,
    [parentIdHex],
  );

  let updateOp;
  if (childTable === "user_mycashback_links") {
    const rebuilt = res.rows.map((r) =>
      toObjectIdValue(r.mycashback_id, ObjectIdCtor),
    );
    updateOp = { $set: { [meta.arrayField]: rebuilt } };
  } else {
    const activeRows = res.rows.filter((r) => r.balance_stored !== false);
    if (
      activeRows.length === 0 &&
      res.rows.some((r) => r.balance_stored === false)
    ) {
      updateOp = { $unset: { [meta.arrayField]: "" } };
    } else {
      const rebuilt = activeRows.map((r) => {
        const item = {};
        if (r.entry_id) {
          item._id = toObjectIdValue(r.entry_id, ObjectIdCtor);
        }
        if (r.amount !== null && r.amount !== undefined) {
          item.amount = toDecimal128(r.amount, Decimal128Ctor);
        }
        if (r.currency !== null && r.currency !== undefined) {
          item.currency = String(r.currency);
        }
        if (r.last_updated !== null && r.last_updated !== undefined) {
          item.lastUpdated = new Date(r.last_updated);
        }
        if (r.created_at !== null && r.created_at !== undefined) {
          item.createdAt = new Date(r.created_at);
        }
        if (r.updated_at !== null && r.updated_at !== undefined) {
          item.updatedAt = new Date(r.updated_at);
        }
        return item;
      });
      updateOp = { $set: { [meta.arrayField]: rebuilt } };
    }
  }

  const parentIdObj = toObjectIdValue(parentIdHex, ObjectIdCtor);
  await mongoDb
    .collection(meta.parentCollection)
    .updateOne({ _id: parentIdObj }, updateOp);
}

export async function replayPostgresToMongo({
  pgPool,
  mongoClient,
  mongoDbName,
  schema = DEFAULT_SCHEMA,
  batchSize = DEFAULT_BATCH_SIZE,
  ObjectIdCtor,
  Decimal128Ctor,
  io = { stdout: process.stdout, stderr: process.stderr },
}) {
  const safeSchema = assertSchemaName(schema);
  const mongoDb = mongoClient.db(mongoDbName);

  const cpRes = await pgPool.query(
    `SELECT last_seq FROM "${safeSchema}"."pg_reverse_replay_checkpoints" WHERE id = 'default' LIMIT 1`,
  );
  let lastSeq = Number(cpRes.rows[0]?.last_seq ?? 0);
  let applied = 0;

  while (true) {
    const batchRes = await pgPool.query(
      `SELECT seq, table_name, op, row_id, row_data, captured_at
       FROM "${safeSchema}"."pg_reverse_write_log"
       WHERE seq > $1
       ORDER BY seq ASC
       LIMIT $2`,
      [lastSeq, batchSize],
    );
    if (!batchRes.rows || batchRes.rows.length === 0) {
      break;
    }

    for (const entry of batchRes.rows) {
      const seq = Number(entry.seq);
      const tableName = String(entry.table_name ?? "");
      try {
        if (!TABLE_SPECS[tableName]) {
          throw coded("UnknownTable", "UnknownTable");
        }
        if (entry.op !== "I" && entry.op !== "U" && entry.op !== "D") {
          throw coded("InvalidOp", "InvalidOp");
        }

        if (CHILD_ARRAY_TARGETS[tableName]) {
          const parentHex = toObjectIdHex(entry.row_id);
          if (!parentHex || !HEX24_RE.test(parentHex)) {
            throw coded("InvalidId", "InvalidId");
          }
          await rebuildChildArray({
            pgPool,
            schema: safeSchema,
            childTable: tableName,
            parentIdHex: parentHex,
            mongoDb,
            ObjectIdCtor,
            Decimal128Ctor,
          });
        } else {
          const spec = TABLE_SPECS[tableName];
          const collection = mongoDb.collection(spec.collection);
          if (entry.op === "D") {
            if (
              spec.idKind === "identity_key" &&
              Array.isArray(spec.conflictCols) &&
              spec.conflictCols.length > 0
            ) {
              const filter = buildIdentityFilter(spec, entry.row_data, {
                ObjectIdCtor,
                Decimal128Ctor,
              });
              await collection.deleteOne(filter);
            } else if (spec.idKind === "keyless_identity") {
              const filter = reconstructMongoDoc(tableName, entry.row_data, {
                ObjectIdCtor,
                Decimal128Ctor,
              });
              if (Object.keys(filter).length === 0) {
                throw coded("MissingIdentityKey", "MissingIdentityKey");
              }
              await collection.deleteOne(filter);
            } else if (spec.mongoIdKind === "text") {
              const idFilter = String(entry.row_id ?? "");
              if (!idFilter) throw coded("InvalidId", "InvalidId");
              await collection.deleteOne({ _id: idFilter });
            } else {
              const hex = toObjectIdHex(entry.row_id);
              const idFilter =
                hex && HEX24_RE.test(hex) && ObjectIdCtor
                  ? new ObjectIdCtor(hex)
                  : String(entry.row_id ?? "");
              if (!idFilter) throw coded("InvalidId", "InvalidId");
              await collection.deleteOne({ _id: idFilter });
            }
          } else {
            const doc = reconstructMongoDoc(tableName, entry.row_data, {
              ObjectIdCtor,
              Decimal128Ctor,
            });
            if (doc._id !== undefined && doc._id !== null) {
              await collection.replaceOne({ _id: doc._id }, doc, {
                upsert: true,
              });
            } else if (
              spec.idKind === "identity_key" &&
              Array.isArray(spec.conflictCols) &&
              spec.conflictCols.length > 0
            ) {
              const filter = buildIdentityFilter(spec, entry.row_data, {
                ObjectIdCtor,
                Decimal128Ctor,
              });
              await collection.replaceOne(filter, doc, {
                upsert: true,
              });
            } else if (spec.idKind === "keyless_identity") {
              if (Object.keys(doc).length === 0) {
                throw coded("MissingIdentityKey", "MissingIdentityKey");
              }
              await collection.replaceOne(doc, doc, {
                upsert: true,
              });
            } else {
              throw coded("MissingId", "MissingId");
            }
          }
        }

        await pgPool.query(
          `INSERT INTO "${safeSchema}"."pg_reverse_replay_checkpoints" (id, last_seq, updated_at)
           VALUES ('default', $1, now())
           ON CONFLICT (id) DO UPDATE SET last_seq = EXCLUDED.last_seq, updated_at = now()`,
          [seq],
        );
        lastSeq = seq;
        applied += 1;
      } catch (error) {
        const reason = classifyError(error);
        io.stderr.write(
          `reverse-replay: fail-closed seq=${seq} table=${tableName} id=${redactId(entry.row_id)} reason=${reason}\n`,
        );
        return {
          ok: false,
          seq,
          table: tableName,
          reason,
        };
      }
    }
  }

  return { ok: true, applied, lastSeq };
}

export async function main(
  argv,
  env = process.env,
  io = { stdout: process.stdout, stderr: process.stderr },
) {
  const args = parseReverseReplayArgs(argv);
  const triggerTables = getReverseTriggerTables(args.tablesRaw);

  if (args.dry) {
    io.stdout.write(
      `dry-run: schema=${args.schema} batch_size=${args.batchSize} tables=${triggerTables.length}\n`,
    );
    return { ok: true, dry: true, tables: triggerTables };
  }

  const { pgUri, mongoUri } = readReverseReplayEnv(env, { required: true });
  if (!confirmMatchesMongoTarget(mongoUri, args.confirm)) {
    throw coded("ConfirmTargetMismatch", "ConfirmTargetMismatch");
  }
  const mongoDbName = args.mongoDb || extractMongoDbName(mongoUri);
  if (!mongoDbName) {
    throw coded("MongoDbMissing", "MongoDbMissing");
  }

  const { mongodb, pg } = loadDrivers();
  const { MongoClient, ObjectId, Decimal128 } = mongodb;
  const pgPool = new pg.Pool({
    connectionString: pgUri,
    max: 4,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 60_000,
  });
  const mongoClient = new MongoClient(mongoUri, {
    serverSelectionTimeoutMS: 10_000,
    socketTimeoutMS: 60_000,
  });

  try {
    await pgPool.query("SELECT 1");
    if (args.installTriggers) {
      const res = await installReverseTriggers({
        pgPool,
        schema: args.schema,
        tables: triggerTables,
      });
      io.stdout.write(
        `reverse-replay: triggers installed schema=${args.schema} tables=${res.tablesCount}\n`,
      );
      return res;
    }
    if (args.removeTriggers) {
      const res = await removeReverseTriggers({
        pgPool,
        schema: args.schema,
        tables: triggerTables,
      });
      io.stdout.write(
        `reverse-replay: triggers removed schema=${args.schema} tables=${res.tablesCount}\n`,
      );
      return res;
    }

    await mongoClient.connect();
    const result = await replayPostgresToMongo({
      pgPool,
      mongoClient,
      mongoDbName,
      schema: args.schema,
      batchSize: args.batchSize,
      ObjectIdCtor: ObjectId,
      Decimal128Ctor: Decimal128,
      io,
    });
    if (!result.ok) {
      return result;
    }
    io.stdout.write(
      `reverse-replay: ok applied=${result.applied} last_seq=${result.lastSeq}\n`,
    );
    return result;
  } finally {
    await Promise.all([
      mongoClient.close().catch(() => undefined),
      pgPool.end().catch(() => undefined),
    ]);
  }
}

const isCliEntry =
  process.argv[1] &&
  realpathSync(process.argv[1]) ===
    realpathSync(fileURLToPath(import.meta.url));

if (isCliEntry) {
  main(process.argv.slice(2))
    .then((res) => {
      if (res && res.ok === false) process.exit(1);
    })
    .catch((err) => {
      process.stderr.write(`reverse-replay: error=${classifyError(err)}\n`);
      process.exit(1);
    });
}
