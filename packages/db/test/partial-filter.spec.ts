import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import type { Contract } from "../src/contract.ts";
import { translateIndexFilter } from "../src/ddl/emit.ts";
import {
  translatePartialFilter,
  UnsupportedFilterError,
  type FilterColumn,
} from "../src/ddl/partial-filter.ts";
import { contract, OBJECT_ID, path } from "./fixtures.ts";

// The partialFilterExpression translator (plan §4 index rules, #3026): every
// operator and path shape the code base uses, table-driven, plus a sweep that
// runs every committed code-contract filter through the emitter's own column
// resolution, so a new operator or path shape fails here instead of hiding
// behind an earlier deferral.

const COLUMNS: Record<string, FilterColumn> = {
  tx_hash: {
    column: `"tx_hash"`,
    presenceName: "tx_hash",
    typeTag: null,
    kind: "scalar",
    bsonTypes: ["string"],
  },
  tagged_hash: {
    column: `"tagged_hash"`,
    presenceName: "tagged_hash",
    typeTag: `"tagged_hash__t"`,
    kind: "tagged",
    bsonTypes: ["string", "objectId"],
  },
  offer_id: {
    column: `"offer_id"`,
    presenceName: "offer_id",
    typeTag: `"offer_id__t"`,
    kind: "tagged",
    bsonTypes: ["double", "int"],
  },
  status: {
    column: `"status"`,
    presenceName: "status",
    typeTag: null,
    kind: "scalar",
    bsonTypes: ["string"],
  },
  verified: {
    column: `"verified"`,
    presenceName: "verified",
    typeTag: null,
    kind: "scalar",
    bsonTypes: ["bool"],
  },
  mycashback_linked_ids: {
    column: `"mycashback_linked_ids"`,
    presenceName: "mycashback_linked_ids",
    typeTag: null,
    kind: "array",
    state: `"mycashback_linked_ids_state"`,
    bsonTypes: ["array"],
  },
  maybe_array: {
    column: `"maybe_array"`,
    presenceName: "maybe_array",
    typeTag: null,
    kind: "array",
    state: `"maybe_array_state"`,
    bsonTypes: ["array", "string"],
  },
  profile: {
    column: `"profile"`,
    presenceName: "profile",
    typeTag: null,
    kind: "structured",
    state: `"profile_state"`,
    bsonTypes: ["object"],
  },
  // Tagged paths whose value column is text: strings beside numbers or bools.
  rank: {
    column: `"rank"`,
    presenceName: "rank",
    typeTag: `"rank__t"`,
    kind: "tagged",
    bsonTypes: ["int", "string"],
  },
  flag: {
    column: `"flag"`,
    presenceName: "flag",
    typeTag: `"flag__t"`,
    kind: "tagged",
    bsonTypes: ["bool", "string"],
  },
  // A tagged money string: the original sits in the text column <f>_text.
  amount: {
    column: `"amount_text"`,
    presenceName: "amount",
    typeTag: `"amount__t"`,
    kind: "tagged",
    bsonTypes: ["string", "double"],
  },
};

/** Resolves a field the way the emitter does: a dotted path is never a column. */
function columnFor(field: string): FilterColumn {
  if (field.includes(".")) {
    throw new UnsupportedFilterError(
      field,
      "nested-filter",
      "nested filter path",
    );
  }
  const found = COLUMNS[field];
  if (found === undefined) {
    throw new UnsupportedFilterError(field, "undeclared-field");
  }
  return found;
}

function outcome(filter: Record<string, unknown>): string {
  try {
    return translatePartialFilter(filter, columnFor);
  } catch (error) {
    if (!(error instanceof UnsupportedFilterError)) throw error;
    return `throws ${error.code} ${error.operator}`;
  }
}

const PRESENT = `("tx_hash" IS NOT NULL OR 'tx_hash' = ANY(_null_present))`;

