import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import type { Contract, ContractPath } from "../src/contract.ts";
import {
  deferralDocument,
  RECIPES,
  type DeferralEntry,
} from "../src/ddl/deferral.ts";
import { emitContract } from "../src/ddl/emit.ts";
import { contract, index, OBJECT_ID, path } from "./fixtures.ts";

// The §4.1 deferral list (#3026): every constraint the draft leaves to the
// flip, grouped schema -> table -> recipe -> column identifiers, value-free.

const constraint = (kind: string): ContractPath["constraints"][number] => ({
  kind,
  mongo_enforced: "no",
  ref: "synthetic",
});
const constrained = (
  segments: string[],
  types: ContractPath["declared_types"],
  kinds: string[],
  overrides: Partial<ContractPath> = {},
) =>
  path(segments, types, { constraints: kinds.map(constraint), ...overrides });

const MONEY = { scale: 2, scale_kind: "fixed" } as const;

function orders(): Contract {
  return contract(
    "orders",
    [
      OBJECT_ID,
      constrained(["status"], ["string"], ["enum", "required"]),
      constrained(["amount"], ["double"], ["min", "max"]),
      constrained(["code"], ["string"], ["match"]),
      constrained(["createdAt"], ["date"], ["immutable"]),
      constrained(["note"], ["string"], ["default-null"]),
      constrained(["owner_id"], ["objectId"], ["ref:Owner"]),
      constrained(["ghost_id"], ["objectId"], ["ref:Ghost"]),
      constrained(["expires"], ["date"], ["ttl"]),
      path(["userId"], ["string"]),
      constrained(["userid"], ["string"], ["required"]),
      constrained(["n"], ["double", "int"], ["immutable"]),
      path(["meta"], ["object"]),
      constrained(["meta", "kind"], ["string"], ["enum"]),
      constrained(["profile"], ["mixed"], ["required"]),
      constrained(["lines"], ["array"], ["required"]),
      constrained(["lines", "*", "amount"], ["double"], ["required"], {
        money: MONEY,
      }),
      constrained(["tags"], ["string"], ["unique"]),
    ],
    [
      index("code_1", [["code", 1]], { unique: true }),
      index("meta_1", [["meta", 1]], { unique: true }),
      index("status_live", [["status", 1]], { unique: true, source: "live" }),
      index("lines_amount", [["lines.amount", 1]], { unique: true }),
    ],
  );
}

function owners(): Contract {
  return contract("owners", [OBJECT_ID], [], {
    code_refs: [
      {
        file: "apps/api/src/owner/schemas/owner.schema.ts",
        symbol: "OwnerSchema",
        kind: "createForClass",
      },
    ],
  });
}

const source = (schema: string, owner: Contract) => ({
  schema,
  contract: owner,
  emitted: emitContract(owner, { schema }),
});

describe("§4.1 deferral list", () => {
  it("groups every constraint kind by schema, table and recipe, value-free", () => {
    const doc = deferralDocument([
      source("spend", orders()),
      source("identity", owners()),
    ]);
    expect(doc.schemas).toEqual({
      spend: {
        orders: {
          required: [
            "status",
            { path: "userid", column: "userid__2" },
            { path: "profile", column: "profile_ejson", location: "fidelity" },
            { path: "lines", column: "lines_state", location: "state" },
          ],
          enum: [
            "status",
            { path: "meta.kind", column: "meta_ejson", location: "fidelity" },
          ],
          min: ["amount"],
          max: ["amount"],
          match: ["code"],
          ref: [
            {
              path: "owner_id",
              column: "owner_id",
              model: "Owner",
              target: "identity.owners",
            },
            {
              path: "ghost_id",
              column: "ghost_id",
              model: "Ghost",
              target: null,
            },
          ],
          "default-null": ["note"],
          immutable: [
            "createdAt",
            { path: "n", column: "n", columns: ["n__t", "n"] },
          ],
          ttl: ["expires"],
          "unique-not-live": [
            { index: "code_1", columns: ["code"] },
            { index: "meta_1", columns: ["meta_ejson"], location: "fidelity" },
          ],
        },
        orders__lines: {
          required: [{ path: "lines.*.amount", column: "amount" }],
        },
      },
    });
    expect(Object.keys(doc.recipes)).toEqual([...RECIPES]);
    for (const recipe of Object.values(doc.recipes)) {
      expect(recipe.steps.length).toBeGreaterThan(0);
      expect(recipe.precondition).not.toBe("");
    }
  });

  it("checks a required array kept in a child table through its <f>_state", () => {
    // A missing array is <f>_state = 'missing', never NULL, so IS NOT NULL and
    // SET NOT NULL would hold for an absent array. Mongoose 9's required
    // accepts an empty array, so 'empty' and 'value' satisfy it.
    const { required } = deferralDocument([source("spend", orders())]).recipes;
    expect(required.state_steps).toEqual([
      "ADD CONSTRAINT <c> CHECK (<column> IS NOT NULL AND <column> IN ('empty', 'value')) NOT VALID",
      "VALIDATE CONSTRAINT <c>",
    ]);
    expect(required.state_steps!.join("\n")).not.toMatch(/SET NOT NULL/);
  });

  it.each(["enum", "min", "immutable", "ttl"])(
    "fails closed on %s for an array kept in a child table",
    (kind) => {
      const odd = contract("odd", [
        OBJECT_ID,
        constrained(["lines"], ["array"], [kind]),
        path(["lines", "*", "amount"], ["double"], { money: MONEY }),
      ]);
      expect(() => deferralDocument([source("spend", odd)])).toThrow(
        new RegExp(
          `DEFERRAL_UNMAPPED odd lines ${kind}: no recipe for <f>_state`,
        ),
      );
    },
  );

  it("fails closed on a constraint kind it has no recipe for", () => {
    const odd = contract("odd", [
      OBJECT_ID,
      constrained(["x"], ["string"], ["required"]),
    ]);
    odd.paths[1]!.constraints[0]!.kind = "lowercase";
    expect(() => deferralDocument([source("spend", odd)])).toThrow(
      /DEFERRAL_UNMAPPED odd x lowercase/,
    );
  });
});

