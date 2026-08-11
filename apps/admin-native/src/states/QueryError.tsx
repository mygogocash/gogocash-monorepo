import { Pressable, StyleSheet, Text, View } from "react-native";

import {
  buttonStyle,
  buttonTextStyle,
  space,
  type as typeScale,
  useThemedStyles,
  type AdminTheme,
} from "@admin/theme";

/**
 * A failed read, with a way out of it.
 *
 * `useListQuery` has exposed `refetch()` since it was written and no screen ever
 * called it, so a failed list left the operator with a sentence and no control —
 * their only recovery was to navigate away and back. `ActivityScreen` even carried
 * the comment "the previous page stays readable while the operator decides whether
 * to retry", describing an affordance that did not exist. This is that affordance;
 * the capability was already there.
 *
 * IT RENDERS ABOVE THE ROWS, NEVER INSTEAD OF THEM. `useListQuery` deliberately
 * keeps the previous page on screen when a refetch fails, because blanking the
 * table reads as "there is no data" rather than "this did not load" — a different
 * and much more alarming statement. Returning `null` for an absent message keeps
 * that placement the caller's business, not this component's.
 *
 * NOT USED ON MONEY-PATH READS, deliberately. `money-path-screens.test.tsx` asserts
 * those screens render "Previous" and "Next" and nothing else, with the comment:
 * "Any approve/reject/retry button appearing here is a money-path mutation that no
 * one reviewed." A read-only retry is not a mutation, but that guard names retry
 * specifically, and its failure-path test does not count buttons — so adding one
 * there would introduce exactly what the author warned about, invisibly. Granting
 * it is a separate change with a reviewer, not a side effect of this one.
 */

export type QueryErrorProps = {
  /** The failure text. `null` renders nothing, so callers need no conditional. */
  message: string | null;
  /** Omit to render the message with no control, where retrying is not appropriate. */
  onRetry?: () => void;
  /** Names WHAT is being retried, since several may sit on one screen. */
  retryLabel?: string;
};

export function QueryError({
  message,
  onRetry,
  retryLabel = "Try loading again",
}: QueryErrorProps) {
  const styles = useThemedStyles(createQueryErrorStyles);
  if (!message) return null;

  return (
    <View style={styles.container}>
      {/*
        `accessibilityRole="alert"` stays on the Text rather than moving to the
        wrapper: it is what makes a screen reader announce the failure without the
        operator hunting for it, and 34 sites in this app already rely on that exact
        pattern being queryable.
      */}
      <Text accessibilityRole="alert" style={styles.message}>
        {message}
      </Text>
      {onRetry ? (
        <Pressable
          accessibilityLabel={retryLabel}
          accessibilityRole="button"
          onPress={onRetry}
          style={styles.button}
        >
          <Text style={styles.buttonText}>Try again</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function createQueryErrorStyles(t: AdminTheme) {
  return StyleSheet.create({
    container: { gap: space.sm, marginBottom: space.sm },
    message: { ...typeScale.value, color: t.colors.dangerText },
    // `buttonStyle` carries the 44pt floor; `alignSelf` stops it stretching the
    // full width of a list screen.
    button: { ...buttonStyle(t.colors, "secondary"), alignSelf: "flex-start" },
    buttonText: buttonTextStyle(t.colors, "secondary"),
  });
}
