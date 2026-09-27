import { useCallback, useEffect, useRef, useState } from "react";

import { readGoGoPassUpsellCap, recordGoGoPassUpsellShown } from "./gogoPassUpsellCap";
import type { GoGoPassUpsellSurface } from "./gogoPassUpsellModel";

/**
 * Applies the weekly cap to one upsell row for the life of the screen.
 *
 * The cap is read once, the first time the row becomes eligible. When it is
 * open the impression is recorded and the row stays available for this visit,
 * so editing the amount (the row briefly ineligible, then eligible again)
 * never makes it flicker or count twice. Dismissing hides it and restarts the
 * week. Until the read answers, and whenever it fails, the row is hidden.
 */
export function useGoGoPassUpsellCap(
  surface: GoGoPassUpsellSurface,
  eligible: boolean,
  onShown?: () => void,
): { readonly dismiss: () => void; readonly visible: boolean } {
  const [state, setState] = useState<"unknown" | "open" | "closed">("unknown");
  const startedRef = useRef(false);
  const mountedRef = useRef(true);
  const onShownRef = useRef(onShown);
  onShownRef.current = onShown;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!eligible || startedRef.current) return;
    startedRef.current = true;
    void (async () => {
      const now = Date.now();
      if ((await readGoGoPassUpsellCap(surface, now)) !== "open") {
        if (mountedRef.current) setState("closed");
        return;
      }
      // Left the screen before the read answered: nothing was shown, nothing is spent.
      if (!mountedRef.current) return;
      await recordGoGoPassUpsellShown(surface, now);
      if (!mountedRef.current) return;
      setState("open");
      onShownRef.current?.();
    })();
  }, [eligible, surface]);

  const dismiss = useCallback(() => {
    setState("closed");
    void recordGoGoPassUpsellShown(surface, Date.now());
  }, [surface]);

  return { dismiss, visible: eligible && state === "open" };
}
