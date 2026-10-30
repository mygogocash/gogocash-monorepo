import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";

import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import type { MobileSessionIdentity } from "@mobile/auth/session";
import { getMobileEnv } from "@mobile/config/env";

import {
  ACCOUNT_CLOSURE_PAYOUT_PATH,
  parseAccountClosurePayoutAnswer,
  type ClosurePayoutStepState,
} from "./accountClosurePayout";

/**
 * #3113 decision 17: the balance read behind the delete step's "Withdraw
 * first". Both delete pages start it in step 1, beside the GoGoPass check,
 * and never wait for it, so it can neither block nor slow a deletion. Any
 * failure reads as "could not check", never as a figure.
 *
 * Privacy: the answer lives only in this hook's state (no module cache, no
 * storage, no query cache), is read with the step owner's session, and is
 * dropped when the step closes, when the account changes and after the
 * deletion. Nothing is logged.
 */
export function useAccountClosurePayoutStep() {
  const [state, setState] = useState<ClosurePayoutStepState>({ kind: "idle" });
  // The member the open step belongs to; null while no step is open.
  const ownerRef = useRef<MobileSessionIdentity | null>(null);
  // Bumped by every read and reset, so an older read's late answer is dropped.
  const generationRef = useRef(0);
  const mountedRef = useRef(true);
  const seenFocusRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const read = useCallback(
    async (owner: MobileSessionIdentity): Promise<void> => {
      generationRef.current += 1;
      const generation = generationRef.current;
      ownerRef.current = owner;
      setState({ kind: "loading" });
      let next: ClosurePayoutStepState = { kind: "error" };
      try {
        const client = await getSharedMobileApiClient(getMobileEnv().apiUrl);
        if (client) {
          const answer = parseAccountClosurePayoutAnswer(
            await client.get(ACCOUNT_CLOSURE_PAYOUT_PATH, {
              expectedSessionIdentity: owner,
            }),
          );
          if (answer) next = { kind: "ready", answer };
        }
      } catch {
        // A failed read says "could not check": no figure, deleting still works.
      }
      if (mountedRef.current && generation === generationRef.current) {
        setState(next);
      }
    },
    [],
  );

  const reset = useCallback(() => {
    generationRef.current += 1;
    ownerRef.current = null;
    setState({ kind: "idle" });
  }, []);

  // Back from "Withdraw first" (or any page opened over this one) while the
  // step is open: read again. The first run is the screen's own mount.
  useFocusEffect(
    useCallback(() => {
      if (!seenFocusRef.current) {
        seenFocusRef.current = true;
        return undefined;
      }
      const owner = ownerRef.current;
      if (owner) void read(owner);
      return undefined;
    }, [read]),
  );

  return { read, reset, state };
}
