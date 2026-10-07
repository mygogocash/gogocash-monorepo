/**
 * G4 adapter (b): GitHub check-runs plus a founder-supplied check-run id.
 *
 * Depot CI reports as GitHub check-runs, not Actions workflow runs, so the
 * Actions runs API cannot list the drill. The founder pins the scheduled
 * PASS by its GitHub check-run id; this adapter fetches that check-run and
 * refuses anything that is not a completed success of the restore-drill job.
 */
import { G4EvidenceError, RUN_ID_PATTERN, type DrillPass } from "./g4.ts";
import { asJsonObject, httpErrorCode, parseJsonValue, type G4Http } from "./g4-http.ts";

export const G4_GITHUB_API = "https://api.github.com";
export const G4_GITHUB_REPO = "mygogocash/gogocash-monorepo";
export const G4_DRILL_JOB_NAME = "Restore Railway backup into throwaway Mongo";
export const G4_DRILL_WORKFLOW_NAME = "Mongo Restore Drill";
/** GitHub check-run ids are decimal; a Depot run id is not a check-run id. */
export const GITHUB_CHECK_RUN_ID = /^[1-9][0-9]{0,18}$/;

export interface GitHubAdapterConfig {
  readonly token: string;
  readonly runId: string;
}

function isRestoreDrillCheckName(name: string): boolean {
  return name === G4_DRILL_JOB_NAME || name.includes(G4_DRILL_WORKFLOW_NAME);
}

export function githubDrillEvidenceSource(config: GitHubAdapterConfig, http: G4Http) {
  return {
    async newestScheduledPass(): Promise<DrillPass | null> {
      if (!GITHUB_CHECK_RUN_ID.test(config.runId) || !RUN_ID_PATTERN.test(config.runId)) {
        throw new G4EvidenceError("G4_GITHUB_RUN_ID_MALFORMED", "the GitHub check-run id is not a decimal check-run id");
      }
      const response = await http({
        method: "GET",
        url: `${G4_GITHUB_API}/repos/${G4_GITHUB_REPO}/check-runs/${config.runId}`,
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${config.token}`,
          "x-github-api-version": "2022-11-28",
          "user-agent": "gogocash-ops-run",
        },
      });
      if (response.status !== 200) {
        throw new G4EvidenceError(httpErrorCode("G4_GITHUB", response.status), "the GitHub check-run could not be read");
      }
      const body = asJsonObject(parseJsonValue(response.body));
      const id = body.id;
      const idText = typeof id === "number" && Number.isInteger(id) ? String(id) : typeof id === "string" ? id : "";
      if (idText !== config.runId) {
        throw new G4EvidenceError("G4_EVIDENCE_MALFORMED", "the GitHub check-run id did not match the configured run id");
      }
      const name = typeof body.name === "string" ? body.name : "";
      if (!isRestoreDrillCheckName(name)) {
        throw new G4EvidenceError("G4_GITHUB_CHECK_NOT_DRILL", "the GitHub check-run is not the restore-drill job");
      }
      if (body.status !== "completed") {
        throw new G4EvidenceError("G4_GITHUB_CHECK_NOT_COMPLETE", "the GitHub check-run is not completed");
      }
      if (body.conclusion !== "success") {
        throw new G4EvidenceError("G4_GITHUB_CHECK_NOT_SUCCESS", "the GitHub check-run is not a success");
      }
      const completed = typeof body.completed_at === "string" ? new Date(body.completed_at) : null;
      if (completed === null || Number.isNaN(completed.getTime())) {
        throw new G4EvidenceError("G4_EVIDENCE_MALFORMED", "the GitHub check-run had no finish time");
      }
      return { runId: config.runId, finishedAt: completed };
    },
  };
}
