import ThemeTogglerTwo from "@/components/common/ThemeTogglerTwo";
import React from "react";

export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    // One box, one height source. The body already guarantees a full-viewport
    // minimum; re-asserting `min-h-screen` on nested children here stacked a
    // second viewport height on top of the body's padding, so the page always
    // overflowed by that padding no matter how short the form was.
    <div className="relative z-1 flex min-h-[calc(100dvh-var(--app-top-inset,0px))] w-full flex-col items-center justify-center bg-white p-4 sm:p-6 dark:bg-gray-900">
      {children}
      <div className="fixed right-4 bottom-4 z-50 p-2 sm:right-6 sm:bottom-6">
        <ThemeTogglerTwo />
      </div>
    </div>
  );
}
