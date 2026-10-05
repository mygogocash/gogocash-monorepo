// The two money-side tables plan §4 adds beside the mirrored collections
// (#3026). Neither mirrors a Mongo collection, so neither carries the
// metadata columns or a presence trigger.
//
// - identity.mycashback_link_owner: each user's distinct valid
//   mycashback_linked_ids, normalized to lowercase ObjectId hex, one owner per
//   id. It is deliberately stricter than Mongo's multikey unique and is the
//   only §4.1 exception, so it is generated only from a users contract that
//   resolves to identity and declares the array; anything else fails closed.
// - sync.money_conversion_anomalies: the I3 register of money doubles that are
//   not exact at their asset scale. It is id-only (§13): ids, bits and
//   decimals, never a user value. money_core.usermycashbacks__balance, the
//   plan's money.usermycashback_balances, is emitted by the emitter as a child
//   table and is not repeated here.

import type { Contract } from "../contract.ts";
import { DraftRuleError } from "./triggers.ts";

export const LINK_OWNER = {
  schema: "identity",
  table: "mycashback_link_owner",
} as const;

const LINKED_IDS = "mycashback_linked_ids";

/**
 * packages/money/src/scale.ts ResidueClass, mirrored without a dependency;
 * test/money-ddl.spec.ts fails if the two drift apart.
 */
export const RESIDUE_CLASSES = ["le_1e_7", "le_1e_6", "gt_1e_6"] as const;

const hexCheck = (column: string) => `CHECK (${column} ~ '^[0-9a-f]{24}$')`;

/** CREATE TABLE identity.mycashback_link_owner, or a fail-closed error. */
export function linkOwnerTable(
  users: { readonly schema: string; readonly contract: Contract } | undefined,
): string {
  if (users === undefined) {
    throw new DraftRuleError(
      "LINK_OWNER_SOURCE_MISSING",
      "users: no users contract",
    );
  }
  if (users.schema !== LINK_OWNER.schema) {
    throw new DraftRuleError(
      "LINK_OWNER_SOURCE_MISSING",
      `users resolves to ${users.schema}, not ${LINK_OWNER.schema}`,
    );
  }
  const declared = users.contract.paths.some(
    (path) => path.segments.length === 1 && path.segments[0] === LINKED_IDS,
  );
  if (!declared) {
    throw new DraftRuleError(
      "LINK_OWNER_SOURCE_MISSING",
      `users.${LINKED_IDS} is not declared`,
    );
  }
  return [
    `CREATE TABLE "${LINK_OWNER.schema}"."${LINK_OWNER.table}" (`,
    `  mycashback_id text COLLATE "C" PRIMARY KEY ${hexCheck("mycashback_id")},`,
    `  user_id text COLLATE "C" NOT NULL ${hexCheck("user_id")}`,
    ");",
  ].join("\n");
}

/**
 * The sync schema and the anomalies register. _id has no hex check because a
 * collection's _id may hold several types; shortest_decimal is text so -0 and
 * NaN survive; f8_bits is the IEEE 754 bit pattern as a signed bigint;
 * residue_class is NULL where scale.ts has none (NaN and the infinities).
 */
export function anomaliesRegister(): string {
  return [
    `CREATE SCHEMA IF NOT EXISTS "sync";`,
    "",
    `CREATE TABLE "sync"."money_conversion_anomalies" (`,
    "  collection text NOT NULL,",
    '  _id text COLLATE "C" NOT NULL,',
    "  path text NOT NULL,",
    "  f8_bits bigint,",
    "  shortest_decimal text,",
    "  proposed_minor numeric(78,0),",
    `  residue_class text CHECK (residue_class IN (${RESIDUE_CLASSES.map((name) => `'${name}'`).join(", ")})),`,
    "  PRIMARY KEY (collection, _id, path)",
    ");",
  ].join("\n");
}
