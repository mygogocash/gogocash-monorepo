import { Redirect } from "expo-router";

// The single GoGoTrack page (design approved 2026-10-23) replaced the old
// setup, permissions and settings sub-pages; old links land on it.
export default function GoGoTrackPermissionsRedirect() {
  return <Redirect href="/gototrack" />;
}
