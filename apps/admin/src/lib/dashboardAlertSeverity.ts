import type { DashboardAlertSeverity } from "@/types/api";

/**
 * Tile classes for an Action Center alert, paired light + dark.
 *
 * Lives in `lib/` rather than inline in the component for the same reason as
 * `adminPayoutStatus.ts` / `couponStatus.ts` / `bannerSlotStatus.ts`: a class map
 * in a module is assertable by a plain string test, whereas one nested in a
 * component is only reachable through a render.
 *
 * These are bordered ALERT surfaces, not badges, so they use the alert-weight
 * dark treatment (`dark:bg-*-950/30` + `dark:text-*-200`, as in
 * `ExecutiveSummary`'s error banner) rather than the badge-weight one
 * (`dark:bg-*-500/15` + `dark:text-*-400`, as in `adminPayoutStatus`). Both
 * conventions are live in this codebase; picking by surface size keeps them
 * distinguishable.
 *
 * The tile body inherits its ink from the `text-*` token here, so the dark ink
 * has to be part of the same string.
 */
export function dashboardAlertSeverityClass(
  severity: DashboardAlertSeverity,
): string {
  switch (severity) {
    case "high":
      return "border-error-200 bg-error-50 text-error-800 dark:border-error-800 dark:bg-error-950/30 dark:text-error-200";
    case "medium":
      return "border-warning-200 bg-warning-50 text-warning-800 dark:border-warning-800 dark:bg-warning-950/30 dark:text-warning-200";
    case "low":
      return "border-gray-200 bg-gray-50 text-gray-800 dark:border-gray-800 dark:bg-white/[0.04] dark:text-gray-200";
    default: {
      const _exhaustive: never = severity;
      return _exhaustive;
    }
  }
}