// The committed list against the committed deferred-constraints.md: every
// [constraint] and [unique-not-live] line maps to exactly one entry, and the
// list holds nothing else.

const ROOT = resolve(import.meta.dirname, "..");
const DRAFT = join(ROOT, "ddl/draft");
const CONTRACTS = join(ROOT, "contracts/code");

type Committed = {
  [key: string]: unknown;
  schemas: Record<string, Record<string, Record<string, DeferralEntry[]>>>;
};

describe("committed deferral-list.json", () => {
  const list = JSON.parse(
    readFileSync(join(DRAFT, "deferral-list.json"), "utf8"),
  ) as Committed;
  const tablesOf = new Map<string, string[]>();
  for (const file of readdirSync(CONTRACTS).filter((name) =>
    name.endsWith(".json"),
  )) {
    const owner = JSON.parse(
      readFileSync(join(CONTRACTS, file), "utf8"),
    ) as Contract;
    const { relations, layout } = emitContract(owner, { schema: "x" });
    const tables = relations.filter((name) =>
      layout.some((entry) => entry.table === name),
    );
    tablesOf.set(owner.namespace.collection, tables);
  }

  it("maps every [constraint] and [unique-not-live] line to exactly one entry", () => {
    const lines = readFileSync(
      join(DRAFT, "deferred-constraints.md"),
      "utf8",
    ).split("\n");
    let schema = "";
    let collection = "";
    let mapped = 0;
    for (const line of lines) {
      if (line.startsWith("## ")) schema = line.slice(3);
      else if (line.startsWith("### ")) collection = line.slice(4);
      const constraintLine = /^- \[constraint\] (\S+) (\S+): /.exec(line);
      const uniqueLine = /^- \[unique-not-live\] unique (\S+): /.exec(line);
      if (constraintLine === null && uniqueLine === null) continue;
      const matches = (tablesOf.get(collection) ?? []).flatMap((table) => {
        const recipes = list.schemas[schema]?.[table] ?? {};
        if (uniqueLine !== null) {
          return (recipes["unique-not-live"] ?? []).filter(
            (entry) =>
              typeof entry !== "string" && entry.index === uniqueLine[1],
          );
        }
        const [, kind, at] = constraintLine!;
        const model = kind!.startsWith("ref:") ? kind!.slice(4) : undefined;
        const recipe = model === undefined ? kind! : "ref";
        return (recipes[recipe] ?? []).filter((entry) =>
          typeof entry === "string"
            ? entry === at
            : entry.path === at &&
              (model === undefined || entry.model === model),
        );
      });
      expect(matches, `${schema} ${collection}: ${line}`).toHaveLength(1);
      mapped += 1;
    }
    const total = Object.values(list.schemas)
      .flatMap((tables) => Object.values(tables))
      .flatMap((recipes) => Object.values(recipes))
      .reduce((sum, entries) => sum + entries.length, 0);
    // 185 code-declared uniques: two nested-key uniques reach [unique-not-live]
    // since #3026 maps nested keys; +2 from #3131 rejection-reason note maps.
    // Constraint lines include #3106 terms_*, #3131 note-map fields, and
    // #3133 partner_order_notices / test_order_logs.
    expect(mapped).toBe(2415 + 185);
    expect(total).toBe(mapped);
  });

  it("is smaller than deferred-constraints.md and holds no value-bearing keys", () => {
    const size = statSync(join(DRAFT, "deferral-list.json")).size;
    expect(size).toBeLessThan(
      statSync(join(DRAFT, "deferred-constraints.md")).size,
    );
    expect(Object.keys(list).sort()).toEqual([
      "about",
      "format",
      "recipes",
      "schemas",
      "version",
    ]);
    const entryKeys = new Set<string>();
    for (const tables of Object.values(list.schemas)) {
      for (const recipes of Object.values(tables)) {
        for (const [recipe, entries] of Object.entries(recipes)) {
          expect(RECIPES).toContain(recipe);
          for (const entry of entries) {
            if (typeof entry === "string") continue;
            for (const key of Object.keys(entry)) entryKeys.add(key);
          }
        }
      }
    }
    for (const key of entryKeys) {
      expect([
        "path",
        "column",
        "columns",
        "location",
        "model",
        "target",
        "index",
      ]).toContain(key);
    }
  });
});
