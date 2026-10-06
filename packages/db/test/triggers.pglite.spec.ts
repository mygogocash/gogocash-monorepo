import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Contract } from "../src/contract.ts";
import { emitContract, type EmitResult } from "../src/ddl/emit.ts";
import {
  appendOnlyTrigger,
  immutablePropTrigger,
  writeRules,
  type RuleTarget,
} from "../src/ddl/triggers.ts";
import { contract, OBJECT_ID, path } from "./fixtures.ts";

// The §4.2 write rules on PostgreSQL 18 (PGlite 0.3.16): the presence trigger
// on every table, the append-only triggers that replace the terms_decisions
// and pdpa-consent pre-hooks, and the immutable-prop trigger generator. The
// superuser is a member of every role, so every exemption test SETs ROLE to a
// non-superuser first.

const db = new PGlite();
afterAll(async () => {
  await db.close();
});

const id = (n: number) => n.toString(16).padStart(24, "0");
const MONEY = { scale: 2, scale_kind: "fixed" } as const;

async function nullPresent(table: string, key: string): Promise<string[]> {
  const { rows } = await db.query<{ n: string[] }>(
    `SELECT _null_present AS n FROM ${table} WHERE id = $1`,
    [key],
  );
  return rows[0]!.n;
}

async function as<T>(role: string, work: () => Promise<T>): Promise<T> {
  await db.exec(`SET ROLE "${role}";`);
  try {
    return await work();
  } finally {
    await db.exec("RESET ROLE;");
  }
}

