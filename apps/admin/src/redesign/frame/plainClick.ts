import type { MouseEvent } from "react";

/**
 * A press that follows a link in this tab: the main button with no Cmd, Ctrl,
 * Shift or Alt held. Any other press opens a new tab or window, or downloads,
 * and the page here stays as it is, which is the test Next's Link makes before
 * it navigates. A menu or sheet stays open for those (#5707 review round 2 L2).
 */
export function isPlainClick(event: MouseEvent): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}
