import { useEffect, useRef } from "react";

import type { GoLinkResolutionState } from "@mobile/features/useGoLinkResolution";
import { playHaptic } from "@mobile/lib/hapticMoment";

/**
 * GoGoLink's result haptic (haptic language, owner 2026-10-22): success when
 * the pasted link resolved to a matched shop, failure when it settled without
 * one. Both answers come back from the API (the server resolver, or the
 * catalog the client path reads), never from the paste check on the device.
 *
 * Once per resolution, and only for a resolution this hook saw start: the
 * resolution hook keeps the previous paste's status until its own effect
 * resets it to `loading`, so a reopened result must not replay that answer.
 * Fixtures mode (`live` false) resolves nothing and stays silent.
 */
export function useGoLinkResultHaptic(
  open: boolean,
  live: boolean,
  status: GoLinkResolutionState["status"],
): void {
  const phase = useRef<"idle" | "resolving" | "settled">("idle");
  useEffect(() => {
    if (!open || !live) {
      phase.current = "idle";
      return;
    }
    if (status === "loading") {
      phase.current = "resolving";
      return;
    }
    if (phase.current !== "resolving") return;
    phase.current = "settled";
    playHaptic(status === "matched" ? "saveLanded" : "saveFailed");
  }, [live, open, status]);
}
