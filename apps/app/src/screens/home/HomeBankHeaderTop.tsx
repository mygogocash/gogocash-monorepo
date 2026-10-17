import { useRouter } from "expo-router";
import { iosTextWeight } from "@mobile/design/designMixType";
import { StyleSheet, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { designMixBankHeaderButton } from "@mobile/design/designMixBank";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { Bell, Moon, Sun } from "@mobile/theme/icons";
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
 * row on the green band. Profile picture and greeting on the left; day/night
 * and the bell on solid discs on the right, the bell last as in the bank apps
 * (the trophy and the language globe left the header, owner 2026-10-08: the
 * region bar confirms a region once and Profile keeps the setting).
 *
 * GoGoCash 2.0 also puts an unread dot on the bell, read from the "GoGoCash
 * updates" feed (`GET /notifications/updates`, behind the fail-closed
 * EXPO_PUBLIC_ENABLE_CHAT_HUB). This app has neither the flag nor the route,
 * so the dot could never show; it comes with the updates feed itself.
 */
export function HomeBankHeaderTop({ greetingName }: { readonly greetingName?: string }) {
  const { colors, resolved, setPreference } = useTheme();
  const tc = useCopy();
  const router = useRouter();
  const button = designMixBankHeaderButton(colors);
  const night = resolved === "dark";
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
});
