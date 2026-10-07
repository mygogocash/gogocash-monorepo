/**
 * G4 adapter (a): Depot CI ListWorkflows + GetWorkflow with a read token.
 *
 * `depot ci status` reports `finished` for both pass and fail. ListWorkflows
 * does not: `finished` is success and `failed` is failure. The request asks
 * for trigger=schedule and status=finished; the adapter still filters
 * dispatch-triggered rows client-side.
 */
import { G4EvidenceError, RUN_ID_PATTERN, type DrillPass } from "./g4.ts";
import { asJsonObject, httpErrorCode, parseJsonValue, type G4Http } from "./g4-http.ts";

export const G4_DEPOT_API = "https://api.depot.dev";
export const G4_DEPOT_LIST_URL = `${G4_DEPOT_API}/depot.ci.v1.CIService/ListWorkflows`;
export const G4_DEPOT_GET_URL = `${G4_DEPOT_API}/depot.ci.v1.CIService/GetWorkflow`;
export const G4_DEPOT_REPO = "mygogocash/gogocash-monorepo";
export const G4_DRILL_WORKFLOW_PATH = ".depot/workflows/mongo-restore-drill.yml";
export const G4_DRILL_WORKFLOW_NAME_FILTER = "mongo-restore-drill.yml";

const MAX_DETAIL_LOOKUPS = 3;

export interface DepotAdapterConfig {
  readonly token: string;
}

interface ListedWorkflow {
  readonly workflowId: string;
  readonly runId: string;
  readonly workflowPath: string;
  readonly repo: string;
  readonly status: string;
  readonly trigger: string;
}

function field(object: Record<string, unknown>, name: string): string {
  const value = object[name];
  return typeof value === "string" ? value : "";
}

function isScheduledFinishedDrill(row: ListedWorkflow): boolean {
  return (
    row.workflowPath === G4_DRILL_WORKFLOW_PATH &&
    row.repo === G4_DEPOT_REPO &&
    row.trigger === "schedule" &&
    row.status === "finished" &&
    RUN_ID_PATTERN.test(row.workflowId) &&
    RUN_ID_PATTERN.test(row.runId)
  );
}

function listedWorkflow(value: unknown): ListedWorkflow | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  return {
    workflowId: field(row, "workflowId"),
    runId: field(row, "runId"),
    workflowPath: field(row, "workflowPath"),
    repo: field(row, "repo"),
    status: field(row, "status"),
    trigger: field(row, "trigger"),
  };
}

function finishedAt(detail: Record<string, unknown>): Date | null {
  for (const name of ["workflowFinishedAt", "runFinishedAt"]) {
    const value = detail[name];
    if (typeof value !== "string" || value === "") continue;
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return date;
  }
  return null;
}

function depotHeaders(token: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    "connect-protocol-version": "1",
    "user-agent": "gogocash-ops-run",
  };
}

export function depotDrillEvidenceSource(config: DepotAdapterConfig, http: G4Http) {
  return {
    async newestScheduledPass(): Promise<DrillPass | null> {
      const listed = await http({
        method: "POST",
        url: G4_DEPOT_LIST_URL,
        headers: depotHeaders(config.token),
        body: JSON.stringify({
          pageSize: 50,
          name: G4_DRILL_WORKFLOW_NAME_FILTER,
          repo: G4_DEPOT_REPO,
          status: ["finished"],
          trigger: "schedule",
        }),
      });
      if (listed.status !== 200) {
        throw new G4EvidenceError(httpErrorCode("G4_DEPOT", listed.status), "the Depot drill list could not be read");
      }
      const payload = asJsonObject(parseJsonValue(listed.body));
      const rows = payload.workflows;
      if (!Array.isArray(rows)) throw new G4EvidenceError("G4_EVIDENCE_MALFORMED", "the Depot drill list was malformed");

      const candidates = rows.map(listedWorkflow).filter((row): row is ListedWorkflow => row !== null && isScheduledFinishedDrill(row));
      if (candidates.length === 0) return null;

      const passes: DrillPass[] = [];
      for (const candidate of candidates.slice(0, MAX_DETAIL_LOOKUPS)) {
        const detail = await http({
          method: "POST",
          url: G4_DEPOT_GET_URL,
          headers: depotHeaders(config.token),
          body: JSON.stringify({ workflowId: candidate.workflowId }),
        });
        if (detail.status !== 200) {
          throw new G4EvidenceError(httpErrorCode("G4_DEPOT", detail.status), "the Depot drill workflow could not be read");
        }
        const body = asJsonObject(parseJsonValue(detail.body));
        const runId = field(body, "runId") || candidate.runId;
        const trigger = field(body, "trigger") || candidate.trigger;
        const status = field(body, "workflowStatus") || field(body, "runStatus") || candidate.status;
        const path = field(body, "workflowPath") || candidate.workflowPath;
        const repo = field(body, "repo") || candidate.repo;
        if (
          path !== G4_DRILL_WORKFLOW_PATH ||
          repo !== G4_DEPOT_REPO ||
          trigger !== "schedule" ||
          status !== "finished" ||
          !RUN_ID_PATTERN.test(runId)
        ) {
          continue;
        }
        const at = finishedAt(body);
        if (at === null) throw new G4EvidenceError("G4_EVIDENCE_MALFORMED", "the Depot drill pass had no finish time");
        passes.push({ runId, finishedAt: at });
      }
      if (passes.length === 0) return null;
      let newest = passes[0]!;
      for (const pass of passes.slice(1)) {
        if (pass.finishedAt.getTime() > newest.finishedAt.getTime()) newest = pass;
      }
      return newest;
    },
  };
}
