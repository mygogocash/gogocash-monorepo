import { PGlite, type Transaction } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { applyForwardPauseSchema } from "../../../apps/sync-bridge/src/apply/ownership.ts";
import { applyReverseSchema } from "../../../apps/sync-bridge/src/reverse/schema.ts";
import type { SqlClient, SqlParam, SqlQueryable } from "../../../apps/sync-bridge/src/sql/client.ts";
import { applySyncSchema } from "../../../apps/sync-bridge/src/state/store.ts";
import { ADMIN_SESSION_DEFINERS } from "../src/ddl/admin-session.ts";
import { quoteIdent } from "../src/ddl/identifiers.ts";
import { W1_PUBLIC_READ_DEFINERS } from "../src/ddl/w1-public-reads.ts";
import { W1_READ_DEFINERS, w1Read, w1ReadSql } from "../src/ddl/w1-reads.ts";
import type { DefinerFunction } from "../src/roles/definers.ts";
import { applyD1Draft } from "../src/route-b/apply-draft.ts";

// Every function a read model's owner role owns is declared next to its SQL
// (src/roles/definers.ts). This spec proves each declaration exact on the D1
// draft, each read model under its own throwaway owner role, standing in for
// admin_fn_owner (the admin read model, W1 S4a) and public_fn_owner (the W1
// public reads, W1 S4b): the draft creates no SECURITY DEFINER function that
// is not declared, and each is declared once; each entry point runs with only
// its own read model's declared columns granted to that model's owner, so a
// public read cannot lean on a column only an admin read declares; and each
// declared column is one the function needs. Lanes that add declarations are
// covered as they land.

/** A read model: its functions, the throwaway owner and caller standing in for its roles, and what its owner must not read. */
interface ReadModel {
  readonly name: "admin" | "public";
  readonly owned: readonly DefinerFunction[];
  readonly owner: string;
  readonly caller: string;
  /** Statements its owner must be refused (42501): a column or schema outside every declaration of this model. */
  readonly unreadable: readonly string[];
}

const MODELS: readonly ReadModel[] = [
  {
    name: "admin",
    owned: [...ADMIN_SESSION_DEFINERS, ...W1_READ_DEFINERS],
    owner: "definer_exactness_owner_admin",
    caller: "definer_exactness_caller_admin",
    unreadable: [`SELECT password FROM identity.useradmins`, `SELECT _migrated_at FROM app_config.admin_regions`],
  },
  {
    name: "public",
    owned: W1_PUBLIC_READ_DEFINERS,
    owner: "definer_exactness_owner_public",
    caller: "definer_exactness_caller_public",
    unreadable: [
      `SELECT updated_by FROM app_config.market_app_chrome`,
      `SELECT "createdAt" FROM app_config.flash_sale_campaigns`,
      `SELECT _migrated_at FROM app_config.countries`,
      `SELECT email FROM identity.useradmins`,
      `SELECT state FROM sync.checkpoint`,
    ],
  },
];
const OWNED: readonly DefinerFunction[] = MODELS.flatMap((model) => model.owned);
const entryPoints = (model: ReadModel) => model.owned.filter((owned) => owned.callers.length > 0);
const modelNamed = (name: string) => MODELS.find((model) => model.name === name)!;

/** The bridge's SqlClient contract over PGlite (apps/sync-bridge/test/support/pglite.ts, without the writer lock). */
function bridgeClient(db: PGlite): SqlClient {
  const run = async (on: PGlite | Transaction, text: string, params?: readonly SqlParam[]) => {
    const result = await on.query<Record<string, unknown>>(text, params === undefined ? [] : [...params]);
    return { rows: result.rows, rowCount: Math.max(result.affectedRows ?? 0, result.rows.length) };
  };
  return {
    query: ((text: string, params?: readonly SqlParam[]) => run(db, text, params)) as SqlQueryable["query"],
    transaction: (fn) =>
      db.transaction((tx) => fn({ query: ((text: string, params?: readonly SqlParam[]) => run(tx, text, params)) as SqlQueryable["query"] })),
  };
}

