import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { afterAll, describe, expect, it } from "vitest";

import { main } from "../src/cli/generate-ddl.ts";
import { validateContract } from "../src/validate-contract.ts";
import { contract, OBJECT_ID, path, rawOnly } from "./fixtures.ts";

// The committed D1 draft (#3044 c): every code contract is valid, the draft is
// exactly what the generator writes, and all of it applies to PostgreSQL 18.

const ROOT = resolve(import.meta.dirname, "..");
const CONTRACTS = join(ROOT, "contracts/code");
const DRAFT = join(ROOT, "ddl/draft");

function run(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = main(argv, {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  });
  return { code, out, err };
}

describe("committed D1 draft", () => {
  // catalog.sql runs CREATE EXTENSION pg_trgm (the text index, plan §4).
  const db = new PGlite({ extensions: { pg_trgm } });
  afterAll(async () => {
    await db.close();
  });

  it("holds only valid code contracts", () => {
    const files = readdirSync(CONTRACTS).filter((name) =>
      name.endsWith(".json"),
    );
    expect(files.length).toBeGreaterThan(150);
    for (const file of files) {
      const result = validateContract(
        JSON.parse(readFileSync(join(CONTRACTS, file), "utf8")),
      );
      expect(result.ok, file).toBe(true);
    }
  });

  it("is exactly what generate:ddl writes", () => {
    const result = run(["--check"]);
    expect(result.err).toEqual([]);
    expect(result.code).toBe(0);
  });

  it("applies in full to PostgreSQL 18: the schema files, then sync.sql, write-rules.sql, admin-session.sql, w1-reads.sql and w1-public-reads.sql", async () => {
    const after = ["sync.sql", "write-rules.sql", "admin-session.sql", "w1-reads.sql", "w1-public-reads.sql"];
    const files = readdirSync(DRAFT)
      .filter((name) => name.endsWith(".sql") && !after.includes(name))
      .sort();
    expect(files.length).toBe(8);
    const ordered = [...files, ...after];
    expect(
      readdirSync(DRAFT)
        .filter((name) => name.endsWith(".sql"))
        .sort(),
    ).toEqual([...ordered].sort());
    expect(ordered).toHaveLength(13);
    for (const file of ordered) {
      await db.exec(readFileSync(join(DRAFT, file), "utf8"));
    }
    const tables = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog', 'information_schema', 'public')`,
    );
    expect(tables.rows[0]!.n).toBeGreaterThan(150);
  });

  it("starts every deferred line with a reason code", () => {
    const lines = readFileSync(join(DRAFT, "deferred-constraints.md"), "utf8")
      .split("\n")
      .filter((line) => line.startsWith("- "));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toMatch(/^- \[[a-z][a-z0-9-]*\] \S/);
  });
});

