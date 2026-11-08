import type { ReactNode } from "react";

/**
 * A sign-in page's own failure, in its words: an alert in the danger colour,
 * the line the redesigned auth pages draw. The classic auth forms draw it
 * too, so a failure reads the same on both (#5705, #5807 review round 1).
 */
export default function AuthAlert({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="font-ggc text-ggc-body text-ggc-danger m-0">
      {children}
    </p>
  );
}
