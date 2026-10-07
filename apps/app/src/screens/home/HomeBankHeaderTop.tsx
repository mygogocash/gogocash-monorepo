import { useRouter } from "expo-router";
import { iosTextWeight } from "@mobile/design/designMixType";
import { StyleSheet, View } from "react-native";

import { useCampaignUpdatesFeed } from "@mobile/chat/campaignUpdatesResource";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { isChatHubEnabled } from "@mobile/config/featureFlags";
import { designMixBankHeaderButton } from "@mobile/design/designMixBank";
import { useCopy } from "@mobile/i18n/useCopy";
import { countUnreadUpdates } from "@mobile/screens/v2/activity/messages/activityMessagesModel";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { Bell, Globe, Moon, Sun } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { TAP_TARGET_HIT_SLOP } from "@mobile/theme/tapTarget";
import { typography } from "@mobile/theme/tokens";

import { HomeV2ProfileButton } from "./HomeV2ProfileButton";

/** Krungthai NEXT / Bangkok Bank header sizes, measured (owner, 2026-10-07). */
const BUTTON = 36;
const ICON = 20;
export const HOME_BANK_UPDATES_HREF = "/wallet/updates";

/**
 * Local design mix "bank header" (owner, 2026-10-07): the Thai bank-app top
 * row on the green band. Profile picture and greeting on the left; day/night,
 * bell and language on solid discs on the right (the trophy left the header).
 */
export function HomeBankHeaderTop({
  greetingName,
  onOpenRegion,
  regionFlag,
}: {
  readonly greetingName?: string;
  readonly onOpenRegion: () => void;
  readonly regionFlag: string;
}) {
  const { colors, resolved, setPreference } = useTheme();
  const tc = useCopy();
  const router = useRouter();
  const button = designMixBankHeaderButton(colors);
  const night = resolved === "dark";
  const feed = useCampaignUpdatesFeed({ enabled: isChatHubEnabled() });
  const unread = feed.state.kind === "ready" && countUnreadUpdates(feed.state.items) > 0;
  const disc = [styles.button, { backgroundColor: button.background }];

  return (
    <View style={styles.row} testID="home-bank-header-top">
      <View style={styles.left}>
        <HomeV2ProfileButton size={BUTTON} />
        <View style={styles.copy}>
          <Text numberOfLines={1} style={[styles.greeting, { fontFamily: typography.family }, iosTextWeight("title")]} textRole="greeting">
            {greetingName ? tc("Hi {name}!").replaceAll("{name}", greetingName) : tc("Hi!")}
          </Text>
          <Text numberOfLines={1} style={[styles.subcopy, { fontFamily: typography.family }, iosTextWeight("body")]}>
            {tc("Earn cashback with GoGoLink")}
          </Text>
        </View>
      </View>
      <View style={styles.actions}>
        <MotionPressable
          accessibilityLabel={tc(night ? "Switch to day mode" : "Switch to night mode")}
          accessibilityRole="button"
          hitSlop={TAP_TARGET_HIT_SLOP}
          onPress={() => setPreference(night ? "light" : "dark")}
          pressScale={motion.scale.subtlePress}
          style={disc}
        >
          {night ? (
            <Moon color={button.icon} size={ICON} weight="regular" />
          ) : (
            <Sun color={button.icon} size={ICON} weight="regular" />
          )}
        </MotionPressable>
        <MotionPressable
          accessibilityLabel={tc("Notifications")}
          accessibilityRole="button"
          hitSlop={TAP_TARGET_HIT_SLOP}
          onPress={() => router.push(HOME_BANK_UPDATES_HREF as never)}
          pressScale={motion.scale.subtlePress}
          style={disc}
        >
          <Bell color={button.icon} size={ICON} weight="regular" />
          {unread ? (
            <View
              style={[styles.dot, { backgroundColor: colors.danger, borderColor: button.background }]}
              testID="home-bank-header-unread"
            />
          ) : null}
        </MotionPressable>
        <MotionPressable
          accessibilityLabel={tc("Language and region")}
          accessibilityRole="button"
          hitSlop={TAP_TARGET_HIT_SLOP}
          onPress={onOpenRegion}
          pressScale={motion.scale.subtlePress}
          style={disc}
        >
          <Globe color={button.icon} size={ICON} weight="regular" />
          {regionFlag ? <Text style={styles.flag}>{regionFlag}</Text> : null}
        </MotionPressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
    minHeight: 48,
  },
  left: {
    alignItems: "center",
    flex: 1,
    flexDirection: "row",
    gap: 10,
    minWidth: 0,
  },
  copy: {
    flexShrink: 1,
    minWidth: 0,
  },
  // The greeting keeps its size (owner, 2026-10-07); the line under it is the
  // bank apps' size, in an even number.
  greeting: {
    color: "#FFFFFF",
    fontSize: 22,
    fontWeight: "800",
    lineHeight: 27,
  },
  subcopy: {
    color: "#FFFFFF",
    fontSize: 12,
    fontWeight: "500",
    lineHeight: 16,
  },
  actions: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
  },
  button: {
    alignItems: "center",
    borderRadius: BUTTON / 2,
    height: BUTTON,
    justifyContent: "center",
    width: BUTTON,
  },
  dot: {
    borderRadius: 5,
    borderWidth: 2,
    height: 10,
    position: "absolute",
    right: 8,
    top: 7,
    width: 10,
  },
  flag: {
    bottom: -2,
    fontSize: 11,
    lineHeight: 12,
    position: "absolute",
    right: -2,
  },
});
