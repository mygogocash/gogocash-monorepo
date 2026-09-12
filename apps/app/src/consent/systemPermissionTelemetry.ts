import type {
  SystemPermissionKind,
  SystemPermissionOutcomeValue,
} from "@gogocash/analytics-schema";

import { trackClientEvent } from "@mobile/analytics/bus";

/**
 * Cross-surface OS permission funnel (#2653 / epic #2646).
 *
 * Emits `system_permission_outcome` (PH-only, product_analytics consent).
 * `platform` is stamped by the analytics bus via GlobalSuperProperties.
 * No PII / no money-path fields.
 */

export type SystemPermissionOpenSettingsResult =
  | "opened"
  | "failed"
  | "unsupported";

export function trackSystemPermissionOutcome(input: {
  permission: SystemPermissionKind;
  outcome: SystemPermissionOutcomeValue;
  promptContext?: string;
  isReprompt?: boolean;
  openSettingsResult?: SystemPermissionOpenSettingsResult;
  openSettingsMethod?: string;
}): void {
  trackClientEvent("system_permission_outcome", {
    permission: input.permission,
    outcome: input.outcome,
    ...(input.promptContext !== undefined
      ? { prompt_context: input.promptContext }
      : {}),
    ...(input.isReprompt !== undefined
      ? { is_reprompt: input.isReprompt }
      : {}),
    ...(input.openSettingsResult !== undefined
      ? { open_settings_result: input.openSettingsResult }
      : {}),
    ...(input.openSettingsMethod !== undefined
      ? { open_settings_method: input.openSettingsMethod }
      : {}),
  });
}
