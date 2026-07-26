// Session-scoped flag for the "Every Purchase Pays You Back" intro modal.
//
// React Native has no `sessionStorage`, so we mirror its semantics with a module-level singleton:
// the flag lives for the JS process lifetime (one app session) and is cleared once consumed.
// Set on a successful sign-in (CustomerAuthScreen) and read once when the home screen mounts.
//
// The home screen also mounts the app-open popup (AppOpenPopupModal), a second launch-time
// overlay. Two full-screen overlays at once is a broken screen, so the popup YIELDS to this
// modal: `isIntroModalOnScreen()` is the signal it reads, and `subscribeIntroModal` is how it
// learns the intro modal is gone and it may take the screen.

let introModalPending = false;
let introModalVisible = false;

const listeners = new Set<() => void>();

function notify(): void {
  // Copy first: a listener that unsubscribes during notification must not
  // mutate the set being iterated.
  for (const listener of [...listeners]) {
    listener();
  }
}

export function markIntroModalPending(): void {
  if (introModalPending) {
    return;
  }
  introModalPending = true;
  notify();
}

/**
 * Returns the pending state and clears it (show-once semantics).
 *
 * Deliberately does NOT notify: the caller is IntroAfterLoginModal, which is
 * about to publish itself visible in its mount effect. Waking subscribers in
 * between would flash a "nothing on screen" window the popup could race into.
 */
export function consumeIntroModalPending(): boolean {
  const pending = introModalPending;
  introModalPending = false;
  return pending;
}

/** Published by IntroAfterLoginModal as it shows and hides. */
export function setIntroModalOnScreen(visible: boolean): void {
  if (introModalVisible === visible) {
    return;
  }
  introModalVisible = visible;
  notify();
}

/** True while the intro modal is queued to show OR currently showing. */
export function isIntroModalOnScreen(): boolean {
  return introModalPending || introModalVisible;
}

export function subscribeIntroModal(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetIntroModalSessionForTests(): void {
  introModalPending = false;
  introModalVisible = false;
  listeners.clear();
}
