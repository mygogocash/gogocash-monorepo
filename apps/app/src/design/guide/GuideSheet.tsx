import type { ReactNode } from "react";
import { Modal, Pressable, ScrollView, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ToastSheetSlot } from "@mobile/components/Toast";
import { useCopy } from "@mobile/i18n/useCopy";
import { X } from "@mobile/theme/icons";

import { GuideRoundButton } from "./GuideControls";
import { GText } from "./GuideText";
import { GUIDE_ROUND } from "./guideTokens";
import { useGuide } from "./useGuide";

/**
 * Sheet (guide 6): white, 24 top corners, a 36×5 Line-strong handle, a 44
 * round close button, Dim 45% behind. With a title the close sits on the
 * title row; without one it sits alone on the right.
 */
export function GuideSheet({
  centerTitle = false,
  children,
  fromTop,
  gap = 16,
  headGap,
  onClose,
  onDismissed,
  paddingBottom = 32,
  testID,
  title,
  visible,
}: {
  /** The title in the middle of its row, as the Missing orders pop-ups draw it. */
  centerTitle?: boolean;
  children: ReactNode;
  /** A tall sheet: its top edge sits this far from the top of the screen and the body scrolls. */
  fromTop?: number;
  gap?: number;
  /** Handle to title row, when it differs from `gap` (the sign-in sheet: 12, then 0 below). */
  headGap?: number;
  testID?: string;
  onClose: () => void;
  /** iOS only: the sheet has fully left the screen after `visible` went false. */
  onDismissed?: () => void;
  paddingBottom?: number;
  title?: string;
  visible: boolean;
}) {
  const tc = useCopy();
  const g = useGuide();
  const insets = useSafeAreaInsets();
  const { height: screenHeight } = useWindowDimensions();
  return (
    <Modal animationType="fade" onDismiss={onDismissed} onRequestClose={onClose} transparent visible={visible}>
      <View style={{ backgroundColor: g.dim, flex: 1, justifyContent: "flex-end" }}>
        {/* Tapping the dim area closes too; screen readers use the close button. */}
        <Pressable accessible={false} onPress={onClose} style={{ flex: 1 }} testID="guide-sheet-dim" />
        <View
          style={{
            backgroundColor: g.card,
            borderTopLeftRadius: 24,
            borderTopRightRadius: 24,
            gap,
            height: fromTop != null ? Math.max(0, screenHeight - fromTop) : undefined,
            paddingBottom: fromTop != null ? 0 : paddingBottom + insets.bottom,
            paddingHorizontal: 16,
            paddingTop: 8,
          }}
          testID={testID ?? "guide-sheet-panel"}
        >
          <View
            style={{
              alignSelf: "center",
              backgroundColor: g.lineStrong,
              borderRadius: GUIDE_ROUND,
              height: 5,
              marginBottom: headGap != null ? headGap - gap : 0,
              width: 36,
            }}
            testID="guide-sheet-handle"
          />
          <View style={{ alignItems: "center", flexDirection: "row", justifyContent: title ? "space-between" : "flex-end" }}>
            {/* A centred title keeps a close-sized space on its left so it sits in the middle. */}
            {title && centerTitle ? <View style={{ width: 44 }} /> : null}
            {title ? (
              <GText accessibilityRole="header" bold size={16} style={centerTitle ? { flex: 1, textAlign: "center" } : undefined}>
                {title}
              </GText>
            ) : null}
            <GuideRoundButton accessibilityLabel={tc("Close")} icon={X} onPress={onClose} />
          </View>
          {fromTop != null ? (
            <ScrollView contentContainerStyle={{ gap, paddingBottom: paddingBottom + insets.bottom }} showsVerticalScrollIndicator={false} style={{ flex: 1 }}>
              {children}
            </ScrollView>
          ) : (
            children
          )}
          {/* A pop-up while the sheet is open sits just above its top edge, not behind the modal. */}
          {visible ? <ToastSheetSlot /> : null}
        </View>
      </View>
    </Modal>
  );
}