describe("presence trigger (§4.2)", () => {
  const accounts = () =>
    contract("accounts", [
      OBJECT_ID,
      path(["email"], ["string"]),
      path(["userId"], ["string"]),
      path(["userid"], ["string"]),
      path(["profile"], ["object"]),
      path(["balance"], ["array"]),
      path(["balance", "*", "amount"], ["double"], { money: MONEY }),
      path(["balance", "*", "currency"], ["string"]),
    ]);
  let emitted: EmitResult;

  beforeAll(async () => {
    emitted = emitContract(accounts(), { schema: "t_presence" });
    await db.exec(`CREATE SCHEMA "t_presence";`);
    await db.exec(emitted.sql);
    await db.exec(emitted.triggers);
  });

  it("describes every table's columns without values, parent and child", () => {
    expect(emitted.layout).toEqual([
      {
        table: "accounts",
        mongoPath: "_id",
        presenceName: "_id",
        column: "id",
        kind: "scalar",
        typeTag: null,
        state: null,
        fidelity: null,
        columns: ["id"],
      },
      {
        table: "accounts",
        mongoPath: "email",
        presenceName: "email",
        column: "email",
        kind: "scalar",
        typeTag: null,
        state: null,
        fidelity: null,
        columns: ["email"],
      },
      {
        table: "accounts",
        mongoPath: "userId",
        presenceName: "userId",
        column: "userId",
        kind: "scalar",
        typeTag: null,
        state: null,
        fidelity: null,
        columns: ["userId"],
      },
      {
        table: "accounts",
        mongoPath: "userid",
        presenceName: "userid",
        column: "userid__2",
        kind: "scalar",
        typeTag: null,
        state: null,
        fidelity: null,
        columns: ["userid__2"],
      },
      {
        table: "accounts",
        mongoPath: "profile",
        presenceName: "profile",
        column: "profile",
        kind: "structured",
        typeTag: null,
        state: "profile_state",
        fidelity: "profile_ejson",
        columns: ["profile_ejson", "profile", "profile_state"],
      },
      {
        table: "accounts",
        mongoPath: "balance",
        presenceName: "balance",
        column: "balance_state",
        kind: "array",
        typeTag: null,
        state: "balance_state",
        fidelity: null,
        columns: ["balance_state"],
      },
      {
        table: "accounts__balance",
        mongoPath: "balance.*.amount",
        presenceName: "amount",
        column: "amount",
        kind: "scalar",
        typeTag: null,
        state: null,
        fidelity: null,
        columns: ["amount"],
      },
      {
        table: "accounts__balance",
        mongoPath: "balance.*.currency",
        presenceName: "currency",
        column: "currency",
        kind: "scalar",
        typeTag: null,
        state: null,
        fidelity: null,
        columns: ["currency"],
      },
    ]);
    expect(emitted.sql).not.toMatch(/TRIGGER/);
    expect(emitted.triggers).not.toMatch(/DELETE/);
  });

  it("pins every presence function's search_path, as the role-gated ones do", () => {
    const functions = emitted.triggers
      .split("\n")
      .filter((line) => line.startsWith("CREATE FUNCTION"));
    expect(functions).toHaveLength(2);
    for (const line of functions) {
      expect(line).toContain(
        "LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS",
      );
    }
  });

  it("ignores an array_remove the session shadows on its search_path", async () => {
    await db.exec(`CREATE SCHEMA shadow_fn;
CREATE FUNCTION shadow_fn.array_remove(text[], text) RETURNS text[]
  LANGUAGE sql AS $$ SELECT ARRAY['shadowed'] $$;
SET search_path = shadow_fn, public;`);
    try {
      await db.query(
        `INSERT INTO t_presence.accounts (id, email, _null_present) VALUES ($1, 'c@x.test', '{email,userId}')`,
        [id(5)],
      );
    } finally {
      await db.exec("RESET search_path;");
    }
    expect(await nullPresent("t_presence.accounts", id(5))).toEqual(["userId"]);
  });

  it("keeps an explicit null", async () => {
    await db.query(
      `INSERT INTO t_presence.accounts (id, email, _null_present) VALUES ($1, NULL, '{email}')`,
      [id(1)],
    );
    expect(await nullPresent("t_presence.accounts", id(1))).toEqual(["email"]);
  });

  it("removes the name when an UPDATE sets a value", async () => {
    await db.query(
      `UPDATE t_presence.accounts SET email = 'a@x.test' WHERE id = $1`,
      [id(1)],
    );
    expect(await nullPresent("t_presence.accounts", id(1))).toEqual([]);
  });

  it("removes a listed name when an INSERT carries a value, and keeps the others", async () => {
    await db.query(
      `INSERT INTO t_presence.accounts (id, email, _null_present) VALUES ($1, 'b@x.test', '{email,userId}')`,
      [id(2)],
    );
    expect(await nullPresent("t_presence.accounts", id(2))).toEqual(["userId"]);
  });

  it("clears a suffixed column's own Mongo name", async () => {
    await db.query(
      `INSERT INTO t_presence.accounts (id, userid__2, _null_present) VALUES ($1, 'u', '{userid,userId}')`,
      [id(3)],
    );
    expect(await nullPresent("t_presence.accounts", id(3))).toEqual(["userId"]);
  });

  it("works on a child table", async () => {
    await db.query(
      `INSERT INTO t_presence.accounts__balance (parent_id, ordinal, amount, _null_present) VALUES ($1, 0, 1.5, '{amount,currency}')`,
      [id(3)],
    );
    const { rows } = await db.query<{ n: string[] }>(
      `SELECT _null_present AS n FROM t_presence.accounts__balance WHERE parent_id = $1`,
      [id(3)],
    );
    expect(rows[0]!.n).toEqual(["currency"]);
  });

  it("leaves names whose presence lives in a <f>_state column alone", async () => {
    await db.query(
      `INSERT INTO t_presence.accounts (id, profile, profile_state, _null_present) VALUES ($1, '{}'::jsonb, 'empty', '{profile}')`,
      [id(4)],
    );
    expect(await nullPresent("t_presence.accounts", id(4))).toEqual([
      "profile",
    ]);
  });

  it("names the function through the allocator, within 63 bytes", async () => {
    const long = `c${"x".repeat(61)}`;
    const result = emitContract(
      contract(long, [OBJECT_ID, path(["v"], ["string"])]),
      { schema: "t_long" },
    );
    const names = [
      ...result.triggers.matchAll(/CREATE (?:FUNCTION|TRIGGER) "?([^"(]+)/g),
    ].map((match) => match[1]!);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      expect(Buffer.byteLength(name.split(".").pop()!)).toBeLessThanOrEqual(63);
    }
    await db.exec(`CREATE SCHEMA "t_long";`);
    await db.exec(result.sql);
    await db.exec(result.triggers);
  });
});

