import type { ReactNode } from "react";
import type { StyleProp, TextProps, TextStyle } from "react-native";

import { Text } from "@mobile/theme/AppText";

import { GUIDE, GUIDE_LINE, type GuideSize } from "./guideTokens";

export type GTextProps = Omit<TextProps, "style"> & {
  readonly size: GuideSize;
  readonly bold?: boolean;
  readonly color?: string;
  readonly style?: StyleProp<TextStyle>;
  readonly children?: ReactNode;
};

/** Text at one guide size, its line height and Regular or Bold — nothing else (guide 2 of 7). */
export function GText({ size, bold = false, color = GUIDE.ink, style, ...rest }: GTextProps) {
  return (
    <Text
      {...rest}
      style={[{ color, fontSize: size, fontWeight: bold ? "700" : "400", lineHeight: GUIDE_LINE[size] }, style]}
      textRole="guide"
    />
  );
}
