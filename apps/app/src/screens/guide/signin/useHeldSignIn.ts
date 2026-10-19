import { useCallback, useEffect, useRef, useState } from "react";

/** If the sheet's dismissal is never reported, go ahead after this long anyway. */
export const HELD_SIGN_IN_FALLBACK_MS = 800;

/**
 * The sign-in held behind the agree sheet. On iOS the held sign-in waits until
 * the sheet has fully left the screen: native sign-in (the LINE SDK's Safari
 * page, Firebase's reCAPTCHA) presents on the top view controller, and while
 * the sheet is still fading out UIKit refuses that presentation, so the
 * sign-in hangs on a spinner. Elsewhere it runs at once, as before.
 *
 * `waitForDismiss` is Platform.OS === "ios"; React Native reports a modal's
 * dismissal (Modal onDismiss) on iOS only.
 */
export function useHeldSignIn<T>({
  run,
  waitForDismiss,
}: {
  run: (action: T) => void;
  waitForDismiss: boolean;
}) {
  const [held, setHeld] = useState<T | null>(null);
  const [open, setOpen] = useState(false);
  const accepted = useRef<T | null>(null);
  const fallback = useRef<ReturnType<typeof setTimeout> | null>(null);
  const runRef = useRef(run);
  runRef.current = run;

  const clearFallback = () => {
    if (fallback.current) clearTimeout(fallback.current);
    fallback.current = null;
  };

  const release = useCallback(() => {
    clearFallback();
    const action = accepted.current;
    accepted.current = null;
    setHeld(null);
    if (action) runRef.current(action);
  }, []);

  useEffect(() => clearFallback, []);

  const hold = useCallback((action: T) => {
    setHeld(action);
    setOpen(true);
  }, []);

  const accept = useCallback(() => {
    if (held == null) return;
    if (!waitForDismiss) {
      setOpen(false);
      setHeld(null);
      runRef.current(held);
      return;
    }
    accepted.current = held;
    setOpen(false);
    clearFallback();
    fallback.current = setTimeout(release, HELD_SIGN_IN_FALLBACK_MS);
  }, [held, release, waitForDismiss]);

  const close = useCallback(() => {
    clearFallback();
    accepted.current = null;
    setOpen(false);
    // Nothing waits on a cancel, so the sheet can go at once on every platform.
    setHeld(null);
  }, []);

  return {
    accept,
    close,
    held,
    hold,
    /** Pass to the sheet's Modal onDismiss. */
    onDismissed: release,
    open,
  };
}
