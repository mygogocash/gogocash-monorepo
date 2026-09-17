/**
 * Light-dismiss for <dialog closedby="any">.
 *
 * `closedby` is Limited availability (no Safari). When the engine does not
 * expose `closedBy`, a click whose target is the dialog element itself and
 * whose coordinates fall outside the content box is a backdrop click.
 * Chrome Modern Web Guidance: light-dismiss-a-dialog.
 */

type ContentBox = {
  getBoundingClientRect: () => Pick<
    DOMRect,
    "top" | "left" | "width" | "height"
  >;
};

export function shouldLightDismissDialog(
  dialog: ContentBox,
  event: { clientX: number; clientY: number },
  eventTargetIsDialog: boolean,
): boolean {
  if (!eventTargetIsDialog) return false;
  const rect = dialog.getBoundingClientRect();
  const insideContent =
    rect.top <= event.clientY &&
    event.clientY <= rect.top + rect.height &&
    rect.left <= event.clientX &&
    event.clientX <= rect.left + rect.width;
  return !insideContent;
}
