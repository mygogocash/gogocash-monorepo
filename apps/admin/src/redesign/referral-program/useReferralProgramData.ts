"use client";

import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";

import apiClient from "@/lib/api";
import {
  getReferralInsights,
  getReferralReceipt,
  getReferrals,
} from "@/lib/api/adminModulesApi";

import {
  PROGRAMME_PATH,
  SAVE_TIMEOUT_MS,
  SaveNotConfirmedError,
  saveRefused,
  toProgramme,
  type Programme,
  type ProgrammeResponse,
  type SavePayload,
} from "./referralProgramModel";

/** Every read on this page sits under this key. */
const ROOT = ["admin", "referral-program"] as const;
const PROGRAMME_KEY = [...ROOT, "programme"] as const;
const LIST_KEY = [...ROOT, "list"] as const;

/** The four frames: GET /admin/referral-insights (viewer, Thailand only). */
export function useReferralInsights(range: string) {
  return useQuery({
    queryKey: [...ROOT, "insights", range],
    queryFn: () => getReferralInsights({ range }),
    retry: false,
  });
}

/** One page of referrals: GET /admin/referrals (viewer). The shown page stays while the next loads. */
export function useReferralList(page: number, limit: number, search: string) {
  return useQuery({
    queryKey: [...LIST_KEY, page, limit, search],
    queryFn: () => getReferrals({ page, limit, search }),
    placeholderData: keepPreviousData,
    retry: false,
  });
}

/** One referral, read only while it is open: GET /admin/referrals/:friendId/receipt (viewer). */
export function useReferralReceipt(friendId: string | null) {
  return useQuery({
    queryKey: [...ROOT, "receipt", friendId],
    queryFn: () => getReferralReceipt(friendId ?? ""),
    enabled: friendId !== null,
    retry: false,
  });
}

/** The rules, the bonus period and the pause: GET /point/admin-referral-programme (Super Admin only). */
export function useProgramme() {
  return useQuery({
    queryKey: PROGRAMME_KEY,
    queryFn: async () =>
      toProgramme(await apiClient.get<ProgrammeResponse>(PROGRAMME_PATH)),
    retry: false,
    // Every visit reads the server: the app's client would show a payouts state up to 30 minutes old.
    refetchOnMount: "always",
  });
}

/**
 * Reads the programme again. A read in flight is cancelled and started over;
 * with no page mounted the read is only marked stale, and the next visit reads
 * anyway (refetchOnMount "always"). Never awaited, so a slow read cannot hold
 * the save queue (#5244).
 */
function readAgain(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: PROGRAMME_KEY });
}

/** How many answers the programme read has taken so far (TanStack dataUpdateCount). */
function readMark(queryClient: QueryClient): number {
  return queryClient.getQueryState(PROGRAMME_KEY)?.dataUpdateCount ?? 0;
}

/** A read landed, or is running, since the save began: the save's answer may be older than it. */
function readSince(queryClient: QueryClient, mark: number): boolean {
  const state = queryClient.getQueryState(PROGRAMME_KEY);
  return (
    (state?.dataUpdateCount ?? 0) !== mark ||
    (state?.fetchStatus ?? "idle") !== "idle"
  );
}

/**
 * Numbers every save on the page as it starts, so a save's "not confirmed"
 * line and its late answer name the same save (#5281). The number stays in
 * the browser: it is never part of the request.
 */
let lastSave = 0;

/**
 * The save's answer, or SaveNotConfirmedError once SAVE_TIMEOUT_MS passed
 * with none (#5244). The request itself keeps running: the client takes no
 * timeout or signal (lib/api.ts request), and stopping the browser would not
 * stop a write the server already has. If it answers after the deadline,
 * whatever it answers, `onLateAnswer` runs once so the page reads again. The
 * error carries the save's number (#5281).
 */
function withDeadline<T>(
  request: Promise<T>,
  save: number,
  onLateAnswer: () => void,
): Promise<T> {
  let late = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      late = true;
      reject(new SaveNotConfirmedError(save));
    }, SAVE_TIMEOUT_MS);
  });
  void request.then(
    () => {
      if (late) onLateAnswer();
    },
    () => {
      if (late) onLateAnswer();
    },
  );
  return Promise.race([request, deadline]).finally(() => clearTimeout(timer));
}

/**
 * PATCH /point/admin-referral-programme (Super Admin only). The server answers
 * with the whole record as saved (referral-programme.service.ts save returns
 * getForAdmin), so the page shows that answer or a fresh read, never what it
 * sent.
 *
 * `onLateAnswer` hears that a save answered after its deadline, with the body
 * it sent (#5244 review R3) and the save's number, the one its
 * SaveNotConfirmedError carried (#5281): the page keeps that number in the
 * save's line, so a late answer never replaces a newer save's line. It runs
 * inside the request's own promise handler, after the mutation has settled
 * and with nothing awaiting it, so it can neither hold the queue nor delay
 * the read; callers only update the page's state. TanStack updates a queued
 * save's options in place until it starts (MutationObserver.setOptions), so
 * the callback is the one from the render current when the save started, not
 * when it was sent; every caller's callback only reaches stable state
 * setters, so either is safe.
 */
export function useSaveProgramme(
  onLateAnswer?: (payload: SavePayload, save: number) => void,
) {
  const queryClient = useQueryClient();
  return useMutation({
    // One queue for every save on this page (#5241). A save with no answer
    // leaves it after SAVE_TIMEOUT_MS, so it never holds Pause (#5244).
    scope: { id: "referral-programme" },
    onMutate: () => ({ mark: readMark(queryClient) }),
    mutationFn: async (payload: SavePayload) => {
      lastSave += 1;
      const save = lastSave;
      // #5263: the version the page shows, so a save made after another admin's is refused (409).
      // None known (no read yet, or the server sent none): the save goes unchecked, as before.
      const version =
        queryClient.getQueryData<Programme>(PROGRAMME_KEY)?.updatedAt;
      const request = apiClient.saveReferralProgramme<ProgrammeResponse>(
        // The client types the body as copy strings; the DTO takes these numbers, switches, days and nulls.
        (version
          ? { ...payload, expected_updated_at: version }
          : payload) as unknown as Record<string, string>,
      );
      const answer = await withDeadline(request, save, () => {
        readAgain(queryClient);
        onLateAnswer?.(payload, save);
      });
      return toProgramme(answer);
    },
    // These two run even after the page unmounts (TanStack Mutation.execute);
    // the callbacks given to mutate() do not. Neither awaits a read: the queue
    // moves on only once they return.
    onSuccess: (programme, _payload, context) => {
      if (readSince(queryClient, context.mark)) {
        // A read landed since this save began (the admin left and came back): it may be newer than this answer.
        readAgain(queryClient);
      } else {
        queryClient.setQueryData(PROGRAMME_KEY, programme);
      }
      // The table prints "N of <limit>", so a new limit must reach it.
      void queryClient.invalidateQueries({ queryKey: LIST_KEY });
    },
    onError: (error) => {
      // A refusal saved nothing. Anything else may have saved: read the record again.
      if (!saveRefused(error)) readAgain(queryClient);
    },
  });
}
