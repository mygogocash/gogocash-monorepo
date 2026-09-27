import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { MaskedUserIdRow } from "@mobile/components/MaskedUserIdRow";
import { ProfileAvatarImage } from "@mobile/components/ProfileAvatarImage";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { PencilLine, UserRound } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { v2Shape, v2Surfaces } from "@mobile/theme/v2Tokens";

const AVATAR = 56;
const RING = 3;

/*
 * Gojek profile header inside a Grab-style floating card: avatar (photo, else
 * initials, else the person glyph), name, masked phone or email, the copyable
 * member ID the legacy hero carried, and a pencil to Personal Information.
 * The card itself is not one button — name and phone read as text, and only
 * the pencil and the ID copy are controls. The cashback strip joins below a
 * hairline (`children`).
 *
 * A GoGoPass subscriber gets a static gold ring in the membership hue: no
 * spinning loop, so Reduce Motion has nothing to stop.
 */
export function MeIdentityCard({
  avatarUrl,
  children,
  initials,
  maskedId,
  name,
  onEdit,
  secondary,
  subscriber,
  userId,
}: {
  readonly avatarUrl: string | null;
  readonly children?: ReactNode;
  readonly initials: string | null;
  readonly maskedId: string;
  readonly name: string;
  readonly onEdit: () => void;
  readonly secondary: string;
  readonly subscriber: boolean;
  readonly userId: string;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const ringColor = getServiceTone(colors, "membership").fg;

  return (
    <SurfaceCard style={styles.card} testID="me-v2-identity">
      <View style={styles.row}>
        <View
          style={[
            styles.avatarRing,
            subscriber ? { borderColor: ringColor, borderWidth: RING } : null,
          ]}
        >
          {avatarUrl ? (
            <ProfileAvatarImage
              accessibilityLabel={tc("Profile avatar")}
              avatarUrl={avatarUrl}
              size={AVATAR}
            />
          ) : (
            <View
              accessibilityLabel={tc("Profile avatar")}
              accessibilityRole="image"
              style={[styles.initials, { backgroundColor: colors.primaryDark }]}
            >
              {initials ? (
                <Text style={[styles.initialsText, { color: colors.onPrimaryDark }]}>
                  {initials}
                </Text>
              ) : (
                <UserRound color={colors.onPrimaryDark} size={28} weight="duotone" />
              )}
            </View>
          )}
        </View>
        <View style={styles.copy}>
          <Text numberOfLines={1} style={[styles.name, { color: surfaces.inkStrong }]}>
            {name}
          </Text>
          {secondary ? (
            <Text numberOfLines={1} style={[styles.secondary, { color: colors.muted }]}>
              {secondary}
            </Text>
          ) : null}
          {userId ? (
            <MaskedUserIdRow
              iconColor={colors.muted}
              maskedId={maskedId}
              showReveal={false}
              textStyle={StyleSheet.flatten([styles.secondary, { color: colors.muted }])}
              userId={userId}
            />
          ) : null}
        </View>
        <SpringPressable
          accessibilityLabel={tc("Edit profile")}
          accessibilityRole="button"
          contentStyle={[styles.edit, { backgroundColor: colors.fieldMuted, borderColor: surfaces.borderSubtle }]}
          onPress={onEdit}
          pressScale={motion.scale.press}
          testID="me-v2-edit-profile"
        >
          <PencilLine color={surfaces.inkStrong} size={20} />
        </SpringPressable>
      </View>
      {children ? (
        <>
          <View style={[styles.divider, { backgroundColor: surfaces.borderSubtle }]} />
          {children}
        </>
      ) : null}
    </SurfaceCard>
  );
}

const styles = StyleSheet.create({
  card: {
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 16,
  },
  avatarRing: {
    alignItems: "center",
    justifyContent: "center",
    borderRadius: v2Shape.pill,
    padding: 1,
  },
  initials: {
    width: AVATAR,
    height: AVATAR,
    borderRadius: v2Shape.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  initialsText: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: "700",
  },
  copy: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  name: {
    fontSize: 20,
    // 28, not 26: one line with Thai stacked marks must not clip.
    lineHeight: 28,
    fontWeight: "700",
  },
  secondary: {
    fontSize: 13,
    lineHeight: 18,
  },
  edit: {
    width: 44,
    height: 44,
    borderRadius: v2Shape.pill,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginHorizontal: 16,
  },
});
