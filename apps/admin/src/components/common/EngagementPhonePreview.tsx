"use client";

import { useState, type ReactNode } from "react";
import { ControlButton } from "@/components/ui/control/Control";

/** A local member-theme preview; it never changes the admin theme or draft. */
export default function EngagementPhonePreview({
  children,
}: {
  children: (isDark: boolean) => ReactNode;
}) {
  const [isDark, setIsDark] = useState(false);
  return (
    <div className="mt-3 space-y-3">
      <div role="group" aria-label="Preview theme" className="flex gap-2">
        {([false, true] as const).map((dark) => (
          <ControlButton
            key={String(dark)}
            role={isDark === dark ? "primary" : "secondary"}
            size="S"
            aria-pressed={isDark === dark}
            onClick={() => setIsDark(dark)}
          >
            {dark ? "Dark" : "Light"}
          </ControlButton>
        ))}
      </div>
      <div
        data-testid="engagement-phone-preview"
        data-theme={isDark ? "dark" : "light"}
        className="relative mx-auto w-full max-w-80 overflow-hidden rounded-3xl border-4 p-3"
        style={{
          background: isDark ? "#101814" : "#F5F8F6",
          color: isDark ? "#F1FFF9" : "#172D25",
          borderColor: "#59665F",
        }}
      >
        <div
          aria-hidden="true"
          className="mx-auto mb-5 h-1 w-12 rounded-full"
          style={{ background: "currentColor" }}
        />
        {children(isDark)}
        <div
          aria-hidden="true"
          className="mx-auto mt-5 h-1 w-20 rounded-full"
          style={{ background: "currentColor" }}
        />
      </div>
      <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
        Preview only. Changes reach members after you save.
      </p>
    </div>
  );
}
