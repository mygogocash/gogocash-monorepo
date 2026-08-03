import { captureHandledException } from "@mobile/observability/client";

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

/**
 * Notify every listener in `set`, isolating per-listener faults.
 *
 * Returns how many listeners accepted the notification without throwing —
 * i.e. how many are actually carrying the request forward. A caller that gets
 * `0` knows nothing is going to happen and must say so rather than assume a
 * remedy is on its way.
 *
 * Iterates a copy so a listener that unsubscribes mid-notification cannot skip
 * its neighbours. A throw is contained but never silent: these are the two
 * remedy paths out of a wall the member cannot otherwise leave, so a broken
 * subscriber has to reach diagnostics even though there is no recovery to
 * attempt inline.
 */
function notifyIsolated(
  set: ReadonlySet<() => void>,
  channel: "recheck" | "prompt",
): number {
  let notified = 0;
  for (const listener of [...set]) {
    try {
      listener();
      notified += 1;
    } catch (error) {
      captureHandledException(error, {
        feature: "legal-reacceptance",
        step: "notify-listener",
        channel,
      });
    }
  }
  return notified;
}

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
 * Fires automatically from the API client's 428 path, where there is no member
 * waiting on a specific answer, so the notified count is informational only.
 */
export function requestLegalAcceptanceRecheck(): number {
  return notifyIsolated(listeners, "recheck");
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
 *  - #1440 lifted the old "allowlisted paths are a silent no-op" limit: the
 *    gate now lets a *member-initiated* prompt cross `isLegalReacceptanceAllowedPath`
 *    (`/wallet`, `/withdraw`, `/profile`, `/legal/*`), because a guarded
 *    operation can 428 on those paths and the remedy button had nowhere to
 *    land. The recheck channel above is still a no-op there — that asymmetry is
 *    the point, and it is what keeps #1361's sticky dismissal from degrading
 *    into a nag.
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
 * Returns how many subscribers took the request. **Callers must branch on it.**
 * A member tapped a remedy button; if the answer is `0` — no gate mounted, or
 * every subscriber threw — then nothing is going to appear, and a caller that
 * tears its own wall down anyway leaves the member staring at the screen they
 * were trying to escape. That is the dead end #1398 exists to remove, so the
 * channel reports its reach instead of pretending every fire lands.
 *
 * A non-zero count means "a gate accepted the request", NOT "the prompt is on
 * screen": presentation is one async status refetch away, and that refetch can
 * fail. The gate owns that half — see its `promptRequested` handling, which
 * surfaces its own error state rather than falling back to silence.
 */
export function requestLegalAcceptancePrompt(): number {
  return notifyIsolated(promptListeners, "prompt");
}
