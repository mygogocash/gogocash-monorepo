/**
 * Marks an open part that closes itself on Escape: ReportProblem's panel, a
 * CountryPicker's list, a RangeToggle's custom range. The kit's `Dialog`
 * handles Escape in the capture phase, before any part inside it, so without
 * this mark Escape in an open panel closed the whole dialog and lost its
 * draft (#5710 E3 review round 1, M2). With it, Escape closes the part, and
 * the next Escape closes the dialog.
 *
 * Set it only while the part is open (`data-owns-escape={open ? "" : undefined}`),
 * on an element that holds every control of the part, and handle Escape there.
 */
const OWNS_ESCAPE_ATTRIBUTE = "data-owns-escape";

/** Whether a key pressed on `target` belongs to an open part inside `within` that closes on Escape. */
export function escapeOwnedWithin(
  target: EventTarget | null,
  within: Element,
): boolean {
  if (!(target instanceof Element)) return false;
  const owner = target.closest(`[${OWNS_ESCAPE_ATTRIBUTE}]`);
  return owner !== null && owner !== within && within.contains(owner);
}
