/**
 * Gate G4 (zero-loss plan §2.1): no Gate-2 apply without a scheduled
 * restore-drill PASS no older than 7 days.
 *
 * The evidence source is injected. Tests use fakes. The binary selects an
 * adapter from `OPS_RUN_G4_SOURCE` (see `g4-source.ts`); the default is
 * `unconfiguredDrillEvidenceSource`, which always throws, so apply fails
 * closed until the founder sets the selector. `depot ci status` still cannot
 * tell pass from fail — the Depot adapter uses ListWorkflows/GetWorkflow,
 * which can. Filtering out dispatch-triggered runs is the adapter's job: the
 * method name is the contract.
 */

import { ledgerValueViolations } from "./ledger-rules.ts";

export const G4_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Run ids land in the digest and the ledger, so they are plain tokens only. */
export const RUN_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
const ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const HOUR_MS = 60 * 60 * 1000;

export interface DrillPass {
  runId: string;
  finishedAt: Date;
}

export interface DrillEvidenceSource {
  /** The newest restore-drill PASS started by the schedule, or null when there is none. */
  newestScheduledPass(): Promise<DrillPass | null>;
}

export type G4State =
  | { status: "PASS"; runId: string; finishedAt: Date; ageMs: number }
  | { status: "STALE"; runId: string; finishedAt: Date; ageMs: number }
  | { status: "MISSING"; runId: null }
  | { status: "UNREADABLE"; runId: null; code: string };

export class G4EvidenceError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "G4EvidenceError";
    this.code = code;
  }
}

/** A source that never returns a PASS. evaluateG4 reports the code, never the message. */
export function failClosedSource(code: string, message: string): DrillEvidenceSource {
  return {
    newestScheduledPass() {
      return Promise.reject(new G4EvidenceError(code, message));
    },
  };
}

export const unconfiguredDrillEvidenceSource: DrillEvidenceSource = failClosedSource(
  "G4_EVIDENCE_SOURCE_NOT_CONFIGURED",
  "No G4 evidence source is configured; apply stays refused until the founder sets OPS_RUN_G4_SOURCE.",
);

const unreadable = (code: string): G4State => ({ status: "UNREADABLE", runId: null, code });

/**
 * Never throws. Every failure to read or trust the evidence becomes
 * UNREADABLE, reported by a code and never by the error's message, which an
 * HTTP adapter could fill with a URL or a token.
 */
export async function evaluateG4(source: DrillEvidenceSource, now: Date): Promise<G4State> {
  let answer: unknown;
  try {
    answer = await source.newestScheduledPass();
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    return unreadable(typeof code === "string" && ERROR_CODE.test(code) ? code : "G4_EVIDENCE_UNREADABLE");
  }
  if (answer === null) return { status: "MISSING", runId: null };

  const pass = answer as Partial<DrillPass> | undefined;
  if (
    typeof pass !== "object" ||
    typeof pass.runId !== "string" ||
    !RUN_ID_PATTERN.test(pass.runId) ||
    !(pass.finishedAt instanceof Date) ||
    Number.isNaN(pass.finishedAt.getTime())
  ) {
    return unreadable("G4_EVIDENCE_MALFORMED");
  }
  // The run id goes into the ledger draft. One the ledger checker would reject
  // (an internal hostname, a 24-hex id) is not evidence ops-run can record.
  if (ledgerValueViolations(pass.runId).length > 0) return unreadable("G4_RUN_ID_FAILS_LEDGER_RULES");

  const ageMs = now.getTime() - pass.finishedAt.getTime();
  // A drill that finished in the future means a broken clock or a broken
  // source; neither is evidence.
  if (ageMs < 0) return unreadable("G4_EVIDENCE_FROM_THE_FUTURE");
  const status = ageMs <= G4_MAX_AGE_MS ? "PASS" : "STALE";
  return { status, runId: pass.runId, finishedAt: pass.finishedAt, ageMs };
}

export function describeG4(state: G4State): string {
  switch (state.status) {
    case "PASS":
    case "STALE": {
      const age = `${Math.floor(state.ageMs / HOUR_MS)}h old`;
      const base = `${state.status} run ${state.runId} finished ${state.finishedAt.toISOString()} (${age})`;
      return state.status === "PASS" ? base : `${base}, older than 7 days`;
    }
    case "MISSING":
      return "MISSING: no scheduled restore-drill PASS was found";
    case "UNREADABLE":
      return `UNREADABLE (${state.code}): the drill evidence could not be read`;
  }
}
