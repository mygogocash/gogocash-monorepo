import { useCallback, useEffect, useRef, type Ref } from "react";

import { refusalWords } from "./refusal";

/**
 * A read the server refused (a 403, `isRefusal`), drawn the same on every
 * redesign page (#5363): the server's words, or the plain no-permission line
 * when it sent none, in one grey `body` line. It is announced as an alert, as
 * Could not load is, and carries no Try again, since trying again cannot
 * change a refusal; it is never the danger colour, which goes with Could not
 * load and its Try again. It can take focus (`tabIndex={-1}`), so focus lands
 * on it when a refusal takes Try again away (`useRefusalFocus`).
 */
export default function RefusalLine({
  error,
  about,
  ref,
}: {
  /** What the read failed with: a 403 in either shape `isRefusal` reads. */
  error: unknown;
  /** What was refused, read first and not drawn: "Could not load the withdrawal totals." (#5710). */
  about?: string;
  ref?: Ref<HTMLParagraphElement>;
}) {
  return (
    <p
      ref={ref}
      role="alert"
      tabIndex={-1}
      className="text-ggc-body text-ggc-ink-muted m-0"
    >
      {about ? <span className="sr-only">{`${about} `}</span> : null}
      {refusalWords(error)}
    </p>
  );
}

/**
 * Where focus goes when a refusal takes Try again away (rule 8, #5363). Call
 * `retried` from Try again and put `ref` on the `RefusalLine`. When the read
 * then comes back refused, the pressed button is gone, so focus moves to the
 * refusal's words instead of falling to the page body, or from the main panel
 * where `KeepFocus` parked it while the read ran. Focus the admin has moved
 * since stays where it is, and a refusal on the first read takes none:
 * nothing was pressed.
 */
export function useRefusalFocus(refused: boolean) {
  // Try again was pressed and has not met a refusal since.
  const pressed = useRef(false);
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!refused || !pressed.current) return;
    pressed.current = false;
    const active = document.activeElement;
    const line = ref.current;
    // Focus that fell to the body, or that `KeepFocus` parked on the page's
    // main panel while the read ran (the pressed Try again had gone), was
    // never moved by the admin: it goes on to the refusal (#7479 review).
    const parked =
      active === null ||
      active === document.body ||
      (active.tagName === "MAIN" && active.contains(line));
    if (parked) line?.focus();
  }, [refused]);
  const retried = useCallback(() => {
    pressed.current = true;
  }, []);
  return { ref, retried };
}
