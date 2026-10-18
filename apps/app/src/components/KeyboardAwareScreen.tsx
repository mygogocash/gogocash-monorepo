import type { ReactElement, ReactNode, RefObject } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type RefreshControlProps,
  type StyleProp,
  type ViewStyle,
} from "react-native";

interface KeyboardAwareScreenProps {
  children: ReactNode;
  // Optional handle on the inner ScrollView so a screen can scroll to one of its
  // own anchors (measureLayout + scrollTo). Purely additive: screens that do not
  // pass it behave exactly as before.
  scrollRef?: RefObject<ScrollView | null>;
  // Passed through to the inner ScrollView's contentContainerStyle so form
  // screens keep control of their padding/gap without re-wrapping.
  contentContainerStyle?: StyleProp<ViewStyle>;
  // Lets a screen freeze scrolling (e.g. while a sheet is open) without losing
  // the keyboard-avoidance behavior. Defaults to scrollable.
  scrollEnabled?: boolean;
  // Long mobile forms can hide the persistent scrollbar while preserving all
  // scrolling and keyboard-avoidance behavior. Defaults to React Native's
  // visible indicator so existing screens remain unchanged.
  showsVerticalScrollIndicator?: boolean;
  // Lets the bottom nav shrink while a form screen scrolls. The nav renders as a
  // SIBLING of this ScrollView, so it cannot attach its own handler — the screen
  // has to hand it down. Explicit rather than a prop spread, matching the rest of
  // this component's contract.
  onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  /** Pull to refresh on this scroller, for a page whose own scroll this is. */
  refreshControl?: ReactElement<RefreshControlProps>;
  scrollEventThrottle?: number;
}

// A4 — drop-in wrapper for form screens. On iOS the keyboard pushes content up
// with "padding"; on Android "height" resizes the avoiding view. On web,
// KeyboardAvoidingView is a layout no-op (no soft keyboard), so existing screen
// layout is unaffected. Presentational only — no business logic.
export function KeyboardAwareScreen({
  children,
  contentContainerStyle,
  onScroll,
  refreshControl,
  scrollEnabled = true,
  scrollEventThrottle,
  scrollRef,
  showsVerticalScrollIndicator = true,
}: KeyboardAwareScreenProps) {
  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : "height"}
      style={styles.flex}
    >
      <ScrollView
        contentContainerStyle={contentContainerStyle}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        onScroll={onScroll}
        ref={scrollRef}
        refreshControl={refreshControl}
        scrollEnabled={scrollEnabled}
        scrollEventThrottle={scrollEventThrottle}
        showsVerticalScrollIndicator={showsVerticalScrollIndicator}
        style={styles.flex}
        testID="keyboard-aware-scroll"
      >
        {children}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
});
