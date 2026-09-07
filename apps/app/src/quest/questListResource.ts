import { useMemo } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";

import { resolveRemoteImageUri } from "@mobile/api/mediaUrl";
import { SIDE_BANNER_IMAGE_WIDTH } from "@mobile/api/optimizedImageUrl";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import {
  resolveMobileSessionIdentity,
  type MobileSessionIdentity,
} from "@mobile/auth/session";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import type { Locale } from "@mobile/i18n/locales";
import {
  mapQuestCardRankLabel,
  questRankByQuestPath,
} from "@mobile/quest/questCardRank";
import {
  mapQuestListCards,
  questListEndpoint,
  type QuestListCard,
} from "@mobile/quest/questListMapper";
import {
  resolveQuestSessionScope,
  type QuestResourceStatus,
} from "@mobile/quest/questRankResource";

/**
 * Every quest running right now, one row per card in the Quest tab.
 *
 * Separate from `useQuestWindow`, which asks for THE quest and gets whichever
 * one the server picks. That question stopped having a single answer the moment
 * a sponsor quest could run alongside the monthly campaign.
 *
 * Card art is resolved to a real URL here rather than in the mapper: the mapper
 * is pure and deliberately knows nothing about the API base or the image CDN,
 * and it is unit-tested on that basis.
 *
 * The source refs are 851x315, so the card asks for the side-banner width
 * rather than the 1920 hero width — a card is a third of the screen and the
 * larger transform would cost a customer bandwidth for pixels they never see.
 */
export const QUEST_LIST_ART_WIDTH = SIDE_BANNER_IMAGE_WIDTH;

export type QuestListResult = {
  cards: QuestListCard[];
  status: QuestResourceStatus;
  refresh: () => Promise<unknown>;
};

export async function fetchLiveQuestsPayload(client: {
  get(path: string): Promise<unknown>;
}): Promise<unknown> {
  return client.get(questListEndpoint);
}

export function useLiveQuests(
  locale: Locale,
  now: Date = new Date(),
): QuestListResult {
  const env = useMemo(() => getMobileEnv(), []);
  const backend = env.accountDataSource === "backend";
  const query = useQuery<unknown, Error>({
    enabled: backend,
    queryFn: async () => {
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client) throw new Error("Quest session store is unavailable.");
      return fetchLiveQuestsPayload(client);
    },
    queryKey: ["quests-live", env.apiUrl, questListEndpoint],
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const cards = useMemo(() => {
    if (!query.data) return [];
    return mapQuestListCards(query.data, locale, now).map((card) => ({
      ...card,
      bannerUri: resolveRemoteImageUri(card.bannerUri, env.apiUrl, {
        width: QUEST_LIST_ART_WIDTH,
      }),
    }));
    // `now` is a fresh Date on every render by default, which would rebuild the
    // list every frame. The window bar moves by a pixel a day; the day is the
    // only part of `now` that can change what is drawn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.data, locale, env.apiUrl, now.toDateString()]);

  const status: QuestResourceStatus = !backend
    ? "fixtures"
    : query.isPending
      ? "loading"
      : query.isError
        ? "error"
        : "ready";

  return { cards, status, refresh: () => query.refetch() };
}

async function fetchQuestCardRank(
  questId: string,
  apiUrl: string,
  requestIdentity: MobileSessionIdentity,
): Promise<unknown> {
  const client = await getSharedMobileApiClient(apiUrl);
  if (!client) throw new Error("Quest session store is unavailable.");
  return client.get(questRankByQuestPath(questId), {
    expectedSessionIdentity: requestIdentity,
  });
}

/**
 * One place per live quest, keyed by quest id, for the card's action row.
 *
 * `useQueries` rather than a hook per card: how many quests are live is the
 * server's answer, and a hook cannot be called in a loop. A quest the customer
 * has not scored in is simply absent from the map, and its card then carries
 * Play on its own — which is what the design does when there is no placement
 * to show.
 */
export function useQuestCardRanks(
  questIds: readonly string[],
): Record<string, string> {
  const env = useMemo(() => getMobileEnv(), []);
  const backend = env.accountDataSource === "backend";
  const auth = useAuthGuardSession();
  const session = useMobileSessionSnapshot();
  const sessionScope = resolveQuestSessionScope(session);
  const requestIdentity = useMemo(
    () => resolveMobileSessionIdentity(session),
    [session?._id, session?.access_token],
  );
  // Signed out there is no place to show, and the route is authenticated.
  const ready =
    backend &&
    auth.ready &&
    auth.isAuthed &&
    sessionScope !== null &&
    requestIdentity !== null;

  const results = useQueries({
    queries: questIds.map((questId) => ({
      enabled: ready,
      queryFn: () => fetchQuestCardRank(questId, env.apiUrl, requestIdentity!),
      queryKey: [
        "quest-card-rank",
        env.apiUrl,
        questId,
        sessionScope ?? "session-pending",
      ],
      refetchOnReconnect: false,
      refetchOnWindowFocus: false,
      retry: false,
    })),
  });

  const labels = questIds.map((questId, index) => [
    questId,
    mapQuestCardRankLabel(results[index]?.data),
  ]) as [string, string | undefined][];
  // Joined into a string so the memo compares by value: `useQueries` returns a
  // fresh array every render, so an identity comparison would rebuild the map
  // on every frame.
  const fingerprint = labels
    .map(([id, label]) => `${id}:${label ?? ""}`)
    .join("|");

  return useMemo(() => {
    const byQuestId: Record<string, string> = {};
    for (const [questId, label] of labels) {
      if (label) byQuestId[questId] = label;
    }
    return byQuestId;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fingerprint]);
}
