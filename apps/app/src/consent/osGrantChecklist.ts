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
  /** Combined camera + photos (`peekMediaPermissionStatus`). Omit to hide. */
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

export type OsGrantRowAction = "ask" | "openSettings" | "none";

/**
 * What a tap on a row does on the design-guide Settings page (owner,
 * 2026-10-18: "device permissions should be workable"). Not asked yet asks the
 * phone; allowed or turned off opens the phone's settings, the only place
 * either can change. Rows with no settings surface (web, store-stripped
 * builds) and rows the build cannot use stay still. Today's checklist card
 * keeps `osGrantRowCanOpenSettings` and never asks.
 */
export function osGrantRowAction(row: OsGrantRow): OsGrantRowAction {
  if (row.settingsSurface === "none") return "none";
  switch (row.status) {
    case "undetermined":
      return row.id === "usage_access" ? "openSettings" : "ask";
    case "granted":
    case "denied":
      return "openSettings";
    case "unavailable":
    case "supported_builds":
      return "none";
    default: {
      const exhaustive: never = row.status;
      return exhaustive;
    }
  }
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
