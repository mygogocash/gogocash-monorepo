import { useEffect, useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";

import type { MobileApiRequestOptions } from "@mobile/api/client";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import {
  resolveMobileSessionAccountScope,
  resolveMobileSessionIdentity,
  type MobileSession,
  type MobileSessionIdentity,
} from "@mobile/auth/session";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import {
  webQuestLeaderboardRows,
  webQuestMyRank,
} from "@mobile/design/webDesignParity";
import { questListEndpoint } from "@mobile/quest/questListMapper";

import {
  QUEST_LEADERBOARD_TOP_N,
  mapMyQuestPointSumMonths,
  mapMyQuestRank,
  mapQuestLeaderboardRows,
  mapQuestScoring,
  mapQuestWindow,
  questLiveRankLeaderboardPayload,
  questLiveRankMyRankPayload,
  questLeaderboardByQuestPath,
  questLeaderboardEndpoint,
  questMyPointSumEndpoint,
  questMyRankEndpoint,
  namedCustomerQuestId,
  questRankByQuestPath,
  questWindowEndpoint,
  questWindowForQuestId,
  type QuestLeaderboardRow,
  type QuestMyRankValues,
  type QuestPointSumMonth,
  type QuestScoring,
  type QuestWindow,
} from "./questRankMapper";

export {
  QUEST_LEADERBOARD_TOP_N,
  questLeaderboardEndpoint,
  questMyPointSumEndpoint,
  questMyRankEndpoint,
  questWindowEndpoint,
};
export type {
  QuestLeaderboardRow,
  QuestMyRankValues,
  QuestPointSumMonth,
  QuestScoring,
  QuestWindow,
};

export const QUEST_LIVE_REFRESH_INTERVAL_MS = 30_000;
const QUEST_LIVE_RESUME_MIN_AGE_MS = QUEST_LIVE_REFRESH_INTERVAL_MS;
export const questLiveRankEndpoint = "/point/quest-live-rank";

export function questLiveRefetchInterval(
  scoring: QuestScoring | null | undefined,
  active: boolean,
): number | false {
  return active &&
    scoring?.policy === "tracked_pending_v1" &&
    scoring.state === "live"
    ? QUEST_LIVE_REFRESH_INTERVAL_MS
    : false;
}

export function questLiveResumeRefetchAllowed(
  lastResumeAttemptAt: number,
  now: number,
  minimumAgeMs = QUEST_LIVE_RESUME_MIN_AGE_MS,
): boolean {
  if (lastResumeAttemptAt === 0) {
    return Number.isFinite(now) && now >= 0;
  }
  return (
    Number.isFinite(lastResumeAttemptAt) &&
    lastResumeAttemptAt > 0 &&
    Number.isFinite(now) &&
    now >= lastResumeAttemptAt &&
    now - lastResumeAttemptAt >= minimumAgeMs
  );
}

type QuestBaseClient = {
  get(path: string, requestOptions?: MobileApiRequestOptions): Promise<unknown>;
};

export type QuestResourceStatus =
  "error" | "fixtures" | "loading" | "ready" | "signed-out";

export type QuestLiveQueryOptions = {
  active?: boolean;
  scoring?: QuestScoring | null;
  /**
   * Read this NAMED quest rather than "the quest covering these dates".
   *
   * The dated routes are pinned to GoGoQuest on the server, so a page showing a
   * sponsor quest must name it or be handed the monthly campaign's numbers.
   * Absent keeps the dated behaviour byte for byte, which is what every screen
   * that predates sponsor quests still wants.
   */
  questId?: string;
};

type QuestRefreshState = {
  lastSuccessfulAt: number | null;
  refreshing: boolean;
  retry: () => Promise<void>;
  updateDelayed: boolean;
};

const idleRefreshState: QuestRefreshState = {
  lastSuccessfulAt: null,
  refreshing: false,
  retry: async () => undefined,
  updateDelayed: false,
};

// Design-mode (accountDataSource !== "backend") leaderboard fixture — the SAME rows the
// screen showed before, so preview/design builds are unchanged. In backend mode we never
// fall back to these fake rows (a fabricated leaderboard would be worse than an empty one).
export const fixtureQuestLeaderboardRows: QuestLeaderboardRow[] =
  webQuestLeaderboardRows.map((row) => ({
    key: row.name,
    name: row.name,
    points: row.points,
    // The fixture ships display strings ("1,590"); the numeric twin is parsed once here so
    // design builds can still compute a target line. Non-numeric parses to 0, which the
    // resolver reads as "no provable gap" rather than a wrong one.
    pointsAmount: Number(String(row.points).replace(/[^0-9.-]/g, "")) || 0,
  }));

// Backend mode with no authed session / no data: honest zeros (mirrors prod's logged-out
// "0 points" behavior), never a fabricated rank.
export const signedOutMyQuestRank: QuestMyRankValues = {
  rankValue: "-",
  pointsValue: "0",
  spendingValue: "0",
  specialTasksValue: "0",
  // rank 0 is UNRANKED, which `resolveQuestRankProgress` rejects — a signed-out member
  // must never be shown a distance to a place they do not hold.
  rank: 0,
  points: 0,
};

// Design-mode My Rank keeps the designed fixture values so preview builds look intact.
export const fixtureMyQuestRank: QuestMyRankValues = {
  rankValue: webQuestMyRank.rankValue,
  pointsValue: webQuestMyRank.pointsValue,
  spendingValue: webQuestMyRank.spendingValue,
  specialTasksValue: webQuestMyRank.specialTasksValue,
  // The designed fixture is "12th" / "1,250"; the numeric twins keep design builds able to
  // draw the target line instead of silently losing it outside backend mode.
  rank: 12,
  points: 1250,
};

export function questWindowPath(): string {
  return questWindowEndpoint;
}

export function questLeaderboardPath(window: QuestWindow): string {
  return `${questLeaderboardEndpoint}/${window.startPath}/${window.endPath}`;
}

export function questMyRankPath(window: QuestWindow): string {
  return `${questMyRankEndpoint}/${window.startPath}/${window.endPath}`;
}

export function questLiveRankPath(window: QuestWindow): string {
  return `${questLiveRankEndpoint}/${window.startPath}/${window.endPath}`;
}

export function questLiveRankQueryKey(
  apiUrl: string,
  window: QuestWindow | null,
  sessionScope: string,
) {
  return [
    "quest-live-rank",
    apiUrl,
    window?.startPath ?? null,
    window?.endPath ?? null,
    sessionScope,
  ] as const;
}

/**
 * Private Quest queries must not run until the identity-bearing session
 * snapshot has hydrated. `useAuthGuardSession` can be ready synchronously on
 * web while this snapshot is still null, so treating that state as anonymous
 * would put My Rank data in a shared cache bucket.
 */
export function resolveQuestSessionScope(
  session: MobileSession | null | undefined,
): string | null {
  return resolveMobileSessionAccountScope(session);
}

export async function fetchQuestWindowPayload(
  client: QuestBaseClient,
): Promise<unknown> {
  return client.get(questWindowPath());
}

export async function fetchQuestLeaderboardPayload(
  client: QuestBaseClient,
  window: QuestWindow,
): Promise<unknown> {
  return client.get(questLeaderboardPath(window));
}

export async function fetchMyQuestRankPayload(
  client: QuestBaseClient,
  window: QuestWindow,
  requestIdentity: MobileSessionIdentity,
): Promise<unknown> {
  return client.get(questMyRankPath(window), {
    expectedSessionIdentity: requestIdentity,
  });
}

export async function fetchQuestBundleForQuest(
  client: QuestBaseClient,
  questId: string,
  requestIdentity: MobileSessionIdentity,
): Promise<unknown> {
  return client.get(questRankByQuestPath(questId), {
    expectedSessionIdentity: requestIdentity,
  });
}

export async function fetchQuestLeaderboardForQuest(
  client: QuestBaseClient,
  questId: string,
): Promise<unknown> {
  return client.get(questLeaderboardByQuestPath(questId));
}

export async function fetchQuestLiveRankPayload(
  client: QuestBaseClient,
  window: QuestWindow,
  requestIdentity: MobileSessionIdentity,
): Promise<unknown> {
  return client.get(questLiveRankPath(window), {
    expectedSessionIdentity: requestIdentity,
  });
}

export function questMyPointSumPath(): string {
  return questMyPointSumEndpoint;
}

export async function fetchMyQuestPointSumPayload(
  client: QuestBaseClient,
  requestIdentity: MobileSessionIdentity,
): Promise<unknown> {
  return client.get(questMyPointSumPath(), {
    expectedSessionIdentity: requestIdentity,
  });
}

export type QuestWindowResult = {
  status: QuestResourceStatus;
  window: QuestWindow | null;
};

export function useQuestWindow(
  options: Pick<QuestLiveQueryOptions, "active" | "questId"> = {},
): QuestWindowResult {
  const env = useMemo(() => getMobileEnv(), []);
  const backend = env.accountDataSource === "backend";
  const questId = namedCustomerQuestId(options.questId);
  // Naming a quest switches the SOURCE, not just a filter: `get-quest-open`
  // returns one quest and the server chooses it, so there is nothing to select
  // from. The live list carries every running quest, which is the only place a
  // named one can be found.
  const query = useQuery<unknown, Error>({
    enabled: backend,
    queryFn: async () => {
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client) throw new Error("Quest session store is unavailable.");
      return questId
        ? client.get(questListEndpoint)
        : fetchQuestWindowPayload(client);
    },
    queryKey: questId
      ? ["quest-window-by-id", env.apiUrl, questListEndpoint, questId]
      : ["quest-window", env.apiUrl, questWindowEndpoint],
    refetchOnMount: options.active ? "always" : undefined,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: false,
  });
  useRefetchOnLiveResume(query, backend && Boolean(options.active));

  if (!backend) return { status: "fixtures", window: null };
  if (query.isPending) return { status: "loading", window: null };
  if (query.isError) return { status: "error", window: null };
  return {
    status: "ready",
    window: questId
      ? questWindowForQuestId(query.data, questId)
      : mapQuestWindow(query.data),
  };
}

