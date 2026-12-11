"use client";

import React, { useCallback } from "react";
import toast from "react-hot-toast";

import { isClassicSkinOn, SKIN_COPY } from "@/redesign/classicSkin";

export default function CopyButton({
  value,
  label,
  title,
  iconClassName = "h-3.5 w-3.5",
}: {
  value: string | null | undefined;
  /** Optional visible text shown next to the icon (e.g. "Copy full name"). */
  label?: string;
  /** Optional tooltip; defaults to "Copy to clipboard". */
  title?: string;
  /** Tailwind size classes for the icon; defaults to a compact 14px glyph. */
  iconClassName?: string;
}) {
  const text = value == null ? "" : String(value);
  const handleCopy = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      navigator.clipboard.writeText(text).then(
        () => toast.success(`Copied: ${text}`, { duration: 1500 }),
        () => toast.error("Clipboard access denied", { duration: 1500 }),
      );
    },
    [text],
  );

  if (!text.trim()) return null;

  const name = title ?? (label ? label : "Copy to clipboard");
  const skin = isClassicSkinOn();
  const look = skin
    ? `${SKIN_COPY.base} ${label ? SKIN_COPY.text : SKIN_COPY.icon}`
    : `ml-1.5 inline-flex items-center rounded text-gray-400 hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-gray-700 dark:hover:text-gray-300 ${
        label ? "gap-1 px-1.5 py-0.5 text-xs font-medium" : "p-0.5"
      }`;
  return (
    <button
      onClick={handleCopy}
      title={name}
      // The classic skin names the icon-only button as the kit's copy does;
      // a title alone is not announced by every screen reader.
      aria-label={skin && !label ? name : undefined}
      className={look}
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 20 20"
        fill="currentColor"
        className={iconClassName}
      >
        <path d="M7 3.5A1.5 1.5 0 0 1 8.5 2h3.879a1.5 1.5 0 0 1 1.06.44l3.122 3.12A1.5 1.5 0 0 1 17 6.622V12.5a1.5 1.5 0 0 1-1.5 1.5h-1v-3.379a3 3 0 0 0-.879-2.121L10.5 5.379A3 3 0 0 0 8.379 4.5H7v-1Z" />
        <path d="M4.5 6A1.5 1.5 0 0 0 3 7.5v9A1.5 1.5 0 0 0 4.5 18h7a1.5 1.5 0 0 0 1.5-1.5v-5.879a1.5 1.5 0 0 0-.44-1.06L9.44 6.439A1.5 1.5 0 0 0 8.378 6H4.5Z" />
      </svg>
      {label ? <span>{label}</span> : null}
    </button>
  );
}