describe("presence trigger on a split table", () => {
  const users = () =>
    contract("users", [
      OBJECT_ID,
      path(["email"], ["string"]),
      path(["wallet_frozen"], ["bool"]),
    ]);
  const split = {
    home: "identity",
    others: { money_core: ["wallet_frozen"] as const },
  };

  beforeAll(async () => {
    const emitted = emitContract(users(), { schema: "t_split", split });
    await db.exec(`CREATE SCHEMA "t_split";`);
    await db.exec(emitted.sql);
    await db.exec(emitted.triggers);
  });

  it("clears the combined list and the owning group's list when a value is set", async () => {
    await db.query(
      `INSERT INTO t_split.users (id, email, wallet_frozen, _null_present, _null_present_identity, _null_present_money_core) VALUES ($1, 'a@x.test', true, '{email,wallet_frozen}', '{email}', '{wallet_frozen}')`,
      [id(10)],
    );
    const { rows } = await db.query<{
      n: string[];
      i: string[];
      m: string[];
    }>(
      `SELECT _null_present AS n, _null_present_identity AS i, _null_present_money_core AS m FROM t_split.users WHERE id = $1`,
      [id(10)],
    );
    expect(rows[0]!.n).toEqual([]);
    expect(rows[0]!.i).toEqual([]);
    expect(rows[0]!.m).toEqual([]);
  });

  it("clears only the home group when a home-group column is set", async () => {
    await db.query(
      `INSERT INTO t_split.users (id, email, wallet_frozen, _null_present, _null_present_identity, _null_present_money_core) VALUES ($1, 'b@x.test', NULL, '{email,wallet_frozen}', '{email}', '{wallet_frozen}')`,
      [id(11)],
    );
    const { rows } = await db.query<{
      n: string[];
      i: string[];
      m: string[];
    }>(
      `SELECT _null_present AS n, _null_present_identity AS i, _null_present_money_core AS m FROM t_split.users WHERE id = $1`,
      [id(11)],
    );
    expect(rows[0]!.n).toEqual(["wallet_frozen"]);
    expect(rows[0]!.i).toEqual([]);
    expect(rows[0]!.m).toEqual(["wallet_frozen"]);
  });
});

const CONTRACTS = join(resolve(import.meta.dirname, ".."), "contracts/code");
const committed = (name: string) =>
  JSON.parse(readFileSync(join(CONTRACTS, `${name}.json`), "utf8")) as Contract;

function target(
  collection: string,
  schema = "identity",
): RuleTarget & { emitted: EmitResult } {
  const owner = committed(collection);
  return { schema, contract: owner, emitted: emitContract(owner, { schema }) };
}