describe("partialFilterExpression translator", () => {
  it.each([
    [
      "$exists, $type string and $gt '' on a single-type column",
      { tx_hash: { $exists: true, $type: "string", $gt: "" } },
      `${PRESENT} AND "tx_hash" IS NOT NULL AND "tx_hash" > ''`,
    ],
    [
      "$exists, $type string and $gt '' on a tagged column",
      { tagged_hash: { $exists: true, $type: "string", $gt: "" } },
      `("tagged_hash" IS NOT NULL OR 'tagged_hash' = ANY(_null_present)) AND "tagged_hash__t" IN (2) AND "tagged_hash" > ''`,
    ],
    [
      "$type number through the tag",
      { offer_id: { $type: "number" } },
      `"offer_id__t" IN (1, 16, 18, 19)`,
    ],
    [
      "$in",
      { status: { $in: ["queued", "running"] } },
      `"status" IN ('queued', 'running')`,
    ],
    ["string equality", { status: "draft" }, `"status" = 'draft'`],
    ["boolean false equality", { verified: false }, `"verified" = false`],
    [
      "compound equality",
      { verified: true, status: "pending" },
      `"verified" = true AND "status" = 'pending'`,
    ],
    [
      "'<array>.0' $exists on an array-only column",
      { "mycashback_linked_ids.0": { $exists: true } },
      `"mycashback_linked_ids_state" = 'value'`,
    ],
  ])("translates %s", (_label, filter, expected) => {
    expect(outcome(filter)).toBe(expected);
  });

  it.each([
    ["'.0' on an object column", { "profile.0": { $exists: true } }],
    [
      "'.0' on a path that may also hold a string",
      { "maybe_array.0": { $exists: true } },
    ],
    ["'.0' on a scalar column", { "status.0": { $exists: true } }],
    ["'.0' on an undeclared field", { "nothing.0": { $exists: true } }],
    [
      "'.0' with $exists false",
      { "mycashback_linked_ids.0": { $exists: false } },
    ],
    ["'.0' with equality", { "mycashback_linked_ids.0": "x" }],
    ["'.0' with $type", { "mycashback_linked_ids.0": { $type: "string" } }],
    ["'.1' $exists", { "mycashback_linked_ids.1": { $exists: true } }],
    ["a nested key", { "profile.name": { $exists: true } }],
  ])("throws nested-filter for %s", (_label, filter) => {
    expect(outcome(filter)).toMatch(/^throws nested-filter /);
  });

  it("keeps $ne and $regex unsupported", () => {
    expect(outcome({ status: { $ne: "consumed" } })).toBe(
      "throws partial-filter $ne",
    );
    expect(outcome({ status: { $regex: "^a" } })).toBe(
      "throws partial-filter $regex",
    );
  });

  it("still refuses a string comparison on a tagged column without a $type", () => {
    expect(outcome({ tagged_hash: { $gt: "" } })).toBe(
      "throws filter-type-mismatch string",
    );
  });

  // A $type narrows the types a literal must fit, but never the value
  // column's storage: a tagged column is numeric only when every type it holds
  // is numeric, and text otherwise, so a number or bool literal there throws.
  it.each([
    [
      "$type number, $gte on a string and int column",
      { rank: { $type: "number", $gte: 5 } },
      "number",
    ],
    [
      "$type number, $in on a string and int column",
      { rank: { $type: "number", $in: [1, 2] } },
      "number",
    ],
    [
      "$type bool, $eq on a string and bool column",
      { flag: { $type: "bool", $eq: true } },
      "boolean",
    ],
    [
      "$type number, $gt on a tagged money string",
      { amount: { $type: "number", $gt: 5 } },
      "number",
    ],
    [
      "$type number, $in on a tagged money string",
      { amount: { $type: "number", $in: [1, 2] } },
      "number",
    ],
  ])("throws filter-type-mismatch for %s", (_label, filter, literal) => {
    expect(outcome(filter)).toBe(`throws filter-type-mismatch ${literal}`);
  });

  it("narrows a string literal on a text column and a number on a numeric one", () => {
    expect(outcome({ rank: { $type: "string", $gt: "" } })).toBe(
      `"rank__t" IN (2) AND "rank" > ''`,
    );
    expect(outcome({ amount: { $type: "string", $gt: "" } })).toBe(
      `"amount__t" IN (2) AND "amount_text" > ''`,
    );
    expect(outcome({ offer_id: { $type: "int", $gte: 5 } })).toBe(
      `"offer_id__t" IN (16) AND "offer_id" >= 5`,
    );
  });

  it("defers a number literal on a text-backed tagged column through the emitter", () => {
    const probe = contract("probe", [
      OBJECT_ID,
      path(["rank"], ["int", "string"]),
      path(["amt"], ["string", "double"], {
        money: { scale: 2, scale_kind: "fixed" },
      }),
    ]);
    for (const field of ["rank", "amt"]) {
      expect(() =>
        translateIndexFilter(probe, { [field]: { $type: "number", $gte: 5 } }),
      ).toThrow(/a literal of a type the column does not hold/);
    }
  });

  it("translates '<array>.0' through the emitter's column resolution", () => {
    const users = contract("users", [
      OBJECT_ID,
      path(["mycashback_linked_ids"], ["array"]),
      path(["mycashback_linked_ids", "*"], ["mixed"]),
      path(["tags"], ["array", "string"]),
    ]);
    expect(
      translateIndexFilter(users, {
        "mycashback_linked_ids.0": { $exists: true },
      }),
    ).toBe(`"mycashback_linked_ids_state" = 'value'`);
    expect(() =>
      translateIndexFilter(users, { "tags.0": { $exists: true } }),
    ).toThrow(UnsupportedFilterError);
  });
});

