import { useEffect, useMemo } from "react";
import type {
  LeaderboardViewedProps,
  QuestStartedProps,
  QuestTaskClickedProps,
  QuestTaskViewedProps,
} from "@gogocash/analytics-schema";

import { getOrCreateSessionId, trackClientEvent } from "@mobile/analytics/bus";
import { useLoginState } from "@mobile/analytics/useLoginState";
import { recordQuestTaskActivity } from "@mobile/api/questTaskAnalytics";
import {
  resolveMobileSessionAccountScope,
  resolveMobileSessionIdentity,
  type MobileSessionIdentity,
} from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import type { QuestTaskRow } from "@mobile/quest/questTaskMapper";

export type QuestTaskClickSurface = "quest_tasks" | "quest_tasks_desktop";

/** Module-level session dedupe: value is the session_id that last fired the key. */
const impressionDedupe = new Map<string, string>();
const questStartedDedupe = new Map<string, string>();
const leaderboardDedupe = new Map<string, string>();

export function resetQuestTelemetryDedupeForTests(): void {
  impressionDedupe.clear();
  questStartedDedupe.clear();
  leaderboardDedupe.clear();
}

function isNewForSession(map: Map<string, string>, dedupeKey: string): boolean {
  const sessionId = getOrCreateSessionId();
  if (map.get(dedupeKey) === sessionId) return false;
  map.set(dedupeKey, sessionId);
  return true;
}

export function questTaskEventIdentity(
  task: Pick<QuestTaskRow, "questId" | "taskKey">,
): { questId: string; taskId: string } | null {
  const questId = typeof task.questId === "string" ? task.questId.trim() : "";
  const taskId = typeof task.taskKey === "string" ? task.taskKey.trim() : "";
  if (!questId || !taskId) return null;
  return { questId, taskId };
}

export function buildQuestTaskClickedPayload(
  task: QuestTaskRow,
  index: number,
  surface: QuestTaskClickSurface,
): QuestTaskClickedProps | null {
  const identity = questTaskEventIdentity(task);
  if (!identity) return null;
  return {
    quest_id: identity.questId,
    task_id: identity.taskId,
    task_index: index,
    task_type: task.taskType,
    task_state: task.state,
    has_destination: Boolean(task.href),
    source_section: surface,
  };
}

export function buildQuestTaskViewedPayload(
  task: QuestTaskRow,
  index: number,
): QuestTaskViewedProps | null {
  const identity = questTaskEventIdentity(task);
  if (!identity) return null;
  return {
    quest_id: identity.questId,
    task_id: identity.taskId,
    task_index: index,
    task_type: task.taskType,
  };
}

/**
 * Banded rank for leaderboard_viewed — never pass through ordinals like "12th".
 * Bands: 1 / 2-3 / 4-10 / 11-50 / 51-200 / 200+ / unranked
 */
export function rankBandOf(rankValue: string): string {
  const trimmed = rankValue.trim();
  if (!trimmed || trimmed === "-") return "unranked";
  const rank = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(rank) || rank < 1) return "unranked";
  if (rank === 1) return "1";
  if (rank <= 3) return "2-3";
  if (rank <= 10) return "4-10";
  if (rank <= 50) return "11-50";
  if (rank <= 200) return "51-200";
  return "200+";
}

/**
 * Fire quest_task_viewed for rows not yet seen this session.
 * Returns first-party view events for a single batched POST (caller posts).
 */
export function takeNewQuestTaskImpressions(
  rows: readonly QuestTaskRow[],
  loginState: "authenticated" | "guest",
  dedupeScope: string = loginState,
): Array<{
  questId: string;
  eventType: "view";
  taskKey: string;
  taskType?: string;
  taskIndex: number;
}> {
  const batch: Array<{
    questId: string;
    eventType: "view";
    taskKey: string;
    taskType?: string;
    taskIndex: number;
  }> = [];

  rows.forEach((task, index) => {
    const payload = buildQuestTaskViewedPayload(task, index);
    if (!payload) return;
    const dedupeKey = `${dedupeScope}:${payload.quest_id}:${payload.task_id}`;
    if (!isNewForSession(impressionDedupe, dedupeKey)) return;

    try {
      trackClientEvent("quest_task_viewed", payload, loginState);
    } catch {
      // Bus already fail-safes; keep first-party path independent.
    }

    batch.push({
      questId: payload.quest_id,
      eventType: "view",
      taskKey: payload.task_id,
      taskType: payload.task_type,
      taskIndex: index,
    });
  });

  return batch;
}

