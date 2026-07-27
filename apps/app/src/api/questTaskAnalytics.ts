import { getSharedMobileApiClient } from "@mobile/api/sharedClient";

export type QuestTaskActivityEventType = "view" | "click";

export type QuestTaskActivityEvent = {
  eventType: QuestTaskActivityEventType;
  taskKey: string;
  taskType?: string;
  taskIndex?: number;
};

type QuestTaskAnalyticsClient = {
  post<TResponse>(path: string, body: unknown): Promise<TResponse>;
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
  },
  dependencies: QuestTaskAnalyticsDependencies = defaultDependencies,
): Promise<boolean> {
  if (!input.apiUrl || !input.questId || input.events.length === 0) {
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
    );
    return true;
  } catch {
    return false;
  }
}
