import { StyleSheet, View } from "react-native";

import { useTheme } from "@mobile/theme/ThemeProvider";
import type { IconComponent } from "@mobile/theme/icons";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { v2Shape } from "@mobile/theme/v2Tokens";

const PLATE = 36;

/*
 * Decorative 36dp plate in the shop service tone (pastel tint, fg glyph) that
 * leads a card's first row, like GoFood's section glyphs. One hue per service,
 * so every plate on the shop page is the shop tone. Hidden from assistive tech
 * on the wrapping View — the row's text carries the meaning.
 */
export function ShopV2IconPlate({ Icon }: { readonly Icon: IconComponent }) {
  const { colors } = useTheme();
  const tone = getServiceTone(colors, "shop");
  return (
    <View
      accessibilityElementsHidden
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.plate, { backgroundColor: tone.tint }]}
    >
      <Icon color={tone.fg} size={20} weight="bold" />
    </View>
  );
}

const styles = StyleSheet.create({
  plate: {
    width: PLATE,
    height: PLATE,
    borderRadius: v2Shape.logo,
    alignItems: "center",
    justifyContent: "center",
  },
});
