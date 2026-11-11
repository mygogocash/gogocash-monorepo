import {
  ADMIN_V2_PROBLEM_REPORTS_PATH,
  ADMIN_V2_PROBLEM_REPORT_AVAILABILITY_PATH,
  ADMIN_V2_PROBLEM_REPORT_EMAIL_PATH,
  type AdminV2ProblemReportAvailability,
  type AdminV2ProblemReportEmailSetting,
  type AdminV2ProblemReportRequest,
  type AdminV2ProblemReportResponse,
} from "@gogocash/contracts";

import client from "@/lib/axios/client";
import { EmptyAnswerError } from "@/redesign/ui/errorCases";

/**
 * Send to Super Admin (#5710 E7): the four routes of the problem report, typed
 * in `packages/contracts/src/admin-v2-problem-reports.ts`. The address is only
 * ever read through `fetchProblemReportEmail` (a Super Admin's read); everyone
 * else learns only whether one is set.
 */

/** Whether an address is set. Never the address. */
export async function fetchProblemReportAvailability(): Promise<AdminV2ProblemReportAvailability> {
  const res = await client.get<AdminV2ProblemReportAvailability>(
    ADMIN_V2_PROBLEM_REPORT_AVAILABILITY_PATH,
  );
  return { available: res.data?.available === true };
}

/** The address, for a Super Admin of any scope; a lower role is refused (403). */
export async function fetchProblemReportEmail(): Promise<AdminV2ProblemReportEmailSetting> {
  const res = await client.get<AdminV2ProblemReportEmailSetting>(
    ADMIN_V2_PROBLEM_REPORT_EMAIL_PATH,
  );
  return {
    email: typeof res.data?.email === "string" ? res.data.email : null,
    updated_at:
      typeof res.data?.updated_at === "string" ? res.data.updated_at : null,
  };
}

/** Head office sets the address, or clears it with null. */
export async function saveProblemReportEmail(
  email: string | null,
): Promise<AdminV2ProblemReportEmailSetting> {
  const res = await client.put<AdminV2ProblemReportEmailSetting>(
    ADMIN_V2_PROBLEM_REPORT_EMAIL_PATH,
    { email },
  );
  return {
    email: typeof res.data?.email === "string" ? res.data.email : null,
    updated_at:
      typeof res.data?.updated_at === "string" ? res.data.updated_at : null,
  };
}

/**
 * Sends one redacted report. An answer that is not `{ ok: true }` (an empty
 * 200 from a gateway) is thrown as the kit's no answer, with the answer's
 * Ref: the report may have gone out.
 */
export async function postProblemReport(
  body: AdminV2ProblemReportRequest,
): Promise<AdminV2ProblemReportResponse> {
  const res = await client.post<AdminV2ProblemReportResponse>(
    ADMIN_V2_PROBLEM_REPORTS_PATH,
    body,
  );
  if (res.data?.ok !== true || typeof res.data.report_id !== "string") {
    throw new EmptyAnswerError(res);
  }
  return res.data;
}
