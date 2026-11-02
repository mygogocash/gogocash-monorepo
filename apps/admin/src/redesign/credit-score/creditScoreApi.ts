import client from "@/lib/axios/client";

import {
  creditPageFromApi,
  scoringConfigFromApi,
  type CreditRow,
  type ScoringConfig,
} from "./creditScoreModel";

/**
 * The Credit score page's own requests (#4211), on the routes in
 * apps/api/src/admin/credit-scores/credit-scores.controller.ts. The tier
 * counts come from `getCreditScoresSummary` (#4375), the History and Change
 * the score from `getCreditScoreAudit` and `putCreditScoreOverride`.
 */

const BASE = "/admin/credit-scores";

/** `GET /admin/credit-scores` (viewer): one page, highest score first. */
export async function getCreditScorePage(
  query: Record<string, string | number>,
): Promise<{ rows: CreditRow[]; total: number }> {
  const { data } = await client.get<unknown>(BASE, { params: query });
  return creditPageFromApi(data);
}

/** `GET /admin/credit-scores/config` (viewer). An answer it cannot read fails the read. */
export async function getScoringConfig(): Promise<ScoringConfig> {
  const { data } = await client.get<unknown>(`${BASE}/config`);
  const config = scoringConfigFromApi(data);
  if (!config) {
    throw new Error("The server sent a scoring set-up this page cannot read.");
  }
  return config;
}

/** `PUT /admin/credit-scores/config` (superadmin), with the body `configBody` built. */
export async function saveScoringConfig(
  body: Record<string, unknown>,
): Promise<void> {
  await client.put(`${BASE}/config`, body);
}

export type ScoreDetail = {
  /** The stored score and tier, as they are now. */
  score: number;
  tier: string;
  /** The parts worked out now (`calculateScore`), read by `scoreParts`. */
  breakdown: unknown;
};

/** The HTTP status of a failed request, as the admin client or axios rejects it. */
export function statusOf(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const direct = (error as { status?: unknown }).status;
  if (typeof direct === "number") return direct;
  const response = (error as { response?: { status?: unknown } }).response;
  return typeof response?.status === "number" ? response.status : undefined;
}

/** `GET /admin/credit-scores/:userId` (viewer); null when there is no such member. */
export async function getScoreDetail(
  userId: string,
): Promise<ScoreDetail | null> {
  try {
    const { data } = await client.get<unknown>(
      `${BASE}/${encodeURIComponent(userId)}`,
    );
    if (typeof data !== "object" || data === null) return null;
    const { user, breakdown } = data as {
      user?: { credit_score?: unknown; credit_tier?: unknown };
      breakdown?: unknown;
    };
    if (!user) return null;
    return {
      score:
        typeof user.credit_score === "number" &&
        Number.isFinite(user.credit_score)
          ? user.credit_score
          : 0,
      tier: typeof user.credit_tier === "string" ? user.credit_tier : "",
      breakdown: breakdown ?? null,
    };
  } catch (error) {
    if (statusOf(error) === 404) return null;
    throw error;
  }
}