export type QuestLeaderboardResult = {
  rows: QuestLeaderboardRow[];
  status: QuestResourceStatus;
  usesFixture: boolean;
} & QuestRefreshState;

export function useQuestLeaderboard(
  window: QuestWindow | null,
  options: QuestLiveQueryOptions = {},
): QuestLeaderboardResult {
  const env = useMemo(() => getMobileEnv(), []);
  const backend = env.accountDataSource === "backend";
  const auth = useAuthGuardSession();
  const session = useMobileSessionSnapshot();
  const sessionScope = resolveQuestSessionScope(session);
  const requestIdentity = useMemo(
    () => resolveMobileSessionIdentity(session),
    [session?._id, session?.access_token],
  );
  const liveInterval = questLiveRefetchInterval(
    options.scoring,
    Boolean(options.active),
  );
  const liveBundlePolicy = Boolean(
    questLiveRefetchInterval(options.scoring, true),
  );
  const waitingForAuthenticatedSession =
    liveBundlePolicy &&
    auth.ready &&
    auth.isAuthed &&
    (sessionScope === null || requestIdentity === null);
  const invalidAuthenticatedSession =
    waitingForAuthenticatedSession && session !== null;
  const useLiveBundle =
    liveBundlePolicy &&
    auth.ready &&
    auth.isAuthed &&
    sessionScope !== null &&
    requestIdentity !== null;
  // Naming a quest replaces the date pair as the address. The by-id read is
  // already a bundle for a signed-in customer, so it slots straight into the
  // same live-bundle branch; signed out it is the public board.
  const questId =
    namedCustomerQuestId(options.questId) ??
    namedCustomerQuestId(window?.questId);
  const query = useQuery<unknown, Error>({
    enabled:
      backend &&
      (questId ? true : !!window) &&
      (!liveBundlePolicy || auth.ready) &&
      !waitingForAuthenticatedSession,
    queryFn: async () => {
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client) throw new Error("Quest session store is unavailable.");
      if (questId) {
        return useLiveBundle
          ? fetchQuestBundleForQuest(client, questId, requestIdentity!)
          : fetchQuestLeaderboardForQuest(client, questId);
      }
      return useLiveBundle
        ? fetchQuestLiveRankPayload(
            client,
            window as QuestWindow,
            requestIdentity!,
          )
        : fetchQuestLeaderboardPayload(client, window as QuestWindow);
    },
    queryKey: questId
      ? [
          "quest-leaderboard-by-id",
          env.apiUrl,
          questId,
          useLiveBundle ? (sessionScope ?? "session-pending") : "public",
        ]
      : useLiveBundle
        ? questLiveRankQueryKey(
            env.apiUrl,
            window,
            sessionScope ?? "session-pending",
          )
        : [
            "quest-leaderboard",
            env.apiUrl,
            window?.startPath ?? null,
            window?.endPath ?? null,
          ],
    refetchInterval: liveInterval,
    refetchIntervalInBackground: false,
    refetchOnMount: liveInterval ? false : undefined,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: liveInterval ? 0 : undefined,
  });
  useRefetchOnLiveResume(
    query,
    backend &&
      Boolean(questId || window) &&
      auth.ready &&
      !waitingForAuthenticatedSession &&
      Boolean(liveInterval),
    QUEST_LIVE_RESUME_MIN_AGE_MS,
  );

  if (!backend) {
    return {
      ...idleRefreshState,
      rows: fixtureQuestLeaderboardRows,
      status: "fixtures",
      usesFixture: true,
    };
  }
  if (invalidAuthenticatedSession) {
    return {
      ...idleRefreshState,
      rows: [],
      status: "error",
      usesFixture: false,
    };
  }
  const refresh = refreshState(query);
  // With a named quest the window is not the address, so its absence is not a
  // reason to sit in "loading" forever.
  if ((!questId && !window) || (query.isPending && query.data === undefined)) {
    return {
      ...refresh,
      rows: [],
      status: "loading",
      usesFixture: false,
    };
  }
  if (query.isError && query.data === undefined) {
    return {
      ...refresh,
      rows: [],
      status: "error",
      usesFixture: false,
    };
  }
  return {
    ...refresh,
    // Same branch for both addresses: the live bundle wraps the board in
    // `leaderboard`, the public read returns it bare.
    rows: mapQuestLeaderboardRows(
      useLiveBundle ? questLiveRankLeaderboardPayload(query.data) : query.data,
    ),
    status: "ready",
    usesFixture: false,
  };
}

