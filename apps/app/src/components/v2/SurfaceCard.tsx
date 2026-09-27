import type { ReactNode } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import { elevationCss } from "@mobile/theme/elevation";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Surfaces } from "@mobile/theme/v2Tokens";

/*
 * The v2 card: white on white with a hairline and a soft `card` shadow in light
 * (Gojek separates cards by hairline, not by a grey page); in dark, depth comes
 * from the #0F1110 -> card surface step, so no shadow is drawn.
 */
export function SurfaceCard({
  children,
  style,
  testID,
}: {
  readonly children: ReactNode;
  readonly style?: StyleProp<ViewStyle>;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: colors.card,
          borderColor: surfaces.borderSubtle,
          boxShadow: colors.isDark ? "none" : elevationCss(colors, "card"),
        },
        style,
      ]}
      testID={testID}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderRadius: v2Shape.card,
  },
});
