/**
 * Pure row model for the Account/Privacy OS grant checklist (#2652).
 * Kept free of expo / react-native so node unit tests can assert without
 * native modules.
 */

export type OsGrantId =
  | "notifications"
  | "media"
  | "usage_access"
  | "tracking";

export type OsGrantDisplayStatus =
  | "granted"
  | "denied"
  | "undetermined"
  | "unavailable"
  | "supported_builds";

export type OsGrantSettingsSurface =
  | "notifications"
  | "app"
  | "usage_access"
  | "none";

export type OsGrantRow = {
  id: OsGrantId;
  status: OsGrantDisplayStatus;
  settingsSurface: OsGrantSettingsSurface;
  showTrackingHint?: boolean;
};

export type OsGrantChecklistInput = {
  platformOS: string;
  /** Push / POST_NOTIFICATIONS peek. Omit to hide the row. */
  notifications?: OsGrantDisplayStatus | null;
  /** Combined camera + photos (Spend). Omit to hide. */
  media?: OsGrantDisplayStatus | null;
  /**
   * Android GoGoTrack Usage Access. Use `supported_builds` for store-stripped
   * catalog posture (Phase 0 Q3 — show copy, no Settings deep-link). Omit to hide.
   */
  usageAccess?: OsGrantDisplayStatus | null;
  /**
   * iOS ATT. Show only when product-appropriate (rewarded-ads Watch path).
   * Omit / null to hide — never imply tracking is required for cashback.
   */
  tracking?: OsGrantDisplayStatus | null;
};

/**
 * Whether a denied/restricted row should offer Open Settings recovery.
 * Undetermined stays status-only (no ask from this screen — T5).
 */
export function osGrantRowCanOpenSettings(row: OsGrantRow): boolean {
  if (row.settingsSurface === "none") return false;
  return row.status === "denied";
}

export function buildOsGrantChecklistRows(
  input: OsGrantChecklistInput,
): OsGrantRow[] {
  const rows: OsGrantRow[] = [];

  if (input.notifications != null) {
    rows.push({
      id: "notifications",
      status: input.notifications,
      settingsSurface:
        input.platformOS === "ios" || input.platformOS === "android"
          ? "notifications"
          : "none",
    });
  }

  if (input.media != null) {
    rows.push({
      id: "media",
      status: input.media,
      settingsSurface:
        input.platformOS === "ios" || input.platformOS === "android"
          ? "app"
          : "none",
    });
  }

  if (input.usageAccess != null) {
    const isAndroid = input.platformOS === "android";
    rows.push({
      id: "usage_access",
      status: input.usageAccess,
      settingsSurface:
        isAndroid && input.usageAccess !== "supported_builds"
          ? "usage_access"
          : "none",
    });
  }

  if (input.tracking != null) {
    rows.push({
      id: "tracking",
      status: input.tracking,
      settingsSurface: input.platformOS === "ios" ? "app" : "none",
      showTrackingHint: true,
    });
  }

  return rows;
}
