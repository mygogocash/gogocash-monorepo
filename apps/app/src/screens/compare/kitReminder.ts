import type {
  CompareKitRowKind,
  CompareKitSlug,
} from "@mobile/screens/compare/kitCatalog";

export type CompareReminderKind = "shop" | "travel";

export const COMPARE_REMINDER_SHOP_MS = 24 * 60 * 60 * 1000;
export const COMPARE_REMINDER_TRAVEL_MS = 72 * 60 * 60 * 1000;

export const COMPARE_REMINDER_WINDOW_MS = {
  shop: COMPARE_REMINDER_SHOP_MS,
  travel: COMPARE_REMINDER_TRAVEL_MS,
} as const satisfies Record<CompareReminderKind, number>;

export function compareReminderWindowMs(kind: CompareReminderKind): number {
  return COMPARE_REMINDER_WINDOW_MS[kind];
}

/** Packing → 24h shop window. Flight / hotel / airport grab → 72h travel. */
export const REMINDER_KIND_BY_ROW = {
  packing: "shop",
  flight: "travel",
  stay: "travel",
  transfer: "travel",
  local: "travel",
  leave_home: null,
  activity: null,
  return_home: null,
  exclusion: null,
} as const satisfies Record<CompareKitRowKind, CompareReminderKind | null>;

export function reminderKindForRow(
  kind: CompareKitRowKind,
): CompareReminderKind | null {
  return REMINDER_KIND_BY_ROW[kind];
}

export type CompareReminderDecision =
  | { ok: true; kitSlug: CompareKitSlug; windowMs: number }
  | { ok: false; reason: "already_scheduled" };

export function scheduleCompareKitReminder(args: {
  kitSlug: CompareKitSlug;
  scheduledKitSlugs: readonly CompareKitSlug[];
  kind: CompareReminderKind;
}): CompareReminderDecision {
  if (args.scheduledKitSlugs.includes(args.kitSlug)) {
    return { ok: false, reason: "already_scheduled" };
  }
  return {
    ok: true,
    kitSlug: args.kitSlug,
    windowMs: compareReminderWindowMs(args.kind),
  };
}

const scheduledKitSlugs = new Set<CompareKitSlug>();

export function scheduledCompareKitSlugs(): readonly CompareKitSlug[] {
  return [...scheduledKitSlugs];
}

export function rememberCompareKitReminder(
  kitSlug: CompareKitSlug,
  kind: CompareReminderKind,
): CompareReminderDecision {
  const decision = scheduleCompareKitReminder({
    kitSlug,
    scheduledKitSlugs: [...scheduledKitSlugs],
    kind,
  });
  if (decision.ok) {
    scheduledKitSlugs.add(kitSlug);
  }
  return decision;
}

export function defaultReminderKindForKit(
  rowKinds: readonly CompareKitRowKind[],
): CompareReminderKind {
  const mapped = rowKinds.map((kind) => reminderKindForRow(kind));
  if (mapped.includes("travel")) return "travel";
  if (mapped.includes("shop")) return "shop";
  return "shop";
}

export function resetCompareKitReminders(): void {
  scheduledKitSlugs.clear();
}
