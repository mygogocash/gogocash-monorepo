import { useCallback, useRef, useState } from "react";

import type {
  GoGoTrackActivationRequest,
  GoGoTrackActivationResponse,
  GoGoTrackDetectionRequest,
  GoGoTrackDetectionResponse,
} from "./api";
import type { GoGoTrackDetector } from "./detector";
import {
  createGoGoTrackSession,
  type GoGoTrackSession,
  type GoGoTrackSessionState,
} from "./session";
import { trackGoGoTrackSettingsReturnedWithoutGrant } from "./telemetry";

export type GoGoTrackHookApi = {
  detect(request: GoGoTrackDetectionRequest): Promise<GoGoTrackDetectionResponse>;
  activate?(
    request: GoGoTrackActivationRequest,
  ): Promise<GoGoTrackActivationResponse>;
};

export type UseGoGoTrackOptions = {
  detector: GoGoTrackDetector;
  api: GoGoTrackHookApi;
  appVersion?: string;
  /**
   * #973 — Android packages of the enabled merchant catalogue. The runner
   * uploads a foreground package only when it appears here, so a member opening
   * a banking, health or dating app produces no request at all.
   *
   * FAILS CLOSED: while the catalogue is loading, or if its fetch failed, this
   * is empty and nothing is uploaded. Detecting nothing is a recoverable
   * product gap; uploading an unbounded app-usage log is not, and it would make
   * the store privacy contract and the Play declaration untrue.
   */
  merchantPackages: readonly string[];
};

export type RefreshPermissionOptions = {
  /**
   * Set by AppState "active" handlers: this re-read is the app returning to the
   * foreground, so a still-denied result after a settings request is a drop-off.
   */
  fromForeground?: boolean;
};

/**
 * Thin React wrapper over `createGoGoTrackSession`: owns the session for the
 * component's lifetime and re-renders on every session state change. The
 * detector + api are injected (the screen passes the live `gototrackDetector`
 * and the authed GoGoTrack api), which also keeps this hook free of any native
 * import so it mounts cleanly under the react-native-web render harness.
 */
export function useGoGoTrack(options: UseGoGoTrackOptions) {
  const sessionRef = useRef<GoGoTrackSession | null>(null);
  const onChangeRef = useRef<() => void>(() => {});
  // The session is built once and never recreated, but the merchant catalogue
  // arrives asynchronously — so the predicate handed to it must read live data
  // rather than close over a snapshot, or it would stay permanently empty and
  // detection would never fire. A ref refreshed each render keeps the function
  // identity stable while the contents stay current.
  const merchantPackagesRef = useRef<Set<string>>(new Set());
  merchantPackagesRef.current = new Set(options.merchantPackages);

  if (sessionRef.current === null) {
    sessionRef.current = createGoGoTrackSession({
      detector: options.detector,
      api: options.api,
      appVersion: options.appVersion,
      isMerchantPackage: (packageName) =>
        merchantPackagesRef.current.has(packageName),
      onChange: () => onChangeRef.current(),
    });
  }
  const session = sessionRef.current;

  const [state, setState] = useState<GoGoTrackSessionState>(() => session.getState());
  onChangeRef.current = () => setState(session.getState());

  // Drop-off signal for the PostHog setup survey. `requestPermission` hands the
  // user to Android Settings and marks an attempt outstanding. The drop-off
  // check runs only when the caller says the re-read is the app returning to
  // the foreground (`refreshPermission({ fromForeground: true })`, passed by the
  // AppState "active" handlers): if that re-read is still denied, the user left
  // without granting — emit once and clear. Mount-time and other refreshes use
  // the default and never emit. Lives here so every surface using this hook
  // inherits it; the marker is per hook instance, so only the surface that made
  // the request can emit (two surfaces on one screen yield one event).
  const requestAttemptsRef = useRef(0);
  const attemptOutstandingRef = useRef(false);

  const requestPermission = useCallback(() => {
    requestAttemptsRef.current += 1;
    attemptOutstandingRef.current = true;
    return session.requestPermission();
  }, [session]);
  const refreshPermission = useCallback(
    async (refreshOptions?: RefreshPermissionOptions) => {
      const granted = await session.refreshPermission();
      if (granted) {
        attemptOutstandingRef.current = false;
      } else if (
        refreshOptions?.fromForeground === true &&
        attemptOutstandingRef.current
      ) {
        attemptOutstandingRef.current = false;
        trackGoGoTrackSettingsReturnedWithoutGrant({
          permissionType: "usage_access",
          attempts: requestAttemptsRef.current,
        });
      }
      return granted;
    },
    [session],
  );
  const start = useCallback(() => session.start(), [session]);
  const stop = useCallback(() => session.stop(), [session]);
  const poll = useCallback(() => session.poll(), [session]);
  const activate = useCallback(() => session.activate(), [session]);

  return {
    state,
    requestPermission,
    refreshPermission,
    start,
    stop,
    poll,
    activate,
  };
}