describe("append-only write rules (terms_decisions, pdpa-consent)", () => {
  const targets = new Map([
    ["terms_decisions", target("terms_decisions")],
    ["pdpa-consent", target("pdpa-consent")],
  ]);

  beforeAll(async () => {
    await db.exec(`CREATE SCHEMA "identity";`);
    for (const { emitted } of targets.values()) {
      await db.exec(emitted.sql);
      await db.exec(emitted.triggers);
    }
    await db.exec(writeRules(targets));
    for (const role of [
      "app_rw",
      "bridge_rw",
      "erasure_orchestrator",
      "mirror_login",
    ]) {
      await db.exec(`CREATE ROLE "${role}";
GRANT USAGE ON SCHEMA identity TO "${role}";
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA identity TO "${role}";`);
    }
    await db.exec(`GRANT bridge_rw TO mirror_login;`);
    for (let n = 1; n <= 4; n += 1) {
      await db.query(
        `INSERT INTO identity.terms_decisions (id, version, decision) VALUES ($1, 'v1', 'accepted')`,
        [id(n)],
      );
    }
    await db.query(
      `INSERT INTO identity."pdpa-consent" (id, "consentId", method) VALUES ($1, 'c1', 'ACCOUNT_LINK'), ($2, 'c1', 'COOKIE_BANNER'), ($3, 'c2', 'ACCOUNT_LINK')`,
      [id(11), id(12), id(13)],
    );
  });

  it("emits no REVOKE unless roles are passed in", () => {
    expect(writeRules(targets)).not.toMatch(/REVOKE/);
    expect(writeRules(targets, { revokeFrom: ["app_ro"] })).toContain(
      `REVOKE UPDATE, DELETE ON "identity"."terms_decisions" FROM "app_ro";`,
    );
  });

  it("rejects UPDATE and DELETE on terms_decisions as app_rw", async () => {
    await as("app_rw", async () => {
      await expect(
        db.query(
          `UPDATE identity.terms_decisions SET version = 'v2' WHERE id = $1`,
          [id(1)],
        ),
      ).rejects.toThrow(/append-only/);
      await expect(
        db.query(`DELETE FROM identity.terms_decisions WHERE id = $1`, [id(1)]),
      ).rejects.toThrow(/append-only/);
    });
  });

  it("lets bridge_rw, and any member of it, UPDATE and DELETE", async () => {
    await as("bridge_rw", async () => {
      const updated = await db.query(
        `UPDATE identity.terms_decisions SET version = 'v2' WHERE id = $1`,
        [id(2)],
      );
      expect(updated.affectedRows).toBe(1);
      const deleted = await db.query(
        `DELETE FROM identity.terms_decisions WHERE id = $1`,
        [id(2)],
      );
      expect(deleted.affectedRows).toBe(1);
    });
    await as("mirror_login", async () => {
      const deleted = await db.query(
        `DELETE FROM identity.terms_decisions WHERE id = $1`,
        [id(3)],
      );
      expect(deleted.affectedRows).toBe(1);
    });
  });

  it("lets the erasure role DELETE only ACCOUNT_LINK consent rows", async () => {
    await as("erasure_orchestrator", async () => {
      const deleted = await db.query(
        `DELETE FROM identity."pdpa-consent" WHERE id = $1`,
        [id(11)],
      );
      expect(deleted.affectedRows).toBe(1);
      await expect(
        db.query(`DELETE FROM identity."pdpa-consent" WHERE id = $1`, [id(12)]),
      ).rejects.toThrow(/append-only/);
      await expect(
        db.query(
          `UPDATE identity."pdpa-consent" SET locale = 'th' WHERE id = $1`,
          [id(13)],
        ),
      ).rejects.toThrow(/append-only/);
    });
    await as("app_rw", async () => {
      await expect(
        db.query(`DELETE FROM identity."pdpa-consent" WHERE id = $1`, [id(13)]),
      ).rejects.toThrow(/append-only/);
    });
  });

  it("allows no updatedAt-only UPDATE by default, and exactly the listed columns when asked", async () => {
    await as("app_rw", async () => {
      await expect(
        db.query(
          `UPDATE identity."pdpa-consent" SET "updatedAt" = now() WHERE id = $1`,
          [id(13)],
        ),
      ).rejects.toThrow(/append-only/);
    });
    const allow = new Map([
      ["terms_decisions", target("terms_decisions", "identity_allow")],
      ["pdpa-consent", target("pdpa-consent", "identity_allow")],
    ]);
    await db.exec(`CREATE SCHEMA identity_allow;`);
    for (const { emitted } of allow.values()) {
      await db.exec(emitted.sql);
      await db.exec(emitted.triggers);
    }
    await db.exec(writeRules(allow, { pdpaUpdatableColumns: ["updatedAt"] }));
    await db.exec(`GRANT USAGE ON SCHEMA identity_allow TO app_rw;
GRANT SELECT, UPDATE ON ALL TABLES IN SCHEMA identity_allow TO app_rw;`);
    await db.query(
      `INSERT INTO identity_allow."pdpa-consent" (id, "consentId", method) VALUES ($1, 'c3', 'ACCOUNT_LINK')`,
      [id(13)],
    );
    await as("app_rw", async () => {
      const updated = await db.query(
        `UPDATE identity_allow."pdpa-consent" SET "updatedAt" = now() WHERE id = $1`,
        [id(13)],
      );
      expect(updated.affectedRows).toBe(1);
      await expect(
        db.query(
          `UPDATE identity_allow."pdpa-consent" SET "updatedAt" = now(), method = 'X' WHERE id = $1`,
          [id(13)],
        ),
      ).rejects.toThrow(/append-only/);
    });
  });

  it("ignores a pg_roles the caller shadows on its own search_path", async () => {
    await db.exec(`CREATE SCHEMA shadow AUTHORIZATION app_rw;`);
    await as("app_rw", async () => {
      await db.exec(`CREATE VIEW shadow.pg_roles AS
SELECT 'bridge_rw'::name AS rolname, r.oid FROM pg_catalog.pg_roles r WHERE r.rolname = current_user;
SET search_path = shadow, pg_catalog;`);
      try {
        await expect(
          db.query(
            `UPDATE identity.terms_decisions SET version = 'v9' WHERE id = $1`,
            [id(1)],
          ),
        ).rejects.toThrow(/append-only/);
      } finally {
        await db.exec("RESET search_path;");
      }
    });
  });

  it("grants no exemption through a role that does not exist, even to the superuser", async () => {
    await db.exec(`CREATE TABLE identity.scratch (id int PRIMARY KEY, v text);
INSERT INTO identity.scratch VALUES (1, 'a');`);
    await db.exec(
      appendOnlyTrigger({
        schema: "identity",
        table: "scratch",
        name: "scratch__append_only",
        label: "scratch",
        exemptRoles: ["no_such_role"],
      }),
    );
    await expect(
      db.query(`UPDATE identity.scratch SET v = 'b' WHERE id = 1`),
    ).rejects.toThrow(/append-only/);
  });

  it("applies a REVOKE for a role passed in", async () => {
    await db.exec(`CREATE ROLE app_ro;
GRANT USAGE ON SCHEMA identity TO app_ro;
GRANT SELECT, UPDATE ON identity.terms_decisions TO app_ro;`);
    const revoke = writeRules(targets, { revokeFrom: ["app_ro"] })
      .split("\n")
      .filter((line) => line.startsWith("REVOKE"))
      .join("\n");
    await db.exec(revoke);
    await as("app_ro", async () => {
      await expect(
        db.query(
          `UPDATE identity.terms_decisions SET version = 'v3' WHERE id = $1`,
          [id(4)],
        ),
      ).rejects.toThrow(/permission denied/);
    });
  });

  it("fails closed when a target collection is missing", () => {
    expect(() =>
      writeRules(
        new Map([["terms_decisions", targets.get("terms_decisions")!]]),
      ),
    ).toThrow(/WRITE_RULE_TARGET_MISSING pdpa-consent/);
  });
});

