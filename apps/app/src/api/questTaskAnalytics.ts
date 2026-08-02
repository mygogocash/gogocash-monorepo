import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import type { MobileApiRequestOptions } from "@mobile/api/client";
import type { MobileSessionIdentity } from "@mobile/auth/session";

export type QuestTaskActivityEventType = "view" | "click";

export type QuestTaskActivityEvent = {
  eventType: QuestTaskActivityEventType;
  taskKey: string;
  taskType?: string;
  taskIndex?: number;
};

type QuestTaskAnalyticsClient = {
  post<TResponse>(
    path: string,
    body: unknown,
    headers?: Record<string, string>,
    requestOptions?: MobileApiRequestOptions,
  ): Promise<TResponse>;
};

type QuestTaskAnalyticsDependencies = {
  getClient: (apiUrl: string) => Promise<QuestTaskAnalyticsClient | null>;
};

const defaultDependencies: QuestTaskAnalyticsDependencies = {
  getClient: getSharedMobileApiClient,
};

/**
 * First-party quest task view/click telemetry. Best-effort only — never throws
 * into a user flow, never retries. Consent-independent (PDPA product measurement).
 */
export async function recordQuestTaskActivity(
  input: {
    apiUrl: string;
    questId: string;
    events: QuestTaskActivityEvent[];
    requestIdentity: MobileSessionIdentity;
  },
  dependencies: QuestTaskAnalyticsDependencies = defaultDependencies,
): Promise<boolean> {
  const accessToken =
    typeof input.requestIdentity?.accessToken === "string"
      ? input.requestIdentity.accessToken.trim()
      : "";
  if (
    !input.apiUrl ||
    !input.questId ||
    !Array.isArray(input.events) ||
    input.events.length === 0 ||
    !accessToken
  ) {
    return false;
  }

  try {
    const client = await dependencies.getClient(input.apiUrl);
    if (!client) return false;
    await client.post<{ recorded: number; skipped: number }>(
      "/point/quest-tasks/events",
      {
        questId: input.questId,
        events: input.events,
      },
      undefined,
      { expectedSessionIdentity: input.requestIdentity },
    );
    return true;
  } catch {
    return false;
  }
}