export type MyQuestRankResult = {
  data: QuestMyRankValues;
  scoring: QuestScoring | null;
  status: QuestResourceStatus;
} & QuestRefreshState;

export function useMyQuestRank(
  window: QuestWindow | null,
  options: QuestLiveQueryOptions = {},
): MyQuestRankResult {
  const env = useMemo(() => getMobileEnv(), []);
  const backend = env.accountDataSource === "backend";
  const auth = useAuthGuardSession();
  const session = useMobileSessionSnapshot();
  const sessionScope = resolveQuestSessionScope(session);
  const requestIdentity = useMemo(
    () => resolveMobileSessionIdentity(session),
    [session?._id, session?.access_token],
  );
  const liveBundlePolicy = Boolean(
    questLiveRefetchInterval(options.scoring, true),
  );
  const waitingForAuthenticatedSession =
    auth.ready &&
    auth.isAuthed &&
    (sessionScope === null || requestIdentity === null);
  const invalidAuthenticatedSession =
    waitingForAuthenticatedSession && session !== null;
  const useLiveBundle =
    liveBundlePolicy &&
    auth.ready &&
    auth.isAuthed &&
    sessionScope !== null &&
    requestIdentity !== null;
  // A named quest answers with the same bundle shape either way, so the by-id
  // read serves both branches below.
  const questId =
    namedCustomerQuestId(options.questId) ??
    namedCustomerQuestId(window?.questId);
  const query = useQuery<unknown, Error>({
    enabled:
      backend &&
      (questId ? true : !!window) &&
      auth.ready &&
      auth.isAuthed &&
      !waitingForAuthenticatedSession,
    queryFn: async () => {
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client) throw new Error("Quest session store is unavailable.");
      if (questId) {
        return fetchQuestBundleForQuest(client, questId, requestIdentity!);
      }
      return useLiveBundle
        ? fetchQuestLiveRankPayload(
            client,
            window as QuestWindow,
            requestIdentity!,
          )
        : fetchMyQuestRankPayload(
            client,
            window as QuestWindow,
            requestIdentity!,
          );
    },
    queryKey: questId
      ? [
          "quest-my-rank-by-id",
          env.apiUrl,
          questId,
          sessionScope ?? "session-pending",
        ]
      : useLiveBundle
        ? questLiveRankQueryKey(
            env.apiUrl,
            window,
            sessionScope ?? "session-pending",
          )
        : [
            "quest-my-rank",
            env.apiUrl,
            window?.startPath ?? null,
            window?.endPath ?? null,
            sessionScope ?? "session-pending",
          ],
    refetchInterval: (queryState) =>
      useLiveBundle
        ? false
        : questLiveRefetchInterval(
            options.scoring ?? mapQuestScoring(queryState.state.data),
            Boolean(options.active),
          ),
    refetchIntervalInBackground: false,
    refetchOnMount: liveBundlePolicy ? false : undefined,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: liveBundlePolicy ? 0 : undefined,
  });
  const scoring = options.scoring ?? mapQuestScoring(query.data);
  const liveInterval = questLiveRefetchInterval(
    scoring,
    Boolean(options.active),
  );
  useRefetchOnLiveResume(
    query,
    !useLiveBundle &&
      backend &&
      Boolean(questId || window) &&
      auth.ready &&
      auth.isAuthed &&
      !waitingForAuthenticatedSession &&
      Boolean(liveInterval),
    QUEST_LIVE_RESUME_MIN_AGE_MS,
  );
  const refresh = refreshState(query);

  if (!backend) {
    return {
      ...idleRefreshState,
      data: fixtureMyQuestRank,
      scoring: null,
      status: "fixtures",
    };
  }
  if (!auth.ready) {
    return {
      ...refresh,
      data: signedOutMyQuestRank,
      scoring,
      status: "loading",
    };
  }
  if (!auth.isAuthed) {
    return {
      ...idleRefreshState,
      data: signedOutMyQuestRank,
      scoring: null,
      status: "signed-out",
    };
  }
  if (invalidAuthenticatedSession) {
    return {
      ...idleRefreshState,
      data: signedOutMyQuestRank,
      scoring,
      status: "error",
    };
  }
  if ((!questId && !window) || (query.isPending && query.data === undefined)) {
    return {
      ...refresh,
      data: signedOutMyQuestRank,
      scoring,
      status: "loading",
    };
  }
  if (query.isError && query.data === undefined) {
    return {
      ...refresh,
      data: signedOutMyQuestRank,
      scoring,
      status: "error",
    };
  }
  return {
    ...refresh,
    data:
      mapMyQuestRank(
        questId || useLiveBundle
          ? questLiveRankMyRankPayload(query.data)
          : query.data,
      ) ?? signedOutMyQuestRank,
    scoring,
    status: "ready",
  };
}