// Every committed code-contract index with a partialFilterExpression, run
// through the emitter's column resolution directly (emitIndex would hide most
// of them behind [unique-not-live] or [multikey] before translating).

const CONTRACTS = join(resolve(import.meta.dirname, ".."), "contracts/code");

function committedFilters(): {
  label: string;
  contract: Contract;
  filter: Record<string, unknown>;
}[] {
  return readdirSync(CONTRACTS)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .flatMap((file) => {
      const value = JSON.parse(
        readFileSync(join(CONTRACTS, file), "utf8"),
      ) as Contract;
      return value.indexes
        .filter((index) => index.partialFilterExpression !== undefined)
        .map((index) => ({
          label: `${value.namespace.collection}.${index.name}`,
          contract: value,
          filter: index.partialFilterExpression!,
        }));
    });
}

/** The operators, literal kinds and path shapes a filter uses. */
function vocabulary(filter: Record<string, unknown>, into: Set<string>): void {
  for (const [field, condition] of Object.entries(filter)) {
    if (field === "$and" && Array.isArray(condition)) {
      for (const sub of condition) {
        vocabulary(sub as Record<string, unknown>, into);
      }
      into.add("$and");
      continue;
    }
    if (field.includes(".")) {
      into.add(/^[^.]+\.0$/.test(field) ? "path <f>.0" : "path nested");
    }
    if (
      condition === null ||
      typeof condition !== "object" ||
      Array.isArray(condition)
    ) {
      into.add(`equality ${typeof condition}`);
      continue;
    }
    for (const [operator, value] of Object.entries(condition)) {
      into.add(
        operator === "$type"
          ? `$type ${String(value)}`
          : operator === "$in"
            ? `$in ${[...new Set((value as unknown[]).map((item) => typeof item))].join(",")}`
            : `${operator} ${typeof value}`,
      );
    }
  }
}

describe("every committed partial filter", () => {
  const filters = committedFilters();

  it("translates through the emitter except an exact, pinned list", () => {
    const failures: Record<string, string> = {};
    let translated = 0;
    for (const { label, contract: owner, filter } of filters) {
      try {
        const sql = translateIndexFilter(owner, filter);
        expect(sql, label).not.toBe("");
        translated += 1;
      } catch (error) {
        if (!(error instanceof UnsupportedFilterError)) throw error;
        failures[label] = `${error.code} ${error.operator}`;
      }
    }
    // $type on a Mixed path translates through the derived jsonb (#3026).
    // Raw-only quest_conversion_score_operations indexes land with no paths,
    // so the reconcile partial filter stays undeclared-field until D0 shapes.
    expect(failures).toEqual({
      "mycashbackclaimotps.uniq_live_mycashback_claim_contact":
        "partial-filter $ne",
      "policy_media_cleanup.request_key_1_payload_hash_1_attempt_token_1_reason_1_asset.object_key_1":
        "nested-filter asset.object_key",
      "policy_media_write_commands.planned_asset_owner_1_attempt_1_object_1":
        "nested-filter planned_assets.asset.object_key",
      "quest_conversion_score_operations.uniq_quest_authoritative_reconciliation_cycle":
        "undeclared-field action",
      "withdraws.uniq_withdraw_solana_attempt_signature":
        "nested-filter solana_attempts.signature",
    });
    expect(translated).toBe(60);
    expect(filters).toHaveLength(65);
  });

  it("uses only the operators, literals and path shapes pinned here", () => {
    const seen = new Set<string>();
    for (const { filter } of filters) vocabulary(filter, seen);
    expect([...seen].sort()).toEqual([
      "$exists boolean",
      "$gt string",
      "$in string",
      "$ne string",
      "$type date",
      "$type number",
      "$type objectId",
      "$type string",
      "equality boolean",
      "equality string",
      "path <f>.0",
      "path nested",
    ]);
  });

  it("translates the users mycashback link filter to the array state", () => {
    const { contract: users, filter } = filters.find(
      ({ label }) => label === "users.uniq_user_mycashback_linked_id",
    )!;
    expect(translateIndexFilter(users, filter)).toBe(
      `"mycashback_linked_ids_state" = 'value'`,
    );
  });
});
