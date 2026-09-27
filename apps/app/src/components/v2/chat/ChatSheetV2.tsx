import type { ReactNode } from "react";
import { Modal, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

/*
 * A plain v2 bottom sheet for the support thread (the claim / withdrawal
 * pickers and the "Message not sent" actions): radius 24 on top, a 36×4
 * grabber, a 20/26 title. Android back and a tap on the scrim close it. It
 * fades in (no slide or spring) and appears at once under Reduce Motion.
 */
export function ChatSheetV2({
  children,
  onClose,
  testID,
  title,
  visible,
}: {
  readonly children: ReactNode;
  readonly onClose: () => void;
  readonly testID?: string;
  /** Already translated. */
  readonly title: string;
  readonly visible: boolean;
}) {
  const tc = useCopy();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  if (!visible) return null;
  return (
    <Modal
      animationType={reducedMotion ? "none" : "fade"}
      onRequestClose={onClose}
      transparent
      visible
    >
      <View style={styles.root} testID={testID}>
        <Pressable
          accessibilityLabel={tc("Close")}
          accessibilityRole="button"
          onPress={onClose}
          style={[styles.scrim, { backgroundColor: surfaces.scrim }]}
          testID={testID ? `${testID}-scrim` : undefined}
        />
        <View
          accessibilityViewIsModal
          style={[
            styles.sheet,
            { backgroundColor: colors.card, paddingBottom: insets.bottom + v2Space.md },
          ]}
        >
          <View style={[styles.grabber, { backgroundColor: surfaces.borderSubtle }]} />
          <Text accessibilityRole="header" style={[styles.title, { color: surfaces.inkStrong }]}>
            {title}
          </Text>
          {children}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    justifyContent: "flex-end",
  },
  scrim: {
    bottom: 0,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  sheet: {
    borderTopLeftRadius: v2Shape.sheet,
    borderTopRightRadius: v2Shape.sheet,
    gap: v2Space.xs,
    maxHeight: "80%",
    paddingHorizontal: v2Space.gutter,
    paddingTop: v2Space.xs,
  },
  grabber: {
    alignSelf: "center",
    borderRadius: 2,
    height: 4,
    marginBottom: v2Space.xs,
    width: 36,
  },
  title: {
    fontSize: 20,
    fontWeight: "700",
    lineHeight: 26,
  },
});