/** "schema.name(type, type)" as its parts. */
function parts(signature: string): { schema: string; name: string; args: string[] } {
  const match = /^([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\((.*)\)$/.exec(signature);
  if (match === null) throw new Error(`not a signature: ${signature}`);
  return { schema: match[1]!, name: match[2]!, args: match[3] === "" ? [] : match[3]!.split(", ") };
}

/** A statement that runs the function with its probe bound by position. */
function probeCall(owned: DefinerFunction): string {
  const { schema, name, args } = parts(owned.signature);
  return `SELECT * FROM ${schema}.${name}(${args.map((type, index) => `$${index + 1}::${type}`).join(", ")})`;
}

const relation = (name: string) => name.split(".").map(quoteIdent).join(".");
const columnList = (columns: readonly string[]) => columns.map(quoteIdent).join(", ");

let db: PGlite;
/** The SECURITY DEFINER functions the D1 draft alone creates, as their signatures. */
let draftDefiners: string[];

async function as<T>(role: string, run: () => Promise<T>): Promise<T> {
  await db.exec(`SET ROLE ${role}`);
  try {
    return await run();
  } finally {
    await db.exec("RESET ROLE");
  }
}

beforeAll(async () => {
  db = new PGlite({ extensions: { pg_trgm } });
  await applyD1Draft(db);
  draftDefiners = (
    await db.query<{ signature: string }>(
      `SELECT n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS signature
         FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
        WHERE p.prosecdef AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        ORDER BY 1`,
    )
  ).rows.map((row) => row.signature);
  // The bridge's own tables, so every statement of every function can run.
  const sql = bridgeClient(db);
  await applySyncSchema(sql);
  await applyForwardPauseSchema(sql);
  await applyReverseSchema(sql);

  // Each read model gets its own owner, holding only that model's declared columns.
  for (const model of MODELS) {
    const { owner, caller, owned } = model;
    await db.exec(`CREATE ROLE ${owner} NOLOGIN NOINHERIT; CREATE ROLE ${caller} NOLOGIN NOINHERIT;`);
    const readSchemas = new Set(owned.flatMap((fn) => Object.keys(fn.reads).map((name) => name.split(".")[0]!)));
    const functionSchemas = new Set(owned.map((fn) => parts(fn.signature).schema));
    await db.exec(`GRANT USAGE ON SCHEMA ${[...new Set([...readSchemas, ...functionSchemas])].map(quoteIdent).join(", ")} TO ${owner}`);
    await db.exec(`GRANT USAGE ON SCHEMA ${[...functionSchemas].map(quoteIdent).join(", ")} TO ${caller}`);
    for (const fn of owned) await db.exec(`ALTER FUNCTION ${fn.signature} OWNER TO ${owner}`);
    for (const entry of entryPoints(model)) await db.exec(`GRANT EXECUTE ON FUNCTION ${entry.signature} TO ${caller}`);
    const granted = new Map<string, Set<string>>();
    for (const fn of owned) {
      for (const [name, columns] of Object.entries(fn.reads)) {
        const set = granted.get(name) ?? new Set<string>();
        for (const column of columns) set.add(column);
        granted.set(name, set);
      }
    }
    for (const [name, columns] of granted) await db.exec(`GRANT SELECT (${columnList([...columns])}) ON ${relation(name)} TO ${owner}`);
  }
}, 120_000);

afterAll(async () => {
  await db.close();
});

describe("the owned-function declarations (src/roles/definers.ts)", () => {
  it("declare every SECURITY DEFINER function the D1 draft creates, each in one read model with its one caller, and no other entry point", () => {
    expect(draftDefiners).toEqual(
      OWNED.filter((owned) => owned.definer)
        .map((owned) => owned.signature)
        .sort(),
    );
    const signatures = OWNED.map((owned) => owned.signature);
    expect(new Set(signatures).size).toBe(signatures.length);
    for (const owned of OWNED) {
      expect(owned.callers.length > 0, owned.signature).toBe(owned.definer);
      expect(owned.probe === undefined, owned.signature).toBe(!owned.definer);
      if (owned.probe !== undefined) expect(owned.probe.length, owned.signature).toBe(parts(owned.signature).args.length);
    }
    for (const fn of modelNamed("admin").owned) expect(fn.callers.every((caller) => caller === "admin_rw"), fn.signature).toBe(true);
    for (const fn of modelNamed("public").owned) expect(fn.callers, fn.signature).toEqual(["customer_rw"]);
  });

  it("pin each function: SECURITY DEFINER with search_path pg_catalog, pg_temp for an entry point, and no PUBLIC EXECUTE", async () => {
    for (const owned of OWNED) {
      const { rows } = await db.query<{ prosecdef: boolean; proconfig: string[] | null; public_execute: boolean; acl_set: boolean }>(
        `SELECT p.prosecdef, p.proconfig, p.proacl IS NOT NULL AS acl_set,
                EXISTS (SELECT FROM aclexplode(p.proacl) AS a WHERE a.grantee = 0) AS public_execute
           FROM pg_proc AS p WHERE p.oid = $1::regprocedure`,
        [owned.signature],
      );
      expect(rows, owned.signature).toHaveLength(1);
      expect(rows[0], owned.signature).toMatchObject({
        prosecdef: owned.definer,
        proconfig: owned.definer ? ["search_path=pg_catalog, pg_temp"] : rows[0]!.proconfig,
        acl_set: true,
        public_execute: false,
      });
    }
  });
});

describe.each(MODELS.map((model) => [model.name, model] as const))("the %s read model's declarations, under its own owner", (_name, model) => {
  it("run every entry point with only its read model's declared columns granted to its owner", async () => {
    expect(entryPoints(model).length).toBeGreaterThan(0);
    for (const entry of entryPoints(model)) {
      await as(model.caller, () => db.query(probeCall(entry), [...entry.probe!]));
    }
  });

  it("need every declared column: revoking any one of them refuses its function with 42501, and granting it back runs it again", async () => {
    for (const entry of entryPoints(model)) {
      const call = () => as(model.caller, () => db.query(probeCall(entry), [...entry.probe!]));
      for (const [name, columns] of Object.entries(entry.reads)) {
        for (const column of columns) {
          await db.exec(`REVOKE SELECT (${quoteIdent(column)}) ON ${relation(name)} FROM ${model.owner}`);
          try {
            await expect(call(), `${entry.signature} without ${name}.${column}`).rejects.toMatchObject({ code: "42501" });
          } finally {
            await db.exec(`GRANT SELECT (${quoteIdent(column)}) ON ${relation(name)} TO ${model.owner}`);
          }
          await call();
        }
      }
    }
  });

  it("leave every other column unreadable to its owner", async () => {
    await as(model.owner, async () => {
      for (const probe of model.unreadable) {
        await expect(db.query(probe), probe).rejects.toMatchObject({ code: "42501" });
      }
    });
  });

  it("leave its caller unable to run the other read model's entry points", async () => {
    const other = MODELS.find((each) => each !== model)!;
    for (const entry of entryPoints(other)) {
      await expect(as(model.caller, () => db.query(probeCall(entry), [...entry.probe!])), entry.signature).rejects.toMatchObject({ code: "42501" });
    }
  });
});

describe("w1Read and w1ReadSql (src/ddl/w1-reads.ts)", () => {
  // A synthetic read over a real D1 table, to pin what every W1 read is built from.
  const sampleSpec: Parameters<typeof w1Read>[0] = {
    name: "app_config.countries__exactness_sample",
    args: ["text", "text[]"],
    columns: [
      ["iso2", "text"],
      ["names", "bigint"],
      ["extra_ejson", "text"],
      ["matched", "boolean"],
    ],
    body: `
  SELECT iso2, count(*) OVER () AS names, _extra_ejson::text AS extra_ejson, (iso2 = ANY ($2::text[])) IS TRUE AS matched
    FROM app_config.countries
   WHERE iso2 IS DISTINCT FROM $1
   ORDER BY iso2 COLLATE "C" DESC NULLS LAST, id COLLATE "C" ASC`,
    source: "a synthetic read",
    reads: { "app_config.countries": ["id", "iso2", "_extra_ejson"] },
    probe: ["ZZ", ["TH"]],
  };
  const sample = w1Read(sampleSpec);

  it("builds the signature, the definer flags and a call that keeps the body's order", () => {
    expect(sample).toMatchObject({
      signature: "app_config.countries__exactness_sample(text, text[])",
      definer: true,
      callers: ["admin_rw"],
      call: 'SELECT r."iso2", r."names", r."extra_ejson", r."matched" FROM app_config.countries__exactness_sample($1::text, $2::text[]) WITH ORDINALITY AS r ORDER BY r.ordinality',
    });
    expect(() => w1Read({ ...sampleSpec, name: "countries__list" })).toThrow(/schema\.table__what/);
    expect(() => w1Read({ ...sampleSpec, probe: ["ZZ"] })).toThrow(/probe/);
    expect(() => w1Read({ ...sampleSpec, body: "SELECT 1 AS $fn$" })).toThrow(/dollar-quote/);
  });

  it("creates a SECURITY DEFINER SQL function whose call returns the body's rows, cell types and order", async () => {
    await db.exec(w1ReadSql(sample));
    const ids = ["64f0c0ffee0000000000b003", "64f0c0ffee0000000000b001", "64f0c0ffee0000000000b002", "64f0c0ffee0000000000b004"];
    await db.query(
      `INSERT INTO app_config.countries (id, iso2, _extra_ejson)
       SELECT id, iso2, extra::json FROM unnest($1::text[], $2::text[], $3::text[]) AS t(id, iso2, extra)`,
      [ids, ["VN", "TH", null, "ZZ"], ['{"x":{"$numberInt":"1"}}', null, null, null]],
    );
    const params = ["ZZ", ["TH"]];
    const inline = await db.query<Record<string, unknown>>(sample.body, params);
    const called = await db.query<Record<string, unknown>>(sample.call, params);
    expect(inline.rows.map((row) => row.iso2)).toEqual(["VN", "TH", null]);
    expect(called.rows).toEqual(inline.rows);
    expect(called.fields.map((field) => [field.name, field.dataTypeID])).toEqual(inline.fields.map((field) => [field.name, field.dataTypeID]));
    const { rows } = await db.query<Record<string, unknown>>(
      `SELECT p.prosecdef, p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'sql') AS sql_language, p.provolatile, p.proconfig,
              EXISTS (SELECT FROM aclexplode(p.proacl) AS a WHERE a.grantee = 0) AS public_execute
         FROM pg_proc AS p WHERE p.oid = $1::regprocedure`,
      [sample.signature],
    );
    expect(rows[0]).toEqual({
      prosecdef: true,
      sql_language: true,
      provolatile: "s",
      proconfig: ["search_path=pg_catalog, pg_temp"],
      public_execute: false,
    });
  });
});
