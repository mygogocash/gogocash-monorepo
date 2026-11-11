import { StyleSheet, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import { GuideSheet } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import type { AuthV2Country } from "@mobile/screens/v2/auth/AuthCountrySheetV2";
import { Text } from "@mobile/theme/AppText";
import { Check } from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import { SIGN_IN_B1_COPY } from "./signInB1Copy";

/**
 * Tapping the flag in the phone field (not drawn on the canvas: built from the
 * guide's sheet and list rows). One 52 row per country: flag, name, dial code,
 * and a green tick on the one in use.
 */
export function SignInCountrySheet({
  countries,
  onClose,
  onSelect,
  selectedCode,
  visible,
}: {
  countries: readonly AuthV2Country[];
  onClose(): void;
  onSelect(country: AuthV2Country): void;
  selectedCode: string;
  visible: boolean;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  return (
    <GuideSheet
      fromTop={160}
      gap={8}
      onClose={onClose}
      testID="guide-signin-country-sheet"
      // Sentence case (B1); today's page keeps its own "Select Country".
      title={tc(SIGN_IN_B1_COPY.selectCountry)}
      visible={visible}
    >
      <View>
        {countries.map((country, index) => {
          const selected = country.code === selectedCode;
          return (
            <MotionPressable
              hoverLift={false}
              pressScale={motion.scale.subtlePress}
              accessibilityLabel={`${tc(country.label)} ${country.dialCode}`}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected }}
              key={country.code}
              onPress={() => {
                // Only a real change ticks: the country already in use changes nothing.
                if (!selected) playHaptic("segmentChange");
                onSelect(country);
              }}
              pressedTint={g.surface}
              style={[styles.row, index > 0 ? styles.rowRule : null]}
            >
              <Text style={styles.flag}>{country.flag}</Text>
              <GText size={16} style={styles.name}>
                {tc(country.label)}
              </GText>
              <GText color={g.ink2} size={14}>
                {country.dialCode}
              </GText>
              <View style={styles.tick}>
                {selected ? (
                  <Check color={g.greenText} size={20} weight="bold" />
                ) : null}
              </View>
            </MotionPressable>
          );
        })}
      </View>
    </GuideSheet>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    flag: { fontSize: 20, lineHeight: 24 },
    name: { flex: 1 },
    row: { alignItems: "center", flexDirection: "row", gap: 12, height: 52 },
    rowRule: { borderTopColor: g.line, borderTopWidth: 1 },
    tick: { alignItems: "center", height: 24, width: 24 },
  });
