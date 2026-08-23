"use client";

import Link from "next/link";

import type { InvolveTrackingHopClass } from "@/types/api";

const COPY: Record<
  InvolveTrackingHopClass,
  { label: string; className: string }
> = {
  merchant: {
    label: "Merchant hop",
    className:
      "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200",
  },
  paused_interstitial: {
    label: "Paused hop",
    className:
      "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200",
  },
  identity_remap: {
    label: "Identity remap",
    className: "bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200",
  },
  unknown: {
    label: "Unknown hop",
    className: "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300",
  },
  never_probed: {
    label: "Never probed",
    className: "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400",
  },
};

export default function TrackingHopBadge({
  hopClass,
  offerId,
}: {
  hopClass?: InvolveTrackingHopClass | null;
  offerId?: number | string;
}) {
  if (!hopClass) return null;
  const copy = COPY[hopClass];
  const href = offerId
    ? `/brands/tracking-liveness?search=${encodeURIComponent(String(offerId))}`
    : "/brands/tracking-liveness";
  return (
    <Link
      href={href}
      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${copy.className}`}
    >
      {copy.label}
    </Link>
  );
}
