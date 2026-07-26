// Session-scoped "the app-open popup has had its turn" latch.
//
// Same singleton trick as `introModalSession` — React Native has no
// `sessionStorage`, so the flag lives for the JS process lifetime (one app
// session). Claimed by the FIRST AppOpenPopupModal that mounts; every later
// mount (a desktop <-> mobile branch swap on the home screen, a re-navigation
// back to home) is refused, so the popup set is shown at most once per session.

let slotClaimed = false;

/** True exactly once per app session; false for every subsequent caller. */
export function consumeAppOpenPopupSlot(): boolean {
  if (slotClaimed) {
    return false;
  }
  slotClaimed = true;
  return true;
}

export function resetAppOpenPopupSessionForTests(): void {
  slotClaimed = false;
}
