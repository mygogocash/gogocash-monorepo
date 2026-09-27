import { Fragment } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { TAP_TARGET_HIT_SLOP } from "@mobile/theme/tapTarget";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { v2Space, v2Type } from "@mobile/theme/v2Tokens";

/** Where the paywall's legal links land (the in-app legal documents). */
export const MEMBERSHIP_TERMS_HREF = "/terms-of-service";
export const MEMBERSHIP_PRIVACY_HREF = "/privacy-notice";

type LegalLink = {
  readonly busy?: boolean;
  readonly disabled?: boolean;
  readonly id: string;
  readonly label: string;
  readonly onPress: () => void;
  readonly role: "button" | "link";
};

/*
 * Restore · Terms of Use · Privacy Notice under the CTA (brief section 3;
 * App Store 3.1.2 asks for the Terms and Privacy links on the purchase
 * screen). Restore exists only where the store supports it (native), and
 * once shown it stays in place: disabled while any membership action runs,
 * reading "Restoring…" during its own, so screen-reader focus is never lost.
 * The row wraps at large text sizes instead of truncating.
 */
export function MembershipLegalLinks({
  onOpen,
  onRestore,
  restoreBusy,
  restoreDisabled = false,
}: {
  readonly onOpen: (href: string) => void;
  readonly onRestore: (() => void) | null;
  readonly restoreBusy: boolean;
  /** Another membership action is running (checkout, status check). */
  readonly restoreDisabled?: boolean;
}) {
  const tc = useCopy();
  const styles = useThemedStyles(createMembershipLegalLinksStyles);
  const links: LegalLink[] = [];
  if (onRestore) {
    links.push({
      busy: restoreBusy,
      disabled: restoreBusy || restoreDisabled,
      id: "restore",
      label: restoreBusy ? tc("Restoring…") : tc("Restore purchases"),
      onPress: onRestore,
      role: "button",
    });
  }
  links.push(
    {
      id: "terms",
      label: tc("Terms of Use"),
      onPress: () => onOpen(MEMBERSHIP_TERMS_HREF),
      role: "link",
    },
    {
      id: "privacy",
      label: tc("Privacy Notice"),
      onPress: () => onOpen(MEMBERSHIP_PRIVACY_HREF),
      role: "link",
    },
  );

  return (
    <View style={styles.row} testID="membership-v2-legal">
      {links.map((link, index) => (
        <Fragment key={link.id}>
          {index > 0 ? (
            <Text
              accessibilityElementsHidden
              importantForAccessibility="no"
              style={styles.separator}
            >
              ·
            </Text>
          ) : null}
          <Pressable
            accessibilityLabel={link.label}
            accessibilityRole={link.role}
            accessibilityState={{ busy: link.busy === true, disabled: link.disabled === true }}
            disabled={link.disabled === true}
            hitSlop={TAP_TARGET_HIT_SLOP}
            onPress={link.onPress}
            style={styles.link}
            testID={`membership-v2-legal-${link.id}`}
          >
            <Text style={styles.linkText}>{link.label}</Text>
          </Pressable>
        </Fragment>
      ))}
    </View>
  );
}

function createMembershipLegalLinksStyles(colors: ThemeColors) {
  return StyleSheet.create({
    row: {
      alignItems: "center",
      columnGap: v2Space.xs,
      flexDirection: "row",
      flexWrap: "wrap",
      justifyContent: "center",
      rowGap: v2Space.xxs,
    },
    link: {
      justifyContent: "center",
      minHeight: 24,
    },
    linkText: {
      ...v2Type.label,
      color: colors.accentSoft,
      textDecorationLine: "underline",
    },
    separator: {
      ...v2Type.caption,
      color: colors.muted,
    },
  });
}
