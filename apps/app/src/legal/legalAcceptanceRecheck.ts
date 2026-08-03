/**
 * #1359 — a one-way "acceptance may have just become required" signal.
 *
 * `LegalReacceptanceGate` learns about a new Terms version from a 60s poll and
 * from AppState → active. The API enforces acceptance on every guarded request
 * (`terms-acceptance.guard.ts`). Between those two clocks sits a window — up to
 * a minute on native, and effectively the whole session on Expo web, where the
 * AppState transition the poll leans on does not fire the way it does on native
 * — in which `POST /involve/create-affiliate` answers 428
 * `TERMS_REACCEPTANCE_REQUIRED` while the gate still believes the member is
 * current.
 *
 * A member inside that window got the generic "Cashback tracking could not be
 * activated" wall: true, but it names neither the cause nor the remedy, and no
 * amount of retrying clears it. This channel lets the 428 collapse the window
 * on the spot, so the gate re-checks and renders the Terms instead.
 *
 * Deliberately not react-query: the gate owns this state in `useState` behind
 * its own `generation` counter, and rebuilding that as a query would rewrite
 * the logout, error, and grandfathering paths that already work.
 */
export type LegalAcceptanceRecheckListener = () => void;

const listeners = new Set<LegalAcceptanceRecheckListener>();

/** Subscribe to recheck requests. Returns an idempotent unsubscribe. */
export function subscribeLegalAcceptanceRecheck(
  listener: LegalAcceptanceRecheckListener,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Ask every subscriber to re-check acceptance now.
 *
 * Iterates a copy so a listener that unsubscribes during notification cannot
 * skip its neighbours, and isolates throws: this is the remedy path, so one
 * faulty subscriber must not be able to restore the dead end it removes.
 */
export function requestLegalAcceptanceRecheck(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // A subscriber's fault is not a reason to withhold the re-check from the
      // rest. Intentionally swallowed: there is no recovery to attempt here.
    }
  }
}

/**
 * #1398 — a second, separate one-way channel: **the member asked to see the
 * Terms prompt**.
 *
 * That sentence is the whole contract, and it is deliberately NOT "a 428
 * happened". The recheck channel above answers "is acceptance required?" and
 * the gate answers it honestly — including by staying quiet, because #1361 made
 * a dismissed reminder stay dismissed for that revision. This channel is the
 * one thing allowed to undo that dismissal, and only because a member tapped a
 * button that says so. Wire it to anything automatic and #1361's non-blocking
 * notice degrades into a nag on every guarded request.
 *
 * Its own listener set, not the recheck set: a subscriber of one must never be
 * notified by the other, or the two contracts collapse back into one.
 *
 * Known limits, for future callers:
 *  - Firing from a path in `isLegalReacceptanceAllowedPath` (`/wallet`,
 *    `/withdraw`, `/profile`, `/legal/*`) is a silent no-op — the gate's path
 *    guard runs before its dismissal check.
 *  - No replay buffer. A fire before the gate mounts (pre-`appReady`) is
 *    dropped, not queued.
 *  - Re-opening does not retract the decline already recorded server-side. A
 *    second dismissal writes a second `POST /legal-documents/terms/declines`
 *    row, which is correct for the audit trail.
 */
export type LegalAcceptancePromptListener = () => void;

const promptListeners = new Set<LegalAcceptancePromptListener>();

/** Subscribe to prompt requests. Returns an idempotent unsubscribe. */
export function subscribeLegalAcceptancePrompt(
  listener: LegalAcceptancePromptListener,
): () => void {
  promptListeners.add(listener);
  return () => {
    promptListeners.delete(listener);
  };
}

/**
 * The member asked to see the Terms prompt now. Member-initiated only.
 *
 * Same copy-iterate + per-listener isolation as the recheck channel, for the
 * same documented reason: this is the remedy path out of a wall the member
 * cannot otherwise leave, so one faulty subscriber must not restore the dead
 * end it removes.
 */
export function requestLegalAcceptancePrompt(): void {
  for (const listener of [...promptListeners]) {
    try {
      listener();
    } catch {
      // A subscriber's fault is not a reason to withhold the prompt from the
      // rest. Intentionally swallowed: there is no recovery to attempt here.
    }
  }
}
