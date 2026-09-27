import { useCallback, useEffect, useRef, useState } from "react";

import { readMembershipStoreOffering } from "./membershipOfferingReader";
import type { MembershipOfferingState } from "./membershipPaywallModel";

/*
 * Loads the store offering for the paywall once the member is admitted.
 *
 * `prepare` is the purchase hook's `preparePaywall`: it asks the server-coordinated
 * controller to configure the store SDK for this member (display only). The
 * offering is read only after that succeeds, so the paywall never prices from
 * an SDK bound to another account.
 *
 * A loaded offering is kept while `enabled` drops (the store sheet is open,
 * or the status is refreshing) so the plan card does not flicker; it reloads
 * on `retry`, or when the member or the server's product allowlist changes.
 */
export function useMembershipOffering({
  allowedProductIds,
  enabled,
  ownerKey,
  prepare,
}: {
  readonly allowedProductIds: readonly string[];
  readonly enabled: boolean;
  /** The server-issued RevenueCat id: trial eligibility is per subscriber. */
  readonly ownerKey: string | null;
  readonly prepare: () => Promise<boolean>;
}): { readonly retry: () => void; readonly state: MembershipOfferingState } {
  const allowKey = allowedProductIds.join("\n");
  // Whose offering this is: the subscriber and the allowlist it was read for.
  // Trial eligibility is per subscriber, so a held offering is shown only to
  // the scope that loaded it, never for one render to the next account.
  const scope = `${ownerKey ?? ""}\u0000${allowKey}`;
  const [held, setHeld] = useState<{
    readonly scope: string;
    readonly state: MembershipOfferingState;
  }>({ scope, state: { kind: "idle" } });
  const [attempt, setAttempt] = useState(0);
  const prepareRef = useRef(prepare);
  prepareRef.current = prepare;
  const settledKey = useRef<string | null>(null);
  const loadKey = `${scope}\u0000${attempt}`;

  useEffect(() => {
    if (!enabled || settledKey.current === loadKey) return;
    let active = true;
    let finished = false;
    setHeld({ scope, state: { kind: "loading" } });
    void (async () => {
      try {
        const prepared = await prepareRef.current();
        if (!prepared) throw new Error("The store could not be prepared for display.");
        const offering = await readMembershipStoreOffering({
          allowedProductIds: allowKey ? allowKey.split("\n") : [],
        });
        finished = true;
        if (!active) return;
        settledKey.current = loadKey;
        setHeld({ scope, state: { kind: "ready", offering } });
      } catch {
        finished = true;
        if (!active) return;
        settledKey.current = loadKey;
        setHeld({ scope, state: { kind: "error" } });
      }
    })();
    return () => {
      active = false;
      // Interrupted before it settled: the next enabled render loads again
      // instead of waiting on a result nobody will commit.
      if (!finished) {
        setHeld((current) =>
          current.state.kind === "loading"
            ? { scope: current.scope, state: { kind: "idle" } }
            : current,
        );
      }
    };
  }, [allowKey, enabled, loadKey, scope]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const state: MembershipOfferingState =
    held.scope === scope ? held.state : enabled ? { kind: "loading" } : { kind: "idle" };
  return { retry, state };
}
