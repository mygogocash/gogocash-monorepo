/**
 * Moves focus to the control a label names. It is what a page passes the error
 * kit's `onFixField` when the field to fix is drawn by a part that gives out no
 * ref (`FormField`, the reason box of `ConfirmDialog`): the label is the handle.
 *
 * The label is the first one whose text starts with `labelText` ("Reason"
 * finds "Reason (required)"), inside an open dialog that holds one, else
 * anywhere on the page, so a dialog's field wins over a page field of the same
 * name. The control is the one the label's `for` points at, else the one inside
 * the label. With no such label or control, focus stays where it was.
 */
export function focusLabeled(labelText: string): void {
  const named = (root: ParentNode): HTMLLabelElement | undefined =>
    [...root.querySelectorAll("label")].find((label) =>
      (label.textContent ?? "").trim().startsWith(labelText),
    );
  const dialog = [...document.querySelectorAll('[role="dialog"]')].find(
    (box) => named(box) !== undefined,
  );
  const label = named(dialog ?? document);
  if (!label) return;
  const id = label.getAttribute("for");
  const control =
    (id ? document.getElementById(id) : null) ??
    label.querySelector("input, select, textarea");
  if (control instanceof HTMLElement) control.focus();
}
