import type { ReactNode } from "react";
import { ScrollView } from "react-native";

/** The new design's page side edge (GUIDE_EDGE). */
const DEFAULT_EDGE = 16;

/**
 * A sideways row that runs off the right edge of the page (logo, card, coupon
 * and chip rows). The scroller is pulled out past the page's side padding and
 * pads its end by the same amount, so it scrolls from the screen edge, the next
 * item peeks past it, and the last item still ends one edge from it.
 *
 * One component for every such row, so a row with more items than fit never
 * ends up as a plain flex row that clips and cannot swipe (founder report
 * 2026-11-08: Home's favourite shops showed four at most and did not swipe).
 */
export function SideScrollRow({
  children,
  edge = DEFAULT_EDGE,
  gap,
  testID,
}: {
  children: ReactNode;
  /** The page's side padding the row bleeds through: 16 on new-design pages, 24 on the bank Home. */
  edge?: number;
  /** Space between items. */
  gap: number;
  testID?: string;
}) {
  return (
    <ScrollView
      contentContainerStyle={{ gap, paddingRight: edge }}
      horizontal
      showsHorizontalScrollIndicator={false}
      style={{ marginRight: -edge }}
      testID={testID}
    >
      {children}
    </ScrollView>
  );
}