export type MyQuestPointSumResult = {
  rows: QuestPointSumMonth[];
  status: QuestResourceStatus;
};

/**
 * Per-quest-window point totals for the signed-in user. Never fabricates bars —
 * fixtures / signed-out / error return an empty list so history can show an
 * honest empty state instead of another shopper's numbers.
 */
export function useMyQuestPointSumMonths(): MyQuestPointSumResult {
  const env = useMemo(() => getMobileEnv(), []);
  const backend = env.accountDataSource === "backend";
  const auth = useAuthGuardSession();
  const session = useMobileSessionSnapshot();
  const sessionScope = resolveQuestSessionScope(session);
  const requestIdentity = useMemo(
    () => resolveMobileSessionIdentity(session),
    [session?._id, session?.access_token],
  );
  const waitingForAuthenticatedSession =
    auth.ready &&
    auth.isAuthed &&
    (sessionScope === null || requestIdentity === null);
  const invalidAuthenticatedSession =
    waitingForAuthenticatedSession && session !== null;
  const query = useQuery<unknown, Error>({
    enabled:
      backend && auth.ready && auth.isAuthed && !waitingForAuthenticatedSession,
    queryFn: async () => {
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client) throw new Error("Quest session store is unavailable.");
      return fetchMyQuestPointSumPayload(client, requestIdentity!);
    },
    queryKey: [
      "quest-my-point-sum",
      env.apiUrl,
      sessionScope ?? "session-pending",
    ],
    retry: false,
  });

  if (!backend) return { rows: [], status: "fixtures" };
  if (!auth.ready || (waitingForAuthenticatedSession && session === null)) {
    return { rows: [], status: "loading" };
  }
  if (!auth.isAuthed) return { rows: [], status: "signed-out" };
  if (invalidAuthenticatedSession) return { rows: [], status: "error" };
  if (query.isPending) return { rows: [], status: "loading" };
  if (query.isError) return { rows: [], status: "error" };
  return {
    rows: mapMyQuestPointSumMonths(query.data),
    status: "ready",
  };
}

