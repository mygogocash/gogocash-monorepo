import assert from "node:assert/strict";
import test from "node:test";

import { assertSchemaCreate, ddlKind, ensurePlanExtension, ensurePlanSchema } from "../src/load.ts";
import { PortError, type LoaderPort } from "../src/ports/types.ts";

function stub(exec: LoaderPort["exec"], query: LoaderPort["query"]): LoaderPort {
  return {
    kind: "psql",
    exec,
    query,
    copyIn: async () => 0,
    close: async () => undefined,
  };
}

test("CREATE EXTENSION 42501 is ok when the extension is already installed", async () => {
  const execSql: string[] = [];
  await ensurePlanExtension(
    stub(
      async (sql) => {
        execSql.push(sql);
        throw new PortError("exec-failed", "42501");
      },
      async () => [{ extname: "plpgsql" }, { extname: "pg_trgm" }],
    ),
    "pg_trgm",
  );
  assert.match(execSql[0] ?? "", /CREATE EXTENSION IF NOT EXISTS "pg_trgm"/);
});

test("CREATE EXTENSION 42501 fails closed when the extension is missing", async () => {
  await assert.rejects(
    () =>
      ensurePlanExtension(
        stub(
          async () => {
            throw new PortError("exec-failed", "42501");
          },
          async () => [],
        ),
        "pg_trgm",
      ),
    (error: unknown) => error instanceof PortError && error.sqlstate === "42501",
  );
});

test("CREATE SCHEMA 42501 is ok when the schema already exists", async () => {
  await ensurePlanSchema(
    stub(
      async () => {
        throw new PortError("exec-failed", "42501");
      },
      async () => [{ nspname: "pg_catalog" }, { nspname: "app_config" }],
    ),
    'CREATE SCHEMA IF NOT EXISTS "app_config";',
  );
});

test("CREATE SCHEMA 42501 fails closed when the schema is missing", async () => {
  await assert.rejects(
    () =>
      ensurePlanSchema(
        stub(
          async () => {
            throw new PortError("exec-failed", "42501");
          },
          async () => [{ nspname: "pg_catalog" }],
        ),
        'CREATE SCHEMA IF NOT EXISTS "raw__test";',
      ),
    (error: unknown) => error instanceof PortError && error.sqlstate === "42501",
  );
});

test("assertSchemaCreate fails closed when this session lacks CREATE on identity", async () => {
  await assert.rejects(
    () => assertSchemaCreate(stub(async () => undefined, async () => [{ can_create: "false" }])),
    (error: unknown) => error instanceof PortError && error.sqlstate === "42501",
  );
});

test("assertSchemaCreate accepts t or true", async () => {
  await assertSchemaCreate(stub(async () => undefined, async () => [{ can_create: "true" }]));
  await assertSchemaCreate(stub(async () => undefined, async () => [{ can_create: "t" }]));
});

test("ddlKind names the schema.table of a CREATE TABLE statement", () => {
  assert.equal(
    ddlKind('CREATE TABLE "identity"."admin_activity_events" (\n  id text\n);'),
    "CREATE TABLE identity.admin_activity_events",
  );
  assert.equal(
    ddlKind('CREATE OR REPLACE FUNCTION "identity"."mongo_key"(tag integer, value text, folded boolean) RETURNS text AS $$ BEGIN RETURN NULL; END; $$;'),
    "CREATE FUNCTION identity.mongo_key",
  );
});

test("CREATE SCHEMA 42501 skip refuses a blob that also creates a table", async () => {
  await assert.rejects(
    () =>
      ensurePlanSchema(
        stub(
          async () => {
            throw new PortError("exec-failed", "42501");
          },
          async () => [{ nspname: "sync" }],
        ),
        'CREATE SCHEMA IF NOT EXISTS "sync";\n\nCREATE TABLE "sync"."money_conversion_anomalies" (\n  collection text NOT NULL\n);',
      ),
    (error: unknown) => error instanceof PortError && error.sqlstate === "42501",
  );
});
