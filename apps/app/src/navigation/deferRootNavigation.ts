/**
 * Defer a root-stack navigation until the current tab scene has painted.
 *
 * `/profile` and Home both need this: navigating to a ROOT screen from inside
 * a `(tabs)` scene while that scene is still mounting leaves the tab blank.
 * `useEffect` alone is not late enough — it runs after this commit, but React
 * Navigation's own scene work lands in the frame after it, and a `replace`
 * inside that window is what produced the blank tab.
 *
 * This replaces `InteractionManager.runAfterInteractions`, which React Native
 * 0.86 deprecates ("refactor long tasks into smaller ones, and use
 * `requestIdleCallback` instead"). `requestIdleCallback` is the wrong tool for
 * a redirect — it can be starved indefinitely on a busy screen, so the member
 * would sit on a tab that is supposed to have moved on. Two animation frames
 * are bounded, ordered and cancellable, which is all the original call needed.
 *
 * @param run navigation to perform once the scene has settled.
 * @returns cancel function; call it from an effect cleanup so a screen that
 * unmounts first can never navigate.
 */
export function deferRootNavigation(run: () => void): () => void {
  let inner: number | undefined;
  const outer = requestAnimationFrame(() => {
    inner = requestAnimationFrame(run);
  });
  return () => {
    cancelAnimationFrame(outer);
    if (inner !== undefined) cancelAnimationFrame(inner);
  };
}
