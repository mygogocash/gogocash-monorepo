// K10 / 3017-F-canary: turn a canary plan into value-free plant actions.
//
// The compare image never connects to Mongo (no mongodb driver). This module
// is pure: it reads a gogocash-compare-canary-plan/v1 plan and yields the
// insert / update / delete sequence the planter must apply to
// `<database>.sync_canary`. Who holds COMPARE_CANARY_MONGO_URI and who runs
// the planter is founder item 3017-F-canary; scripts/migration/canary-plant.mjs
// is the opt-in runner.
//
// Output never holds a document value or an ObjectId hex: only mode counts,
// the namespace and action kinds.

import { PLAN_FORMAT, type CanaryMode, type PlannedCanary } from "./plan.ts";

export const PLANT_FORMAT = "gogocash-compare-canary-plant/v1";

export type CanaryPlantErrorCode =
  | "plan-unreadable"
  | "plan-malformed"
  | "plan-format"
  | "plan-empty"
  | "plan-entry";

export class CanaryPlantError extends Error {
  readonly code: CanaryPlantErrorCode;

  constructor(code: CanaryPlantErrorCode) {
    super(code);
    this.name = "CanaryPlantError";
    this.code = code;
  }
}

export type PlantActionKind = "insert" | "update" | "delete";

export interface PlantAction {
  readonly kind: PlantActionKind;
  readonly mode: CanaryMode;
  /** The Extended JSON document / filter / update from the plan. */
  readonly payload: unknown;
}

export interface CanaryPlantPlan {
  readonly ns: string;
  readonly night: string;
  readonly actions: readonly PlantAction[];
  readonly counts: Readonly<Record<CanaryMode, number>>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const MODES: ReadonlySet<string> = new Set(["withheld-insert", "withheld-update", "withheld-delete"]);
const OBJECT_ID = /^objectId:[0-9a-f]{24}$/;
const NIGHT = /^\d{4}-\d{2}-\d{2}$/;

function isCalendarDate(text: string): boolean {
  if (!NIGHT.test(text)) return false;
  const ms = Date.parse(`${text}T00:00:00.000Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === text;
}

/**
 * Parse a canary plan JSON text into the ordered plant actions. Throws
 * CanaryPlantError whose message is the code alone.
 */
export function plantActionsFromPlanText(text: string): CanaryPlantPlan {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new CanaryPlantError("plan-malformed");
  }
  if (!isRecord(parsed)) throw new CanaryPlantError("plan-malformed");
  if (parsed.format !== PLAN_FORMAT) throw new CanaryPlantError("plan-format");
  if (typeof parsed.night !== "string" || !isCalendarDate(parsed.night)) {
    throw new CanaryPlantError("plan-malformed");
  }
  if (typeof parsed.ns !== "string" || !parsed.ns.includes(".")) {
    throw new CanaryPlantError("plan-malformed");
  }
  if (!Array.isArray(parsed.canaries) || parsed.canaries.length === 0) {
    throw new CanaryPlantError("plan-empty");
  }

  const counts: Record<CanaryMode, number> = {
    "withheld-insert": 0,
    "withheld-update": 0,
    "withheld-delete": 0,
  };
  const actions: PlantAction[] = [];
  for (const row of parsed.canaries) {
    if (!isRecord(row)) throw new CanaryPlantError("plan-entry");
    const mode = row.mode;
    const id = row.id;
    if (typeof mode !== "string" || !MODES.has(mode)) throw new CanaryPlantError("plan-entry");
    if (typeof id !== "string" || !OBJECT_ID.test(id)) throw new CanaryPlantError("plan-entry");
    if (!isRecord(row.document)) throw new CanaryPlantError("plan-entry");
    const canaryMode = mode as CanaryMode;
    counts[canaryMode] += 1;
    actions.push({ kind: "insert", mode: canaryMode, payload: row.document });
    if (canaryMode === "withheld-update") {
      if (!isRecord(row.update) || !isRecord(row.update.$set)) throw new CanaryPlantError("plan-entry");
      actions.push({
        kind: "update",
        mode: canaryMode,
        payload: { filter: { _id: row.document._id }, update: row.update },
      });
    } else if (canaryMode === "withheld-delete") {
      actions.push({
        kind: "delete",
        mode: canaryMode,
        payload: { filter: { _id: row.document._id } },
      });
    } else if (row.update !== null && row.update !== undefined) {
      throw new CanaryPlantError("plan-entry");
    }
  }

  return {
    ns: parsed.ns,
    night: parsed.night,
    actions,
    counts,
  };
}

/** Value-free plant receipt for stdout / --out. */
export function plantReceiptOf(
  plan: CanaryPlantPlan,
  applied: number,
): { readonly format: string; readonly ns: string; readonly night: string; readonly applied: number; readonly counts: CanaryPlantPlan["counts"] } {
  return {
    format: PLANT_FORMAT,
    ns: plan.ns,
    night: plan.night,
    applied,
    counts: plan.counts,
  };
}

/** Re-export for callers that already hold PlannedCanary rows. */
export function plantActionsFromCanaries(
  ns: string,
  night: string,
  canaries: readonly PlannedCanary[],
): CanaryPlantPlan {
  const text = `${JSON.stringify({ format: PLAN_FORMAT, night, ns, canaries })}\n`;
  return plantActionsFromPlanText(text);
}