describe("immutable-prop trigger", () => {
  beforeAll(async () => {
    await db.exec(`CREATE SCHEMA t_immutable;
CREATE TABLE t_immutable.reject_me (id int PRIMARY KEY, a text, b text);
CREATE TABLE t_immutable.preserve_me (id int PRIMARY KEY, a text, b text);
INSERT INTO t_immutable.reject_me VALUES (1, 'old', 'x');
INSERT INTO t_immutable.preserve_me VALUES (1, 'old', 'x');
GRANT USAGE ON SCHEMA t_immutable TO app_rw;
GRANT SELECT, UPDATE ON ALL TABLES IN SCHEMA t_immutable TO app_rw;`);
    await db.exec(
      immutablePropTrigger({
        schema: "t_immutable",
        table: "reject_me",
        name: "reject_me__immutable",
        columns: ["a"],
        mode: "reject",
      }),
    );
    await db.exec(
      immutablePropTrigger({
        schema: "t_immutable",
        table: "preserve_me",
        name: "preserve_me__immutable",
        columns: ["a"],
        mode: "preserve",
      }),
    );
  });

  it("'reject' raises on a change to an immutable column, and allows the rest", async () => {
    await as("app_rw", async () => {
      await expect(
        db.query(`UPDATE t_immutable.reject_me SET a = 'new' WHERE id = 1`),
      ).rejects.toThrow(/immutable/);
      const other = await db.query(
        `UPDATE t_immutable.reject_me SET b = 'y' WHERE id = 1`,
      );
      expect(other.affectedRows).toBe(1);
    });
  });

  it("'preserve' keeps OLD while other columns still change", async () => {
    await as("app_rw", async () => {
      await db.query(
        `UPDATE t_immutable.preserve_me SET a = 'new', b = 'y' WHERE id = 1`,
      );
    });
    const { rows } = await db.query<{ a: string; b: string }>(
      `SELECT a, b FROM t_immutable.preserve_me WHERE id = 1`,
    );
    expect(rows[0]).toEqual({ a: "old", b: "y" });
  });

  it("pins its search_path, as the append-only trigger does", () => {
    expect(
      immutablePropTrigger({
        schema: "t_immutable",
        table: "reject_me",
        name: "n",
        columns: ["a"],
        mode: "reject",
      }),
    ).toContain("LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS");
  });

  it("requires a mode", () => {
    expect(() =>
      immutablePropTrigger({
        schema: "t_immutable",
        table: "reject_me",
        name: "n",
        columns: ["a"],
        mode: undefined as never,
      }),
    ).toThrow(/mode/);
  });
});