describe("generate:ddl CLI", () => {
  function workspace(domains: unknown) {
    const dir = mkdtempSync(join(tmpdir(), "generate-ddl-"));
    mkdirSync(join(dir, "contracts"));
    writeFileSync(join(dir, "domains.json"), JSON.stringify(domains));
    // Empty overlay: CLI tests use a contract subset, so the committed
    // disposition-overlay.json would be OVERLAY_STALE here.
    writeFileSync(
      join(dir, "disposition-overlay.json"),
      JSON.stringify({ version: 1, collections: {} }),
    );
    const write = (name: string, value: unknown) =>
      writeFileSync(
        join(dir, "contracts", `${name}.json`),
        JSON.stringify(value),
      );
    const args = (...extra: string[]) => [
      "--contracts",
      join(dir, "contracts"),
      "--domains",
      join(dir, "domains.json"),
      "--overlay",
      join(dir, "disposition-overlay.json"),
      "--out",
      join(dir, "draft"),
      ...extra,
    ];
    return {
      dir,
      write,
      args,
      cleanup: () => rmSync(dir, { recursive: true, force: true }),
    };
  }
  const DOMAINS = {
    version: 1,
    schemas: { identity: "W4", rewards: "W6" },
    modules: {
      user: "identity",
      "quest-provisional-score": "rewards",
      "legal-documents": "identity",
      pdpa: "identity",
    },
    collections: {},
  };
  // users carries the link owner's source path (plan §4), and the two
  // pre-hook collections carry the write rules (§4.2); without them the
  // generator fails closed.
  const users = () =>
    contract(
      "users",
      [
        OBJECT_ID,
        path(["email"], ["string"]),
        path(["mycashback_linked_ids"], ["array"]),
        path(["mycashback_linked_ids", "*"], ["mixed"]),
      ],
      [],
      {
        code_refs: [
          {
            file: "apps/api/src/user/schemas/user.schema.ts",
            symbol: "UserSchema",
            kind: "createForClass",
          },
        ],
      },
    );
  const writeRuleSources = (ws: {
    write: (name: string, value: unknown) => void;
  }) => {
    for (const name of ["terms_decisions", "pdpa-consent"]) {
      ws.write(
        name,
        JSON.parse(readFileSync(join(CONTRACTS, `${name}.json`), "utf8")),
      );
    }
  };

  it("writes one file per schema plus the deferred list, then --check is clean until an input changes", () => {
    const ws = workspace(DOMAINS);
    try {
      ws.write("users", users());
      writeRuleSources(ws);
      ws.write(
        "quest_conversion_score_operations",
        rawOnly(
          "quest_conversion_score_operations",
          "apps/api/src/quest-provisional-score/quest-provisional-score.operator-runtime.ts",
        ),
      );
      expect(run(ws.args()).code).toBe(0);
      expect(readdirSync(join(ws.dir, "draft")).sort()).toEqual([
        "admin-session.sql",
        "deferral-list.json",
        "deferred-constraints.md",
        "identity.sql",
        "rewards.sql",
        "sync.sql",
        "w1-public-reads.sql",
        "w1-reads.sql",
        "write-rules.sql",
      ]);
      expect(run(ws.args("--check")).code).toBe(0);

      const edited = users();
      edited.paths.push(path(["phone"], ["string"]));
      ws.write("users", edited);
      const stale = run(ws.args("--check"));
      expect(stale.code).toBe(1);
      expect(stale.err).toContain("ddl-draft: stale identity.sql");
    } finally {
      ws.cleanup();
    }
  });

  it("fails closed on an unmapped domain, an invalid contract and a stale override", () => {
    const ws = workspace({ ...DOMAINS, modules: {} });
    try {
      ws.write("users", users());
      expect(run(ws.args())).toMatchObject({
        code: 2,
        err: ["ddl-draft: DOMAIN_UNMAPPED users"],
      });

      const bad = workspace(DOMAINS);
      try {
        bad.write("users", { ...users(), relation: "v9" });
        const result = run(bad.args());
        expect(result.code).toBe(2);
        expect(result.err[0]).toMatch(
          /^ddl-draft: CONTRACT_INVALID users\.json /,
        );
      } finally {
        bad.cleanup();
      }

      const stale = workspace({
        ...DOMAINS,
        collections: { gone: "identity" },
      });
      try {
        stale.write("users", users());
        expect(run(stale.args()).err[0]).toMatch(
          /DOMAINS_INVALID override for no contract: gone/,
        );
      } finally {
        stale.cleanup();
      }
    } finally {
      ws.cleanup();
    }
  });

  it("emits per-group metadata on a split table, and refuses a split naming no field", () => {
    const ws = workspace({
      ...DOMAINS,
      schemas: { ...DOMAINS.schemas, money_core: "W7" },
      splits: { users: { money_core: ["email"] } },
    });
    try {
      ws.write("users", users());
      writeRuleSources(ws);
      expect(run(ws.args()).code).toBe(0);
      const sql = readFileSync(join(ws.dir, "draft", "identity.sql"), "utf8");
      expect(sql).toContain(`_null_present_identity text[] NOT NULL DEFAULT '{}'`);
      expect(sql).toContain(`_src_ts_identity bigint`);
      expect(sql).toContain(`_row_hash_identity bytea`);
      expect(sql).toContain(
        `_null_present_money_core text[] NOT NULL DEFAULT '{}'`,
      );
      expect(sql).toContain(`_src_ts_money_core bigint`);
      expect(sql).toContain(`_row_hash_money_core bytea`);
      expect(
        readFileSync(join(ws.dir, "draft", "deferred-constraints.md"), "utf8"),
      ).not.toMatch(/\[split-table\]/);
    } finally {
      ws.cleanup();
    }
    const stale = workspace({
      ...DOMAINS,
      schemas: { ...DOMAINS.schemas, money_core: "W7" },
      splits: { users: { money_core: ["no_such_field"] } },
    });
    try {
      stale.write("users", users());
      writeRuleSources(stale);
      const result = run(stale.args());
      expect(result.code).toBe(2);
      expect(result.err[0]).toMatch(
        /DOMAINS_INVALID split users names no top-level field no_such_field/,
      );
    } finally {
      stale.cleanup();
    }
  });

  it("rejects unknown arguments", () => {
    expect(run(["--write-everywhere"]).code).toBe(2);
  });
});
