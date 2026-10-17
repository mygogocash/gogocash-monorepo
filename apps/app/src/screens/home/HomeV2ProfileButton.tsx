import { useRouter } from "expo-router";
import { StyleSheet, View } from "react-native";

import { resolveProfileInitials } from "@mobile/account/profileIdentity";
import { buildProtectedLoginRedirect } from "@mobile/auth/routeGuard";
import type { MobileSession } from "@mobile/auth/session";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { ProfileAvatarImage } from "@mobile/components/ProfileAvatarImage";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { isGoGoPassEnabled } from "@mobile/config/featureFlags";
import { useCopy } from "@mobile/i18n/useCopy";
import { isGoGoPassSubscriber, readMembershipTier } from "@mobile/lib/membershipTier";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { UserRound } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { v2Shape } from "@mobile/theme/v2Tokens";

/** Same 44pt circle the search row is built around (tap-target floor). */
const SIZE = 44;
/** Photo / initials disc, leaving a visible gap inside the ring. */
const AVATAR = 36;
const RING = 2;

export const HOME_V2_PROFILE_HREF = "/profile";

export type HomeV2ProfileAvatar =
  | { readonly kind: "guest" }
  | { readonly kind: "photo"; readonly avatarUrl: string; readonly subscriber: boolean }
  | { readonly kind: "initials"; readonly initials: string; readonly subscriber: boolean }
  | { readonly kind: "member"; readonly subscriber: boolean };

/**
 * What the Home header shows for this viewer. Guests (and a session that is
 * still hydrating) get the person glyph, so a member's initials never flash
 * for someone signed out. Members get the session photo, else initials, else
 * the glyph — the same order as the Me identity card. The GoGoPass ring reuses
 * the Me card's rule (flag on + subscriber tier) instead of a Home copy of it.
 */
export function resolveHomeV2ProfileAvatar(
  session: MobileSession | null,
  member: boolean,
): HomeV2ProfileAvatar {
  if (!member) return { kind: "guest" };
  const subscriber =
    isGoGoPassEnabled() && isGoGoPassSubscriber(readMembershipTier(session?.membership_tier));
  const avatarUrl =
    typeof session?.avatar_url === "string" ? session.avatar_url.trim() : "";
  if (avatarUrl) return { kind: "photo", avatarUrl, subscriber };
  const initials = resolveProfileInitials(session);
  if (initials) return { kind: "initials", initials, subscriber };
  return { kind: "member", subscriber };
}

/** Members open Me; everyone else goes through login and returns to Me. */
export function resolveHomeV2ProfileTarget(member: boolean): string {
  return member
    ? HOME_V2_PROFILE_HREF
    : (buildProtectedLoginRedirect(HOME_V2_PROFILE_HREF) ?? HOME_V2_PROFILE_HREF);
}

/*
 * Gojek-pattern profile entry on the pinned Home header (Me left the bottom
 * bar). Decorative avatar inside one labelled 44pt button; a GoGoPass
 * subscriber's ring is static, so Reduce Motion has nothing to stop.
 */
export function HomeV2ProfileButton({ size = SIZE }: { readonly size?: number } = {}) {
  const { colors } = useTheme();
  const tc = useCopy();
  const router = useRouter();
  const session = useMobileSessionSnapshot();
  const { ready, isAuthed } = useAuthGuardSession();
  const member = ready && isAuthed;
  const avatar = resolveHomeV2ProfileAvatar(session, member);
  const ringed = avatar.kind !== "guest" && avatar.subscriber;
  // A smaller disc (the local design mix's bank header) keeps the 44pt tap target.
  const avatarSize = size - (SIZE - AVATAR);
  const hitSlop = Math.max(0, (SIZE - size) / 2);

  return (
    <SpringPressable
      accessibilityLabel={tc("Profile")}
      accessibilityRole="button"
      contentStyle={[
        styles.frame,
        size === SIZE ? null : { width: size, height: size },
        // A solid disc like the header's white search pill: the green header
        // showed through the old see-through frame, and its grey hairline and
        // dark glyph read as a broken control.
        { backgroundColor: colors.card },
        ringed
          ? { borderColor: getServiceTone(colors, "membership").fg, borderWidth: RING }
          : { borderColor: colors.card, borderWidth: 0 },
      ]}
      hitSlop={hitSlop || undefined}
      onPress={() => router.push(resolveHomeV2ProfileTarget(member) as never)}
      pressScale={motion.scale.tabIconPress}
      testID="home-v2-profile-button"
    >
      <View
        accessibilityElementsHidden
        aria-hidden
        importantForAccessibility="no-hide-descendants"
        style={styles.center}
      >
        {avatar.kind === "photo" ? (
          <View testID="home-v2-profile-photo">
            <ProfileAvatarImage
              accessibilityLabel={tc("Profile avatar")}
              avatarUrl={avatar.avatarUrl}
              size={avatarSize}
            />
          </View>
        ) : avatar.kind === "initials" ? (
          <View
            style={[styles.disc, { backgroundColor: colors.primaryDark, width: avatarSize, height: avatarSize }]}
            testID="home-v2-profile-initials"
          >
            <Text numberOfLines={1} style={[styles.initials, { color: colors.onPrimaryDark }]}>
              {avatar.initials}
            </Text>
          </View>
        ) : (
          <View testID="home-v2-profile-glyph">
            <UserRound color={colors.ink} size={size === SIZE ? 22 : 18} weight="duotone" />
          </View>
        )}
      </View>
    </SpringPressable>
  );
}

const styles = StyleSheet.create({
  frame: {
    width: SIZE,
    height: SIZE,
    borderRadius: v2Shape.pill,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  center: {
    alignItems: "center",
    justifyContent: "center",
  },
  disc: {
    width: AVATAR,
    height: AVATAR,
    borderRadius: v2Shape.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  initials: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "700",
  },
});
