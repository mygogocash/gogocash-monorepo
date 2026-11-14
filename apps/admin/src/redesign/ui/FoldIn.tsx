import type { ReactNode } from "react";

import { FOLD_IN } from "./interactiveMotion";

/**
 * A box folding open, the customer app's accordion feel (owner's pick of
 * 14 Nov 2026, "Like the app"): the content unfolds from its top edge and
 * fades in on duration-fold and ease-glide (the `ggc-fold-in` keyframes),
 * while the caller turns its arrow with `TURN`. Transform and opacity only,
 * so nothing is laid out twice. Plain CSS, so the motion library stays off a
 * page's first load. Reduced motion fades it in on the micro duration.
 */
export default function FoldIn({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div data-ggc-fold="" className={`${FOLD_IN} ${className ?? ""}`.trim()}>
      {children}
    </div>
  );
}
