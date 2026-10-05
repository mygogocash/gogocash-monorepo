// The §4.1 deferral list (#3026): every constraint the draft leaves to the
// flip, as ddl/draft/deferral-list.json, grouped schema -> table -> recipe ->
// column identifiers. It holds names and recipes only, never a value: enum
// members, bounds and patterns come from code at the flip.
//
// It mirrors deferred-constraints.md exactly: one entry per [constraint] line
// (every path constraint but `unique`) and per [unique-not-live] line, so the
// two cannot drift (test/deferral-list.spec.ts). A constraint kind with no
// recipe, or a path with no column, fails closed, as does a kind with no
// <f>_state recipe on an array kept in a child table.

import type { Contract } from "../contract.ts";
import type { ColumnLayout, EmitResult } from "./emit.ts";
import { DraftRuleError } from "./triggers.ts";

export const RECIPES = [
  "required",
  "enum",
  "min",
  "max",
  "match",
  "ref",
  "default-null",
  "immutable",
  "ttl",
  "unique-not-live",
] as const;

export type Recipe = (typeof RECIPES)[number];

/**
 * A bare string is a column whose name is also its Mongo path. An object names
 * the path; `location: "fidelity"` means the path's value lives in a json or
 * jsonb column, so its column is the fidelity column, and `location: "state"`
 * means the path is an array kept in a child table, so its column is the
 * parent's <f>_state and the recipe's state_steps apply.
 */
export type DeferralEntry =
  | string
  | {
      readonly path?: string;
      readonly column?: string;
      readonly columns?: readonly string[];
      readonly location?: "fidelity" | "state";
      readonly model?: string;
      readonly target?: string | null;
      readonly index?: string;
    };

export interface DeferralSource {
  readonly schema: string;
  readonly contract: Contract;
  readonly emitted: Pick<EmitResult, "relations" | "layout" | "uniqueNotLive">;
}

export interface DeferralDocument {
  readonly version: 1;
  readonly about: string;
  readonly format: string;
  readonly recipes: Readonly<
    Record<
      Recipe,
      {
        readonly steps: string[];
        /** Replaces steps for an entry whose location is "state". */
        readonly state_steps?: string[];
        readonly precondition: string;
      }
    >
  >;
  readonly schemas: Record<
    string,
    Record<string, Partial<Record<Recipe, DeferralEntry[]>>>
  >;
}

const CHECK_RECIPE = {
  steps: [
    "ADD CONSTRAINT <c> CHECK (<predicate>) NOT VALID",
    "VALIDATE CONSTRAINT <c>",
  ],
  precondition:
    "The allowed values, bounds or pattern come from code at the flip; none is stored here.",
};

const RECIPE_TEXT: DeferralDocument["recipes"] = {
  required: {
    steps: [
      "ADD CONSTRAINT <c> CHECK (<column> IS NOT NULL) NOT VALID",
      "VALIDATE CONSTRAINT <c>",
      "ALTER COLUMN <column> SET NOT NULL",
      "DROP CONSTRAINT <c>",
    ],
    // A missing array is 'missing', not NULL, and Mongoose's required accepts
    // an empty array, so the state CHECK stays and no SET NOT NULL follows.
    state_steps: [
      "ADD CONSTRAINT <c> CHECK (<column> IS NOT NULL AND <column> IN ('empty', 'value')) NOT VALID",
      "VALIDATE CONSTRAINT <c>",
    ],
    precondition:
      "The census and every owning writer guarantee presence (§4.1).",
  },
  enum: CHECK_RECIPE,
  min: CHECK_RECIPE,
  max: CHECK_RECIPE,
  match: CHECK_RECIPE,
  ref: {
    steps: [
      "ADD CONSTRAINT <c> FOREIGN KEY (<column>) REFERENCES <target> NOT VALID",
      "VALIDATE CONSTRAINT <c> only when D0 finds 0 orphans; otherwise it stays NOT VALID",
    ],
    precondition:
      "Never ON DELETE CASCADE or SET NULL: orphans are data (§4.1). target is the table of the model's createForClass <Model>Schema, or null when no single contract declares it.",
  },
  "default-null": {
    steps: [
      "None in the database: the packages/data-model encoder writes the null and lists the field in _null_present",
    ],
    precondition: "No column DEFAULT, ever (§4.1).",
  },
  immutable: {
    steps: [
      "immutablePropTrigger(columns, mode) from packages/db/src/ddl/triggers.ts",
    ],
    precondition:
      "The mode (reject, or preserve as Mongoose does) is an open decision; nothing is emitted until it is made.",
  },
  ttl: {
    steps: [
      "The [ttl] purge on _ttl_expires_at, enabled in the flip's Gate-2 step with a canary (§4)",
    ],
    precondition: "Never while Mongo owns the table.",
  },
  "unique-not-live": {
    steps: [
      "CREATE UNIQUE INDEX ... NULLS NOT DISTINCT, as the emitter does for a live unique",
    ],
    precondition:
      "Enforced once #3033 and D0 confirm the unique is live (§4.1).",
  },
};

