"use client";

import React from "react";
import { usePathname } from "next/navigation";

type PageTransitionProps = {
  children: React.ReactNode;
  /** "slide" = fade + slight slide up (default), "fade" = opacity only */
  variant?: "slide" | "fade";
  className?: string;
};

export default function PageTransition({
  children,
  variant = "slide",
  className = "",
}: PageTransitionProps) {
  const pathname = usePathname();
  const animationClass =
    variant === "fade" ? "page-transition-enter-fade" : "page-transition-enter";

  return (
    <div
      key={pathname}
      className={`${animationClass} ${className}`.trim()}
      // `inherit` copied the body's 100dvh verbatim, ignoring that the body
      // spends part of that box on --app-top-inset padding — so the child was
      // always taller than the space it sits in. Resolves to plain 100dvh
      // whenever the inset is 0, which is every production page.
      style={{ minHeight: "calc(100dvh - var(--app-top-inset, 0px))" }}
    >
      {children}
    </div>
  );
}
