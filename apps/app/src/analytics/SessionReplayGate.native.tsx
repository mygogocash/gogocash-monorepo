/**
 * Native: session replay is web-only. Null component — the RN SDK constructor
 * in createPostHogClient.native must stay free of the replay enable flag.
 */
export function SessionReplayGate() {
  return null;
}