interface Flat {
  readonly schema: string;
  readonly table: string;
  readonly recipe: Recipe;
  readonly entry: DeferralEntry;
}

/** Path-constraint kinds with a recipe of their own (ref:<Model> is "ref"). */
const isRecipe = (kind: string): kind is Recipe =>
  (RECIPES as readonly string[]).includes(kind) &&
  kind !== "ref" &&
  kind !== "unique-not-live";

/**
 * Recipes that hold for an array kept in a child table: required has
 * state_steps, and default-null has no database step at all.
 */
const STATE_RECIPES: ReadonlySet<Recipe> = new Set([
  "required",
  "default-null",
]);

/** The table, column and location a contract path lives in. */
function locate(
  layout: readonly ColumnLayout[],
  at: string,
): {
  table: string;
  column: string;
  columns: readonly string[];
  fidelity: boolean;
  /** The column is the parent's <f>_state of an array kept in a child table. */
  state: boolean;
} | null {
  const exact = layout.find((entry) => entry.mongoPath === at);
  const holder =
    exact ??
    layout
      .filter(
        (entry) =>
          entry.fidelity !== null && at.startsWith(`${entry.mongoPath}.`),
      )
      .sort((a, b) => b.mongoPath.length - a.mongoPath.length)[0];
  if (holder === undefined) return null;
  return holder.fidelity !== null
    ? {
        table: holder.table,
        column: holder.fidelity,
        columns: holder.columns,
        fidelity: true,
        state: false,
      }
    : {
        table: holder.table,
        column: holder.column,
        columns: holder.columns,
        fidelity: false,
        state: holder.state !== null && holder.column === holder.state,
      };
}

function entryFor(
  at: string,
  where: NonNullable<ReturnType<typeof locate>>,
  recipe: Recipe,
  extra: { model?: string; target?: string | null } = {},
): DeferralEntry {
  const columns =
    recipe === "immutable" && where.columns.length > 1
      ? { columns: where.columns }
      : {};
  if (
    !where.fidelity &&
    !where.state &&
    at === where.column &&
    columns.columns === undefined &&
    recipe !== "ref"
  ) {
    return where.column;
  }
  return {
    path: at,
    column: where.column,
    ...columns,
    ...(where.fidelity ? { location: "fidelity" as const } : {}),
    ...(where.state ? { location: "state" as const } : {}),
    ...extra,
  };
}

/** createForClass symbol (UserSchema) to its table, when exactly one declares it. */
function modelTargets(
  sources: readonly DeferralSource[],
): Map<string, string | null> {
  const targets = new Map<string, string | null>();
  for (const { schema, contract, emitted } of sources) {
    const table = emitted.relations[0];
    if (table === undefined) continue;
    const found = `${schema}.${table}`;
    for (const ref of contract.code_refs) {
      if (ref.kind !== "createForClass") continue;
      const known = targets.get(ref.symbol);
      targets.set(
        ref.symbol,
        known === undefined || known === found ? found : null,
      );
    }
  }
  return targets;
}

