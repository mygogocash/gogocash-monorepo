import { ActivityIndicator, StyleSheet, View } from "react-native";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text, TextInput } from "@mobile/theme/AppText";
import { Check, ChevronDown, ChevronUp } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Space, v2StatusTone, v2Surfaces } from "@mobile/theme/v2Tokens";

import type { AuthV2InviteField } from "./authV2ViewModel";
import { AUTH_V2_FIELD, AUTH_V2_TARGET, AuthDecorative, AuthMessageLine } from "./authV2Parts";

/*
 * "Have an invite code?" for the Welcome v2 sign-in (brief 4.3, item 7): a
 * v2 restyle of InviteCodeField. A collapsed link; when opened, one underline
 * field in the phone step's shape.
 *
 * mobile-input-box-parity: this file mounts a text box and is listed in
 * NOT_YET_ADOPTED (an underline field has no box to match).
 *
 * Pure presentation. The open state, the typed code, the lookup and the
 * write into the pending-referral store all live in CustomerAuthScreen (the
 * same rules as the legacy field). Who invited the member is named once, in
 * the banner at the top of the form; this field only shows that the code
 * matched. It never blocks signing up, and it says nothing about a reward
 * for the friend (none exists).
 */
export function InviteCodeFieldV2({
  open,
  onToggle,
  value,
  onChangeText,
  checking,
  found,
  missed,
}: AuthV2InviteField) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const danger = v2StatusTone(colors, "danger");
  const tc = useCopy();
  const toggleLabel = tc("Have an invite code?");
  const placeholder = tc("Your friend's invite code");
  const lineColor = missed ? danger.fg : found ? colors.accentSoft : colors.controlLine;
  const lineWidth = missed || found ? AUTH_V2_FIELD.lineActive : AUTH_V2_FIELD.lineIdle;
  const Chevron = open ? ChevronUp : ChevronDown;

  return (
    <View style={styles.wrap} testID="auth-v2-invite-field">
      <SpringPressable
        accessibilityLabel={toggleLabel}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        // react-native-web reads the expanded state from aria-expanded.
        aria-expanded={open}
        contentStyle={styles.toggle}
        onPress={() => onToggle()}
        pressScale={motion.scale.subtlePress}
        style={styles.toggleOuter}
      >
        <Text style={[styles.toggleText, { color: colors.accentSoft }]}>{toggleLabel}</Text>
        <AuthDecorative>
          <Chevron color={colors.accentSoft} size={16} />
        </AuthDecorative>
      </SpringPressable>

      {open ? (
        <View>
          <View
            style={[styles.fieldRow, { borderBottomColor: lineColor, borderBottomWidth: lineWidth }]}
          >
            <TextInput
              accessibilityLabel={placeholder}
              autoCapitalize="characters"
              autoCorrect={false}
              maxLength={12}
              onChangeText={onChangeText}
              placeholder={placeholder}
              placeholderTextColor={colors.placeholder}
              style={[styles.input, { color: surfaces.inkStrong }]}
              value={value}
            />
            {checking ? <ActivityIndicator color={colors.muted} size="small" /> : null}
            {found && !checking ? (
              <AuthDecorative>
                <Check color={colors.accentSoft} size={18} weight="bold" />
              </AuthDecorative>
            ) : null}
          </View>
          {checking ? (
            <Text style={[styles.caption, { color: colors.muted }]}>{tc("Checking…")}</Text>
          ) : null}
          {missed ? (
            <AuthMessageLine
              kind="alert"
              text={tc("We don't know that code. Check it with your friend.")}
            />
          ) : null}
          <Text style={[styles.caption, { color: colors.muted }]}>
            {tc("Whoever invited you earns a bonus from your shopping.")}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    alignSelf: "stretch",
    marginTop: v2Space.md,
  },
  toggleOuter: {
    alignSelf: "center",
  },
  toggle: {
    alignItems: "center",
    flexDirection: "row",
    gap: v2Space.xxs,
    justifyContent: "center",
    minHeight: AUTH_V2_TARGET,
    paddingHorizontal: v2Space.xs,
  },
  toggleText: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
  },
  fieldRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: v2Space.sm,
    minHeight: AUTH_V2_FIELD.rowHeight,
  },
  input: {
    flex: 1,
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "600",
    letterSpacing: 2,
    minHeight: AUTH_V2_FIELD.inputHeight,
    minWidth: 0,
    paddingHorizontal: 0,
    paddingVertical: 0,
  },
  caption: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: v2Space.xs,
  },
});
