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
    //
    // The page colour is the ggc one, which follows the day and night choice
    // (the computer's, or the saved one). The floating blue theme button is
    // gone (#5705, ux-audit P3-24): sign in sits outside the frame, and the
    // choice is made there once signed in.
    <div className="bg-ggc-page relative z-1 flex min-h-[calc(100dvh-var(--app-top-inset,0px))] w-full flex-col items-center justify-center p-4 sm:p-6">
      {children}
    </div>
  );
}