function flatten(sources: readonly DeferralSource[]): Flat[] {
  const targets = modelTargets(sources);
  const flat: Flat[] = [];
  for (const { schema, contract, emitted } of sources) {
    const collection = contract.namespace.collection;
    const parent = emitted.relations[0];
    if (parent === undefined) continue;
    const fail = (detail: string): never => {
      throw new DraftRuleError("DEFERRAL_UNMAPPED", `${collection} ${detail}`);
    };
    for (const path of contract.paths) {
      const at = path.segments.join(".");
      for (const { kind } of path.constraints) {
        if (kind === "unique") continue;
        const model = kind.startsWith("ref:") ? kind.slice(4) : undefined;
        if (model === undefined && !isRecipe(kind)) fail(`${at} ${kind}`);
        const recipe = (model === undefined ? kind : "ref") as Recipe;
        const where = locate(emitted.layout, at) ?? fail(`${at} has no column`);
        if (where.state && !STATE_RECIPES.has(recipe)) {
          fail(`${at} ${kind}: no recipe for <f>_state`);
        }
        const extra =
          model === undefined
            ? {}
            : { model, target: targets.get(`${model}Schema`) ?? null };
        flat.push({
          schema,
          table: where.table,
          recipe,
          entry: entryFor(at, where, recipe, extra),
        });
      }
    }
    for (const name of emitted.uniqueNotLive) {
      const index = contract.indexes.find((found) => found.name === name);
      const keys = (index?.key ?? []).map(
        ([field]) =>
          locate(emitted.layout, field) ?? fail(`index ${name} key ${field}`),
      );
      if (keys.length === 0) fail(`index ${name} has no key`);
      if (keys.some((key) => key.state)) {
        fail(`index ${name}: no recipe for <f>_state`);
      }
      const fidelity = keys.some((key) => key.fidelity);
      flat.push({
        schema,
        table: parent,
        recipe: "unique-not-live",
        entry: {
          index: name,
          columns: keys.map((key) => key.column),
          ...(fidelity ? { location: "fidelity" as const } : {}),
        },
      });
    }
  }
  return flat;
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function deferralDocument(
  sources: readonly DeferralSource[],
): DeferralDocument {
  const schemas: DeferralDocument["schemas"] = {};
  const flat = flatten(sources);
  const order = (key: string) => RECIPES.indexOf(key as Recipe);
  const schemaNames = [...new Set(flat.map((item) => item.schema))].sort(
    compareText,
  );
  for (const schema of schemaNames) {
    const inSchema = flat.filter((item) => item.schema === schema);
    const tables: DeferralDocument["schemas"][string] = {};
    for (const table of [...new Set(inSchema.map((item) => item.table))].sort(
      compareText,
    )) {
      const recipes: Partial<Record<Recipe, DeferralEntry[]>> = {};
      for (const item of inSchema
        .filter((found) => found.table === table)
        .sort((a, b) => order(a.recipe) - order(b.recipe))) {
        (recipes[item.recipe] ??= []).push(item.entry);
      }
      tables[table] = recipes;
    }
    schemas[schema] = tables;
  }
  return {
    version: 1,
    about:
      "Plan §4.1: every constraint the D1 draft leaves to the flip, one entry per [constraint] and [unique-not-live] line in deferred-constraints.md. Generated by `npm run generate:ddl -w @gogocash/db`; do not edit.",
    format:
      'schemas -> table -> recipe -> entries. A string entry is a column whose name is also its Mongo path; an object names the path. location "fidelity" means the value lives in a json or jsonb column; location "state" means an array kept in a child table, checked through its <f>_state column with the recipe\'s state_steps.',
    recipes: RECIPE_TEXT,
    schemas,
  };
}

/** Stable JSON text: the structure indented, each entry on one line. */
export function renderDeferralList(doc: DeferralDocument): string {
  const lines = ["{"];
  const header = (["version", "about", "format", "recipes"] as const).map(
    (key) =>
      `  ${JSON.stringify(key)}: ${JSON.stringify(doc[key], null, 2).replaceAll("\n", "\n  ")},`,
  );
  lines.push(...header, '  "schemas": {');
  const schemas = Object.entries(doc.schemas);
  schemas.forEach(([schema, tables], schemaAt) => {
    lines.push(`    ${JSON.stringify(schema)}: {`);
    const tableEntries = Object.entries(tables);
    tableEntries.forEach(([table, recipes], tableAt) => {
      lines.push(`      ${JSON.stringify(table)}: {`);
      const recipeEntries = Object.entries(recipes);
      recipeEntries.forEach(([recipe, entries], recipeAt) => {
        lines.push(`        ${JSON.stringify(recipe)}: [`);
        entries!.forEach((entry, entryAt) => {
          lines.push(
            `          ${JSON.stringify(entry)}${entryAt < entries!.length - 1 ? "," : ""}`,
          );
        });
        lines.push(
          `        ]${recipeAt < recipeEntries.length - 1 ? "," : ""}`,
        );
      });
      lines.push(`      }${tableAt < tableEntries.length - 1 ? "," : ""}`);
    });
    lines.push(`    }${schemaAt < schemas.length - 1 ? "," : ""}`);
  });
  lines.push("  }", "}");
  return `${lines.join("\n")}\n`;
}
