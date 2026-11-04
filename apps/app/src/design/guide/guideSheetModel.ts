/**
 * Where a sheet's panel starts as it opens, as a downward offset: below the
 * screen by its own height (a whole window while unmeasured) when it opens from
 * closed, or null to carry on from where it is when it reopens mid-exit.
 */
export function guideSheetOpenFrom({
  mounted,
  panelHeight,
  windowHeight,
}: {
  mounted: boolean;
  panelHeight: number;
  windowHeight: number;
}): number | null {
  if (mounted) return null;
  return panelHeight > 0 ? panelHeight : windowHeight;
}
