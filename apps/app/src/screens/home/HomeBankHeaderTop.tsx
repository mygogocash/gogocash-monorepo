import { useRouter } from "expo-router";
import { useState } from "react";
import Animated from "react-native-reanimated";
import { iosTextWeight } from "@mobile/design/designMixType";
import { StyleSheet, View } from "react-native";

import { useCampaignUpdatesFeed } from "@mobile/chat/campaignUpdatesResource";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { isChatHubEnabled } from "@mobile/config/featureFlags";
import { isDesignMixOn } from "@mobile/design/designMix";
import { designMixBankHeaderButton } from "@mobile/design/designMixBank";
import { GuideSpinIn, useGuideRing } from "@mobile/design/guide/GuideMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { countUnreadUpdates } from "@mobile/screens/v2/activity/messages/activityMessagesModel";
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
 * The bell carries an unread dot read from the "GoGoCash updates" feed
 * (`GET /notifications/updates`, behind the fail-closed
 * EXPO_PUBLIC_ENABLE_CHAT_HUB), as in GoGoCash 2.0. Here it also needs the
 * `updatesHub` piece, which brings the feed the bell opens; without it the
 * header looks and reads exactly as before.
 */
export function HomeBankHeaderTop({ greetingName }: { readonly greetingName?: string }) {
  const { colors, resolved, setPreference } = useTheme();
  const tc = useCopy();
  const router = useRouter();
  const button = designMixBankHeaderButton(colors);
  const night = resolved === "dark";
  // The icons answer a tap (owner ask, 2026-10-18): the sun or moon spins in
  // after a switch (not on the first draw), and the bell rings as it is pressed.
  const [themeSwitched, setThemeSwitched] = useState(false);
  const bell = useGuideRing();
  // The dot also reads the feed when the bell opens the guide's Notifications page.
  const feed = useCampaignUpdatesFeed({ enabled: (isDesignMixOn("updatesHub") && isChatHubEnabled()) || isDesignMixOn("guideNotifications") });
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
            {tc("Earn cashback with GoGoCash")}
          </Text>
        </View>
      </View>
      <View style={styles.actions}>
        <MotionPressable
          accessibilityLabel={tc(night ? "Switch to day mode" : "Switch to night mode")}
          accessibilityRole="button"
          hitSlop={TAP_TARGET_HIT_SLOP}
          onPress={() => {
            setThemeSwitched(true);
            playHaptic("toggle");
            setPreference(night ? "light" : "dark");
          }}
          pressScale={motion.scale.subtlePress}
          style={disc}
        >
          <GuideSpinIn key={night ? "moon" : "sun"} spin={themeSwitched} testID="home-bank-theme-icon">
            {night ? (
              <Moon color={button.icon} size={ICON} weight="regular" />
            ) : (
              <Sun color={button.icon} size={ICON} weight="regular" />
            )}
          </GuideSpinIn>
        </MotionPressable>
        <MotionPressable
          accessibilityLabel={tc("Notifications")}
          accessibilityRole="button"
          hitSlop={TAP_TARGET_HIT_SLOP}
          // With the guide's Notifications page (design mix `guideNotifications`) the bell opens it,
          // on Updates when one is unread; otherwise the updates feed, as before.
          onPress={() =>
            router.push(
              (isDesignMixOn("guideNotifications") ? (unread ? "/notifications?tab=updates" : "/notifications") : HOME_BANK_UPDATES_HREF) as never,
            )
          }
          // Rings on the press itself, so the swing shows before the page slides in.
          onPressIn={bell.ring}
          pressScale={motion.scale.subtlePress}
          style={disc}
        >
          <Animated.View style={bell.style} testID="home-bank-bell">
            <Bell color={button.icon} size={ICON} weight="regular" />
          </Animated.View>
          {unread ? (
            <View
              style={[styles.dot, { backgroundColor: colors.danger, borderColor: button.background }]}
              testID="home-bank-header-unread"
            />
          ) : null}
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
});
