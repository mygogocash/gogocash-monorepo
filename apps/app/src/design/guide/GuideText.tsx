import type { ReactNode } from "react";
import type { StyleProp, TextProps, TextStyle } from "react-native";

import { Text } from "@mobile/theme/AppText";

import { GUIDE_LINE, type GuideSize } from "./guideTokens";
import { useGuide } from "./useGuide";

export type GTextProps = Omit<TextProps, "style"> & {
  readonly size: GuideSize;
  readonly bold?: boolean;
  readonly color?: string;
  readonly style?: StyleProp<TextStyle>;
  readonly children?: ReactNode;
};

/** Text at one guide size, its line height and Regular or Bold — nothing else (guide 2 of 7). */
export function GText({ size, bold = false, color, style, ...rest }: GTextProps) {
  const g = useGuide();
  return (
    <Text
      {...rest}
      style={[{ color: color ?? g.ink, fontSize: size, fontWeight: bold ? "700" : "400", lineHeight: GUIDE_LINE[size] }, style]}
      textRole="guide"
    />
  );
}
