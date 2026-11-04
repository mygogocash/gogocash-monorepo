import { useCallback, useEffect, useState } from "react";
import {
  AppState,
  Platform,
  StyleSheet,
  View,
} from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import {
  buildOsGrantChecklistRows,
  osGrantRowAction,
  osGrantRowCanOpenSettings,
  type OsGrantDisplayStatus,
  type OsGrantRow,
} from "@mobile/consent/osGrantChecklist";
import { peekOsGrantStatuses } from "@mobile/consent/peekOsGrantStatuses";
import { SYSTEM_CONSENT_CHECKLIST_COPY } from "@mobile/consent/systemConsentChecklistCopy";
import type { GoGoTrackDetector } from "@mobile/gototrack/detector";
import { useCopy } from "@mobile/i18n/useCopy";
import { openAppSettings } from "@mobile/lib/openAppSettings";
import { playHaptic } from "@mobile/lib/hapticMoment";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { motion } from "@mobile/theme/motion";
import { Text } from "@mobile/theme/AppText";
import {
  premiumCompactOutlineButtonStyle,
  premiumOutlineButtonTextStyle,
  premiumPanelCardStyle,
} from "@mobile/theme/premiumPanelCard";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { spacing, typography } from "@mobile/theme/tokens";

type OsGrantChecklistSectionProps = {
  detector?: GoGoTrackDetector;
  /** Override for render harnesses (react-native-web pins `Platform.OS` to web). */
  platformOS?: string;
};

/**
 * The OS permission rows (read-only: status and denied recovery, never a new
 * request), refreshed when the app comes back to the foreground. Shared by
 * today's checklist card and the design-mix settings rows.
 */
export function useOsGrantChecklist({ detector, platformOS = Platform.OS }: OsGrantChecklistSectionProps = {}) {
  const [rows, setRows] = useState<OsGrantRow[]>([]);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async () => {
    const peeked = await peekOsGrantStatuses({ detector, platformOS });
    setRows(
      buildOsGrantChecklistRows({
        platformOS,
        notifications: peeked.notifications,
        media: peeked.media,
        usageAccess: peeked.usageAccess,
        tracking: peeked.tracking,
      }),
    );
    setLoaded(true);
  }, [detector, platformOS]);

  useEffect(() => {
    void refresh();
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") {
        void refresh();
      }
    });
    return () => subscription.remove();
  }, [refresh]);

  const openRowSettings = async (row: OsGrantRow) => {
    // Today's card offers this on a turned-off row only; the design-guide page
    // also opens it from an allowed row, since that is where it is turned off.
    if (osGrantRowAction(row) !== "openSettings") return;
    playHaptic("primaryPress");
    switch (row.settingsSurface) {
      case "notifications":
        await openAppSettings({ surface: "notifications" });
        return;
      case "app":
        await openAppSettings();
        return;
      case "usage_access":
        if (detector) {
          await detector.openUsageAccessSettings();
        } else {
          try {
            const mod = await import("@mobile/gototrack/detectorInstance");
            await mod.gototrackDetector.openUsageAccessSettings();
          } catch {
            await openAppSettings();
          }
        }
        return;
      case "none":
        return;
      default: {
        const _exhaustive: never = row.settingsSurface;
        return _exhaustive;
      }
    }
  };

  return { loaded, openRowSettings, refresh, rows };
}

/**
 * Read-only OS permission checklist for Privacy Center / Account Settings
 * (#2652). Status + denied recovery only — never requests a new OS grant.
 */
export function OsGrantChecklistSection({
  detector,
  platformOS = Platform.OS,
}: OsGrantChecklistSectionProps = {}) {
  const styles = useThemedStyles(createOsGrantChecklistStyles);
  const tc = useCopy();
  const { loaded, openRowSettings, rows } = useOsGrantChecklist({ detector, platformOS });
  if (!loaded || rows.length === 0) {
    return null;
  }

  return (
    <View
      style={styles.section}
      testID="os-grant-checklist"
    >
      <Text style={styles.sectionTitle}>
        {tc(SYSTEM_CONSENT_CHECKLIST_COPY.sectionTitle)}
      </Text>
      <Text style={styles.sectionHint}>
        {tc(SYSTEM_CONSENT_CHECKLIST_COPY.sectionHint)}
      </Text>
      <View style={styles.stack}>
        {rows.map((row) => (
          <OsGrantChecklistRow
            key={row.id}
            onOpenSettings={() => void openRowSettings(row)}
            row={row}
          />
        ))}
      </View>
    </View>
  );
}

