const SOURCE_LABELS: Record<string, string> = {
  involve: "Involve",
  involve_xtra_click: "Involve Xtra (tap)",
  optimise: "Optimise",
  accesstrade: "AccessTrade",
};

/** Readable name for a tracking link's `source`; unknown values pass through. */
export function trackingLinkSourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? source;
}
