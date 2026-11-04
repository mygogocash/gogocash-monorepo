"use client";

import { useQuery } from "@tanstack/react-query";

import {
  fetchAdminQuests,
  fetchQuestMemberLeaderboard,
  questListQueryKey,
  questMemberLeaderboardQueryKey,
} from "@/lib/query/questQueries";

import type { MemberSource } from "./memberModel";
import {
  liveGgqQuest,
  questPointsRead,
  type QuestPointsRead,
} from "./memberQuestPoints";

/**
 * This member's points on the live GGQ (#4068). Only Profile details calls it,
 * so the hub and the other sections never ask the API to rank a board they do
 * not draw. A MyCashback-only account has no GoGoCash user, so it has no points
 * to read.
 */
export function useMemberQuestPoints(source: MemberSource): QuestPointsRead {
  const userId = source.routeUserId;
  const enabled =
    source.gogoPassEnabled && !source.myCashbackOnly && Boolean(userId);
  // The Quest page's own key and function, so either page warms the other.
  const list = useQuery({
    queryKey: questListQueryKey,
    queryFn: fetchAdminQuests,
    enabled,
  });
  const live = list.data ? liveGgqQuest(list.data) : null;
  const questId = live?._id ?? "";
  const board = useQuery({
    queryKey: questMemberLeaderboardQueryKey(questId, userId),
    queryFn: () => fetchQuestMemberLeaderboard(questId, userId),
    enabled: enabled && questId !== "",
  });
  return questPointsRead({ list, live, board, userId });
}