function OsGrantChecklistRow({
  onOpenSettings,
  row,
}: {
  onOpenSettings: () => void;
  row: OsGrantRow;
}) {
  const styles = useThemedStyles(createOsGrantChecklistStyles);
  const tc = useCopy();
  const canOpen = osGrantRowCanOpenSettings(row);

  return (
    <View style={styles.card} testID={`os-grant-row-${row.id}`}>
      <View style={styles.copy}>
        <Text style={styles.rowTitle}>{tc(labelForGrant(row.id))}</Text>
        <Text style={styles.rowStatus}>{tc(statusLabel(row.status))}</Text>
        {row.showTrackingHint ? (
          <Text style={styles.rowHint}>
            {tc(SYSTEM_CONSENT_CHECKLIST_COPY.trackingHint)}
          </Text>
        ) : null}
      </View>
      {canOpen ? (
        <MotionPressable
          accessibilityLabel={tc(SYSTEM_CONSENT_CHECKLIST_COPY.openSettings)}
          accessibilityRole="button"
          onPress={onOpenSettings}
          pressScale={motion.scale.subtlePress}
          style={styles.openButton}
          testID={`os-grant-open-settings-${row.id}`}
        >
          <Text style={styles.openButtonText}>
            {tc(SYSTEM_CONSENT_CHECKLIST_COPY.openSettings)}
          </Text>
        </MotionPressable>
      ) : null}
    </View>
  );
}

export function labelForGrant(id: OsGrantRow["id"]): string {
  switch (id) {
    case "notifications":
      return SYSTEM_CONSENT_CHECKLIST_COPY.notificationsLabel;
    case "media":
      return SYSTEM_CONSENT_CHECKLIST_COPY.mediaLabel;
    case "usage_access":
      return SYSTEM_CONSENT_CHECKLIST_COPY.usageAccessLabel;
    case "tracking":
      return SYSTEM_CONSENT_CHECKLIST_COPY.trackingLabel;
    default: {
      const _exhaustive: never = id;
      return _exhaustive;
    }
  }
}

export function statusLabel(status: OsGrantDisplayStatus): string {
  switch (status) {
    case "granted":
      return SYSTEM_CONSENT_CHECKLIST_COPY.statusGranted;
    case "denied":
      return SYSTEM_CONSENT_CHECKLIST_COPY.statusDenied;
    case "undetermined":
      return SYSTEM_CONSENT_CHECKLIST_COPY.statusUndetermined;
    case "unavailable":
      return SYSTEM_CONSENT_CHECKLIST_COPY.statusUnavailable;
    case "supported_builds":
      return SYSTEM_CONSENT_CHECKLIST_COPY.statusSupportedBuilds;
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

function createOsGrantChecklistStyles(colors: ThemeColors) {
  return StyleSheet.create({
    section: {
      gap: spacing.md,
      width: "100%",
    },
    sectionTitle: sectionHeaderStyle(colors),
    sectionHint: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 21,
    },
    stack: {
      gap: spacing.sm,
      width: "100%",
    },
    card: {
      ...premiumPanelCardStyle(colors, {
        alignItems: "center",
        flexDirection: "row",
        gap: spacing.md,
        padding: spacing.md,
      }),
    },
    copy: {
      flex: 1,
      gap: 4,
      minWidth: 0,
    },
    rowTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "600",
      lineHeight: 23,
    },
    rowStatus: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 20,
    },
    rowHint: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 18,
    },
    openButton: premiumCompactOutlineButtonStyle(colors),
    openButtonText: premiumOutlineButtonTextStyle(colors),
  });
}
