import { useEffect, useRef, type ComponentRef, type Ref } from "react";
import { StyleSheet, View } from "react-native";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { announcePolitely } from "@mobile/components/v2/chat/announcePolitely";
import { useCopy } from "@mobile/i18n/useCopy";
import { webSearchInputFocusReset } from "@mobile/screens/home/homeAssets";
import { Text, TextInput } from "@mobile/theme/AppText";
import { pickThemed } from "@mobile/theme/colorPalettes";
import { ArrowUp } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Space, v2StatusTone, v2Surfaces } from "@mobile/theme/v2Tokens";

/** What a caller's ref points at (to focus the field). */
export type ChatComposerInput = ComponentRef<typeof TextInput>;

/** 1–5 visible lines at 22dp, inside the 44dp box's vertical padding. */
const LINE = 22;
const MAX_LINES = 5;
/** Above and below the text; the height cap includes both (padding counts in the box). */
const PAD_V = 10;
const SEND = 36;
/** 36 + 4 either side = a 44dp target. */
const SEND_HIT_SLOP = 4;

/*
 * The support thread's composer (plan §10.5): the second v2 text box, next to
 * SearchPillV2, registered in mobile-input-box-parity with the app's default
 * box shape (44 tall, radius 16, 1.5 edge, 16 side padding). Multiline, one to
 * five visible lines; the send circle is grey and disabled while empty or over
 * the cap, primary when there is something to send. The draft is the caller's
 * React state and is never written to storage (T13).
 *
 * The counter is not a live region (TalkBack would read it on every key): a
 * screen reader hears it once when it appears, and `limitMessage` once when
 * the draft goes over the cap.
 */
export function ChatComposerV2({
  accessibilityLabel,
  canSend,
  counter,
  inputRef,
  limitMessage,
  onChangeText,
  onSend,
  placeholder,
  testID = "chat-composer",
  tooLong,
  value,
}: {
  readonly accessibilityLabel: string;
  readonly canSend: boolean;
  /** "1850/2000" once the draft nears the cap; null otherwise. */
  readonly counter: string | null;
  readonly inputRef?: Ref<ChatComposerInput>;
  /** Translated, e.g. "Messages can be up to 2,000 characters."; announced when the draft goes over. */
  readonly limitMessage?: string;
  readonly onChangeText: (value: string) => void;
  readonly onSend: () => void;
  readonly placeholder: string;
  readonly testID?: string;
  readonly tooLong: boolean;
  readonly value: string;
}) {
  const tc = useCopy();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const danger = v2StatusTone(colors, "danger").fg;
  const caption = v2StatusTone(colors, "neutral").fg;

  const counterShown = counter !== null;
  const announcedRef = useRef({ counterShown, tooLong });
  useEffect(() => {
    const before = announcedRef.current;
    announcedRef.current = { counterShown, tooLong };
    if (tooLong && !before.tooLong) {
      if (limitMessage) announcePolitely(limitMessage);
    } else if (counterShown && !before.counterShown && counter) {
      announcePolitely(counter);
    }
  }, [counter, counterShown, limitMessage, tooLong]);

  return (
    <View style={styles.row}>
      <View
        style={[
          styles.inputBox,
          {
            backgroundColor: colors.isDark ? colors.fieldMuted : colors.card,
            borderColor: tooLong ? danger : surfaces.borderSubtle,
          },
        ]}
      >
        <TextInput
          accessibilityLabel={accessibilityLabel}
          autoCorrect
          multiline
          onChangeText={onChangeText}
          placeholder={placeholder}
          // Clears 4.5:1 on the light field (same grey as the v2 search pill).
          placeholderTextColor={pickThemed(colors, "#6B6B6B", colors.muted)}
          ref={inputRef}
          scrollEnabled
          style={[styles.input, { color: colors.ink }, webSearchInputFocusReset]}
          testID={testID}
          textAlignVertical="top"
          value={value}
        />
        {counter ? (
          <Text
            style={[styles.counter, { color: tooLong ? danger : caption }]}
            testID={`${testID}-counter`}
          >
            {counter}
          </Text>
        ) : null}
      </View>
      <SpringPressable
        accessibilityLabel={tc("Send message")}
        accessibilityRole="button"
        accessibilityState={{ disabled: !canSend }}
        contentStyle={[
          styles.send,
          { backgroundColor: canSend ? colors.primary : pickThemed(colors, "#E3E6E4", "#2A302D") },
        ]}
        disabled={!canSend}
        haptic="primaryPress"
        hitSlop={SEND_HIT_SLOP}
        onPress={onSend}
        pressScale={motion.scale.press}
        testID={`${testID}-send`}
      >
        <ArrowUp
          color={canSend ? colors.onPrimaryDark : pickThemed(colors, "#8A928E", "#6F7773")}
          size={20}
          weight="bold"
        />
      </SpringPressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    alignItems: "flex-end",
    flexDirection: "row",
    gap: v2Space.xs,
  },
  inputBox: {
    flex: 1,
    minHeight: 44,
    borderRadius: 16,
    borderWidth: 1.5,
    paddingHorizontal: 16,
    justifyContent: "center",
  },
  input: {
    fontSize: 15,
    lineHeight: LINE,
    maxHeight: LINE * MAX_LINES + 2 * PAD_V,
    minHeight: LINE,
    paddingVertical: PAD_V,
  },
  counter: {
    alignSelf: "flex-end",
    fontSize: 13,
    lineHeight: 18,
    paddingBottom: 6,
  },
  send: {
    alignItems: "center",
    borderRadius: SEND / 2,
    height: SEND,
    justifyContent: "center",
    marginBottom: 4,
    width: SEND,
  },
});