// Since PostgreSQL 16 a non-superuser with CREATEROLE that creates a role is
// granted it with ADMIN OPTION only (INHERIT FALSE, SET FALSE). pg_has_role's
// MEMBER counts that grant, yet the holder can neither use the role's
// privileges nor SET ROLE to it, so it must not inherit the role's exemption.

describe("role exemptions need the role's privileges, not bare membership", () => {
  beforeAll(async () => {
    await db.exec(`CREATE SCHEMA t_admin;
CREATE ROLE ops_admin CREATEROLE;
CREATE ROLE admin_only;
CREATE TABLE t_admin.ledger (id int PRIMARY KEY, method text, v text);
CREATE TABLE t_admin.props (id int PRIMARY KEY, a text, b text);
INSERT INTO t_admin.ledger VALUES (1, 'ACCOUNT_LINK', 'a'), (2, 'ACCOUNT_LINK', 'b');
INSERT INTO t_admin.props VALUES (1, 'old', 'x');
GRANT USAGE ON SCHEMA t_admin TO ops_admin, admin_only;
GRANT SELECT, UPDATE, DELETE ON ALL TABLES IN SCHEMA t_admin TO ops_admin, admin_only;`);
    await db.exec(
      appendOnlyTrigger({
        schema: "t_admin",
        table: "ledger",
        name: "ledger__append_only",
        label: "ledger",
        exemptRoles: ["bridge_admin"],
        erasure: {
          roles: ["erasure_admin"],
          column: "method",
          value: "ACCOUNT_LINK",
        },
      }),
    );
    await db.exec(
      immutablePropTrigger({
        schema: "t_admin",
        table: "props",
        name: "props__immutable",
        columns: ["a"],
        mode: "reject",
        exemptRoles: ["bridge_admin"],
      }),
    );
    await as("ops_admin", () =>
      db.exec(`CREATE ROLE bridge_admin; CREATE ROLE erasure_admin;`),
    );
    await db.exec(`GRANT bridge_admin, erasure_admin TO admin_only WITH INHERIT FALSE, SET FALSE;
GRANT USAGE ON SCHEMA t_admin TO bridge_admin, erasure_admin;
GRANT SELECT, UPDATE, DELETE ON ALL TABLES IN SCHEMA t_admin TO bridge_admin, erasure_admin;`);
  });

  it("holds an ADMIN OPTION-only grant that MEMBER counts and USAGE does not", async () => {
    const { rows } = await db.query<{ member: boolean; usage: boolean }>(
      `SELECT pg_has_role('ops_admin', 'bridge_admin', 'MEMBER') AS member, pg_has_role('ops_admin', 'bridge_admin', 'USAGE') AS usage`,
    );
    expect(rows[0]).toEqual({ member: true, usage: false });
  });

  it.each(["ops_admin", "admin_only"])(
    "still rejects UPDATE, DELETE and the erasure DELETE as %s",
    async (role) => {
      await as(role, async () => {
        await expect(
          db.query(`UPDATE t_admin.ledger SET v = 'x' WHERE id = 1`),
        ).rejects.toThrow(/append-only/);
        await expect(
          db.query(`DELETE FROM t_admin.ledger WHERE id = 1`),
        ).rejects.toThrow(/append-only/);
        await expect(
          db.query(`UPDATE t_admin.props SET a = 'new' WHERE id = 1`),
        ).rejects.toThrow(/immutable/);
      });
    },
  );

  it("still exempts the role itself after SET ROLE", async () => {
    await as("bridge_admin", async () => {
      const updated = await db.query(
        `UPDATE t_admin.ledger SET v = 'y' WHERE id = 2`,
      );
      expect(updated.affectedRows).toBe(1);
    });
    await as("erasure_admin", async () => {
      const deleted = await db.query(`DELETE FROM t_admin.ledger WHERE id = 2`);
      expect(deleted.affectedRows).toBe(1);
    });
  });
});
