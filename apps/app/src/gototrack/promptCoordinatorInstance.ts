import { ApiError } from "@mobile/api/client";

import { createGoGoTrackPromptCoordinator } from "./promptCoordinator";
import type {
  GoGoTrackPromptCoordinator,
  GoGoTrackPromptCoordinatorState,
} from "./promptCoordinator";
import { openAffiliateDeeplink } from "./openAffiliateDeeplink";
import { syncBoundLiveActivityWithPromptState } from "./promptLiveActivityBridge";

type PromptCoordinatorApi = Parameters<
  typeof createGoGoTrackPromptCoordinator
>[0]["api"];

let coordinator: GoGoTrackPromptCoordinator | null = null;
let coordinatorAccountScope: string | null = null;
let observedAccountScope: string | null = null;
let coordinatorGeneration = 0;
const reactListeners = new Set<() => void>();

const defaultPromptCoordinatorSnapshot: GoGoTrackPromptCoordinatorState = {
  nativePromptActive: false,
  activePayload: null,
};

let cachedPromptCoordinatorSnapshot: GoGoTrackPromptCoordinatorState =
  defaultPromptCoordinatorSnapshot;

function syncCachedPromptCoordinatorSnapshot(): void {
  cachedPromptCoordinatorSnapshot =
    coordinator?.getState() ?? defaultPromptCoordinatorSnapshot;
}

function notifyReactSubscribers(): void {
  syncCachedPromptCoordinatorSnapshot();
  for (const listener of reactListeners) {
    listener();
  }
}

export function getGoGoTrackPromptCoordinator(): GoGoTrackPromptCoordinator | null {
  return coordinator;
}

export function getGoGoTrackPromptCoordinatorAccountScope(): string | null {
  return coordinatorAccountScope;
}

export function subscribeGoGoTrackPromptCoordinator(
  listener: () => void,
): () => void {
  reactListeners.add(listener);
  return () => {
    reactListeners.delete(listener);
  };
}

export function getGoGoTrackPromptCoordinatorSnapshot(): GoGoTrackPromptCoordinatorState {
  return cachedPromptCoordinatorSnapshot;
}

export function configureGoGoTrackPromptCoordinator(
  api: PromptCoordinatorApi,
  accountScope?: string,
): GoGoTrackPromptCoordinator {
  if (coordinator) {
    invalidateGoGoTrackPromptCoordinator();
  }

  const generation = coordinatorGeneration + 1;
  coordinatorGeneration = generation;
  let nextCoordinator: GoGoTrackPromptCoordinator;
  const assertStillCurrent = () => {
    if (
      coordinatorGeneration !== generation ||
      coordinator !== nextCoordinator ||
      (accountScope !== undefined && coordinatorAccountScope !== accountScope)
    ) {
      throw new ApiError(
        "GoGoTrack session changed before activation completed.",
        0,
        "SESSION_CHANGED",
      );
    }
  };

  nextCoordinator = createGoGoTrackPromptCoordinator({
    api: {
      async activate(request) {
        assertStillCurrent();
        const response = await api.activate(request);
        // Reset/account replacement can happen while /activate is in flight.
        // Rejecting after the response prevents an A deeplink from opening in
        // B even when a fixture/override API does not implement request pins.
        assertStillCurrent();
        return response;
      },
    },
    openUrl: (url) => openAffiliateDeeplink(url),
    onChange: () => {
      notifyReactSubscribers();
      if (!coordinator) {
        return;
      }
      syncBoundLiveActivityWithPromptState(coordinator.getState());
    },
  });
  coordinator = nextCoordinator;
  coordinatorAccountScope = accountScope ?? null;
  if (accountScope !== undefined) {
    observedAccountScope = accountScope;
  }
  notifyReactSubscribers();
  return nextCoordinator;
}

function invalidateGoGoTrackPromptCoordinator(): void {
  coordinatorGeneration += 1;
  coordinator = null;
  coordinatorAccountScope = null;
  cachedPromptCoordinatorSnapshot = defaultPromptCoordinatorSnapshot;
  for (const listener of reactListeners) {
    listener();
  }
  syncBoundLiveActivityWithPromptState(defaultPromptCoordinatorSnapshot);
}

/**
 * Invalidates process-global prompt state when the authenticated account scope
 * changes. Token refreshes for the same account intentionally preserve the
 * coordinator; logout and A -> B replacement discard payload/cooldown state.
 */
export function syncGoGoTrackPromptCoordinatorAccountScope(
  accountScope: string | null,
): void {
  if (observedAccountScope === accountScope) {
    return;
  }
  observedAccountScope = accountScope;
  if (coordinator) {
    invalidateGoGoTrackPromptCoordinator();
  }
}

export function resetGoGoTrackPromptCoordinatorForTests(): void {
  observedAccountScope = null;
  invalidateGoGoTrackPromptCoordinator();
}
