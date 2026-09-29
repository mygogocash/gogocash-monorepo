import { useCallback, useEffect, useRef, useState } from "react";

import {
  isCompleteInviteCode,
  lookUpInviter,
  normalizeInviteCode,
  type InviterCard,
} from "@mobile/auth/inviterLookup";
import {
  captureReferralId,
  peekPendingReferralId,
} from "@mobile/auth/pendingReferral";
import { getMobileEnv } from "@mobile/config/env";

/** Long enough that a six-character code is typed, short enough to feel live. */
const WELCOME_INVITE_LOOKUP_DEBOUNCE_MS = 400;

/*
 * Welcome v2 invite state: the same rules as the legacy InviteCodeField, lifted
 * to the screen so the "{name} invited you" banner can sit at the top of the
 * form while the code field waits, collapsed, further down.
 *
 * - An invite link opens the field with its code already in it, and the lookup
 *   runs exactly as for a typed code (one path, not two).
 * - A found code is written into the SAME store the link writes to, so every
 *   sign-in method picks it up.
 * - It never blocks signing up: a wrong code, a slow network or no answer and
 *   the member carries on.
 *
 * Inert (no reads, no lookups) while `enabled` is false.
 */
export function useWelcomeInviteCode(enabled: boolean) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [checking, setChecking] = useState(false);
  const [inviter, setInviter] = useState<InviterCard | null>(null);
  const [missed, setMissed] = useState(false);
  // Guards a late answer from overwriting a newer one (a typo fix fires a
  // second lookup while the first is still in flight).
  const requestRef = useRef(0);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    let alive = true;
    void peekPendingReferralId().then((pending) => {
      const code = normalizeInviteCode(pending ?? "");
      if (!alive || !isCompleteInviteCode(code)) {
        return;
      }
      setTyped(code);
      setOpen(true);
    });
    return () => {
      alive = false;
    };
  }, [enabled]);

  const code = normalizeInviteCode(typed);
  const ready = isCompleteInviteCode(code);

  useEffect(() => {
    if (!enabled || !open) {
      return;
    }
    if (!ready) {
      setChecking(false);
      setInviter(null);
      setMissed(false);
      return;
    }
    const ticket = ++requestRef.current;
    setChecking(true);
    setMissed(false);
    const timer = setTimeout(() => {
      void lookUpInviter({ apiUrl: getMobileEnv().apiUrl, code }).then(
        (found) => {
          if (ticket !== requestRef.current) {
            return;
          }
          setChecking(false);
          setInviter(found);
          setMissed(!found);
          if (found) {
            captureReferralId(code);
          }
        },
      );
    }, WELCOME_INVITE_LOOKUP_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [code, enabled, open, ready]);

  const toggle = useCallback(() => setOpen((was) => !was), []);

  return {
    open,
    toggle,
    typed,
    onChangeText: setTyped,
    checking,
    inviterName: inviter?.username ?? null,
    missed,
  };
}
