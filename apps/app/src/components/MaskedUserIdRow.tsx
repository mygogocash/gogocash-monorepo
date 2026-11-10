import { useState } from "react";
import {
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native";

import { useCopy } from "@mobile/i18n/useCopy";
import { useToast } from "@mobile/hooks/useToast";
import { copyToClipboard } from "@mobile/lib/clipboard";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { webProfileHeroCard } from "@mobile/design/webDesignParity";
import { Copy as CopyIcon, Eye as EyeIcon, EyeSlash as EyeSlashIcon } from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import { radii, typography } from "@mobile/theme/tokens";

type MaskedUserIdRowProps = {
  iconColor: string;
  maskedId: string;
  textStyle: TextStyle;
  userId: string;
  /** Optional kicker rendered before the value (e.g. "User ID"). */
  label?: string;
  labelStyle?: TextStyle;
  rowStyle?: StyleProp<ViewStyle>;
  /** Owner redesign 2026-08-12: the wallet hero hides the reveal eye. */
  showReveal?: boolean;
};

export function MaskedUserIdRow({
  iconColor,
  label,
  labelStyle,
  maskedId,
  rowStyle,
  showReveal = true,
  textStyle,
  userId,
}: MaskedUserIdRowProps) {
  const tc = useCopy();
  const toast = useToast();
  const [revealed, setRevealed] = useState(false);
  const styles = createStyles();

  // With the reveal control hidden the id can never be un-masked here.
  const displayValue = showReveal && revealed ? userId : maskedId;

  const copyUserId = async () => {
    const copied = await copyToClipboard(userId);
    toast.show(tc(copied ? webProfileHeroCard.userIdCopiedToast : webProfileHeroCard.copyFailedToast));
    if (copied) playHaptic("valueCopied");
  };

  const onLongPress = () => {
    playHaptic("longPressMenu");
    void copyUserId();
  };

  const onAccessibilityAction = (event: {
    nativeEvent: { actionName: string };
  }) => {
    if (event.nativeEvent.actionName === "copy") {
      void copyUserId();
    }
  };

  const copyAction = [
    {
      name: "copy",
      label: tc(webProfileHeroCard.userIdCopyAria),
    },
  ] as const;

  return (
    <View style={[styles.row, rowStyle]}>
      {label ? (
        <Text numberOfLines={1} style={labelStyle}>
          {label}
        </Text>
      ) : null}
      <Pressable
        accessibilityActions={copyAction}
        accessibilityLabel={`${label ? `${label} ` : ""}${displayValue}`}
        onAccessibilityAction={onAccessibilityAction}
        onLongPress={onLongPress}
        style={styles.idPressable}
      >
        <Text numberOfLines={1} style={[textStyle, styles.idText]}>
          {displayValue}
        </Text>
      </Pressable>
      {showReveal ? (
      <Pressable
        accessibilityLabel={tc(
          revealed ? webProfileHeroCard.userIdHideAria : webProfileHeroCard.userIdRevealAria,
        )}
        accessibilityRole="button"
        accessibilityState={{ expanded: revealed }}
        hitSlop={10}
        onPress={() => setRevealed((open) => !open)}
        style={styles.iconButton}
      >
        {revealed ? (
          <EyeSlashIcon color={iconColor} size={14} strokeWidth={typography.iconStrokeWidth} />
        ) : (
          <EyeIcon color={iconColor} size={14} strokeWidth={typography.iconStrokeWidth} />
        )}
      </Pressable>
      ) : null}
      <Pressable
        accessibilityActions={copyAction}
        accessibilityLabel={tc(webProfileHeroCard.userIdCopyAria)}
        accessibilityRole="button"
        hitSlop={10}
        onAccessibilityAction={onAccessibilityAction}
        onLongPress={onLongPress}
        onPress={() => void copyUserId()}
        style={styles.iconButton}
      >
        <CopyIcon color={iconColor} size={14} strokeWidth={typography.iconStrokeWidth} />
      </Pressable>
    </View>
  );
}

function createStyles() {
  return StyleSheet.create({
    row: {
      alignItems: "center",
      flexDirection: "row",
      gap: 4,
      maxWidth: "100%",
      minWidth: 0,
    },
    idPressable: {
      flexShrink: 1,
      minWidth: 0,
    },
    idText: {
      flexShrink: 1,
      minWidth: 0,
    },
    // Fitted to the 14px glyph rather than floating inside a 44px box.
    // 24 is a floor, not a taste call: react-native-web 0.21 implements
    // hitSlop only on the legacy Touchable, so on web this painted box IS the
    // tap target and WCAG 2.2 SC 2.5.8 requires 24x24. Native recovers the
    // full 44pt Apple HIG target from hitSlop on the Pressables below.
    iconButton: {
      alignItems: "center",
      borderRadius: radii.chip,
      height: 24,
      justifyContent: "center",
      width: 24,
    },
  });
}
