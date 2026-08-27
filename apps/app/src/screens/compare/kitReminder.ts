import type { CompareKitRowKind } from "@mobile/screens/compare/kitCatalog";

export type CompareReminderKind = "shop" | "travel";

export const COMPARE_REMINDER_SHOP_MS = 24 * 60 * 60 * 1000;
export const COMPARE_REMINDER_TRAVEL_MS = 72 * 60 * 60 * 1000;

export function compareReminderWindowMs(kind: CompareReminderKind): number {
  return kind === "shop"
    ? COMPARE_REMINDER_SHOP_MS
    : COMPARE_REMINDER_TRAVEL_MS;
}

/** Packing → 24h shop window. Flight / hotel / airport grab → 72h travel. */
export function reminderKindForRow(
  kind: CompareKitRowKind,
): CompareReminderKind | null {
  if (kind === "packing") return "shop";
  if (
    kind === "flight" ||
    kind === "stay" ||
    kind === "transfer" ||
    kind === "local"
  ) {
    return "travel";
  }
  return null;
}

export type CompareReminderDecision =
  | { ok: true; kitSlug: string; windowMs: number }
  | { ok: false; reason: "already_scheduled" };

export function scheduleCompareKitReminder(args: {
  kitSlug: string;
  scheduledKitSlugs: readonly string[];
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

const scheduledKitSlugs = new Set<string>();

export function scheduledCompareKitSlugs(): string[] {
  return [...scheduledKitSlugs];
}

export function rememberCompareKitReminder(
  kitSlug: string,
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
  if (rowKinds.some((kind) => reminderKindForRow(kind) === "travel")) {
    return "travel";
  }
  return "shop";
}

export function resetCompareKitReminders(): void {
  scheduledKitSlugs.clear();
}