type QueryRefreshShape = {
  data: unknown;
  dataUpdatedAt: number;
  errorUpdatedAt: number;
  isError: boolean;
  isFetching: boolean;
  isPending: boolean;
  refetch: () => Promise<unknown>;
};

function refreshState(query: QueryRefreshShape): QuestRefreshState {
  return {
    lastSuccessfulAt: query.dataUpdatedAt > 0 ? query.dataUpdatedAt : null,
    refreshing:
      query.data !== undefined && query.isFetching && !query.isPending,
    retry: async () => {
      await query.refetch();
    },
    updateDelayed: query.data !== undefined && query.isError,
  };
}

/**
 * A focused Quest query already fetches on first mount. On a later hidden →
 * visible transition, refresh immediately even when the cached value is fresh
 * or the previous request failed. The cooldown applies only between
 * resume-triggered attempts, so focus thrashing cannot create an unbounded
 * request loop. Toggling active also resets React Query's interval from the
 * resume point.
 */
function useRefetchOnLiveResume(
  query: QueryRefreshShape,
  live: boolean,
  minimumAgeMs = 1_000,
): void {
  const wasLiveRef = useRef(false);
  const lastResumeAttemptAtRef = useRef(0);

  useEffect(() => {
    const resumed = live && !wasLiveRef.current;
    wasLiveRef.current = live;
    const now = Date.now();
    if (
      resumed &&
      questLiveResumeRefetchAllowed(
        lastResumeAttemptAtRef.current,
        now,
        minimumAgeMs,
      ) &&
      !query.isFetching
    ) {
      lastResumeAttemptAtRef.current = now;
      void query.refetch();
    }
  }, [live, minimumAgeMs, query.isFetching, query.refetch]);
}
