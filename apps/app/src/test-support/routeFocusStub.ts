import { useEffect } from "react";

/*
 * Test-only stand-in for expo-router's `useFocusEffect`, with a focus state a
 * test can flip. Mirrors the @react-navigation contract: the effect runs while
 * the screen is focused (at once on a focused mount), and its cleanup runs on
 * blur and on unmount. The shared expoRouterStub keeps a no-op
 * `useFocusEffect`; a test that needs focus behavior puts this one in its own
 * expo-router mock. Never bundled into the app.
 */

type FocusEffect = () => void | (() => void);

let focused = true;
const mountedScreens = new Set<() => void>();

export function useFocusEffectStub(effect: FocusEffect): void {
  useEffect(() => {
    let cleanup: (() => void) | undefined;
    let running = false;
    const sync = () => {
      if (focused && !running) {
        running = true;
        const result = effect();
        cleanup = typeof result === "function" ? result : undefined;
      } else if (!focused && running) {
        running = false;
        cleanup?.();
        cleanup = undefined;
      }
    };
    sync();
    mountedScreens.add(sync);
    return () => {
      mountedScreens.delete(sync);
      if (running) cleanup?.();
    };
  }, [effect]);
}

/** Blur (false) or focus (true) every mounted screen. Call inside act(). */
export function setRouteFocusedForTests(next: boolean): void {
  focused = next;
  for (const sync of [...mountedScreens]) sync();
}

export function resetRouteFocusForTests(): void {
  focused = true;
}