export function takeQuestStartedOnce(
  questId: string | null | undefined,
  source: string,
  loginState: "authenticated" | "guest",
): QuestStartedProps | null {
  const id = typeof questId === "string" ? questId.trim() : "";
  if (!id) return null;
  if (!isNewForSession(questStartedDedupe, id)) return null;

  const payload: QuestStartedProps = {
    quest_id: id,
    source_section: source,
  };
  try {
    trackClientEvent("quest_started", payload, loginState);
  } catch {
    // Independent of first-party; swallow.
  }
  return payload;
}

export function takeLeaderboardViewedOnce(
  period: string | null | undefined,
  rankValue: string,
  loginState: "authenticated" | "guest",
): LeaderboardViewedProps | null {
  const periodKey = typeof period === "string" ? period.trim() : "";
  if (!periodKey) return null;
  if (!isNewForSession(leaderboardDedupe, periodKey)) return null;

  const payload: LeaderboardViewedProps = {
    leaderboard_type: "quest",
    user_rank_band: rankBandOf(rankValue),
    period: periodKey,
  };
  try {
    trackClientEvent("leaderboard_viewed", payload, loginState);
  } catch {
    // Swallow.
  }
  return payload;
}

export function fireQuestTaskClicked(
  task: QuestTaskRow,
  index: number,
  surface: QuestTaskClickSurface,
  loginState: "authenticated" | "guest",
  requestIdentity: MobileSessionIdentity | null,
): void {
  try {
    const payload = buildQuestTaskClickedPayload(task, index, surface);
    if (!payload) return;

    try {
      trackClientEvent("quest_task_clicked", payload, loginState);
    } catch {
      // PostHog failure must not block first-party or navigation.
    }

    if (
      !requestIdentity ||
      resolveMobileSessionAccountScope(requestIdentity) === null
    ) {
      return;
    }

    const apiUrl = getMobileEnv().apiUrl;
    void recordQuestTaskActivity({
      apiUrl,
      questId: payload.quest_id,
      requestIdentity,
      events: [
        {
          eventType: "click",
          taskKey: payload.task_id,
          taskType: payload.task_type,
          taskIndex: index,
        },
      ],
    }).catch(() => {
      // Swallowed — first-party must never surface into navigation.
    });
  } catch {
    // Telemetry must never throw into Link onPress.
  }
}

export function useQuestTaskImpressions(
  rows: readonly QuestTaskRow[],
  enabled: boolean,
): MobileSessionIdentity | null {
  const loginState = useLoginState();
  const session = useMobileSessionSnapshot();
  const requestIdentity = useMemo(
    () => resolveMobileSessionIdentity(session),
    [session?._id, session?.access_token],
  );
  const sessionScope = resolveMobileSessionAccountScope(requestIdentity);

  useEffect(() => {
    if (!enabled || rows.length === 0) return;

    const batch = takeNewQuestTaskImpressions(
      rows,
      loginState,
      sessionScope ?? "guest",
    );
    if (batch.length === 0) return;
    if (!requestIdentity || sessionScope === null) return;

    const apiUrl = getMobileEnv().apiUrl;
    const byQuest = new Map<string, typeof batch>();
    for (const item of batch) {
      const list = byQuest.get(item.questId) ?? [];
      list.push(item);
      byQuest.set(item.questId, list);
    }

    for (const [questId, events] of byQuest) {
      void recordQuestTaskActivity({
        apiUrl,
        questId,
        requestIdentity,
        events: events.map(({ eventType, taskKey, taskType, taskIndex }) => ({
          eventType,
          taskKey,
          ...(taskType ? { taskType } : {}),
          taskIndex,
        })),
      }).catch(() => {
        // Swallowed.
      });
    }
  }, [enabled, loginState, requestIdentity, rows, sessionScope]);

  return sessionScope === null ? null : requestIdentity;
}

export function useQuestStartedOnce(
  questId: string | null | undefined,
  source: string,
): void {
  const loginState = useLoginState();

  useEffect(() => {
    takeQuestStartedOnce(questId, source, loginState);
  }, [loginState, questId, source]);
}

export function useLeaderboardViewedOnce(
  period: string | null | undefined,
  rankValue: string,
): void {
  const loginState = useLoginState();

  useEffect(() => {
    takeLeaderboardViewedOnce(period, rankValue, loginState);
  }, [loginState, period, rankValue]);
}
