import { View } from "react-native";
import Svg, { Circle, Ellipse, G, Path } from "react-native-svg";

import { pickThemed } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";

/**
 * Wallet-and-coins line art for the empty withdrawal-methods state.
 *
 * Traced verbatim from the owner's GoGoCash_Empty_Withdraw_Method_Illustration.svg
 * (2026-08-12). Two deliberate differences from the file:
 *
 *   - Its white background rect is dropped so the card colour shows through.
 *   - The viewBox is cropped to the drawing's own bounds plus a 40-unit margin.
 *     The file is a 1536x1024 canvas with the art inset; at that ratio the
 *     drawing would sit small inside a lot of empty space. A tighter crop was
 *     tried first and ran the ground shadow into the bottom edge.
 *
 * The file's greys were drawn for a white page and sit at 1.96-2.10:1 on it. On
 * the dark card they would be all but invisible, so dark lifts them to a single
 * grey at the same contrast against its own surface (owner call: "lighten the
 * strokes in dark"). Light keeps every original value.
 *
 * Decorative: the two lines of copy beside it carry the meaning, so it is hidden
 * from screen readers rather than given a label they would have to sit through.
 */
const VIEW_BOX = "111 93 1182 895";
const ASPECT_RATIO = 1182 / 895;

/** One lifted grey for dark — the file's five greys differ by at most 6/255. */
const DARK_STROKE = "#4A5250";

export function WithdrawMethodEmptyIllustration({ width = 200 }: { readonly width?: number }) {
  const { colors } = useTheme();
  const stroke = (light: string) => pickThemed(colors, light, DARK_STROKE);
  const height = Math.round(width / ASPECT_RATIO);

  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ height, width }}
      testID="withdraw-method-empty-illustration"
    >
      <Svg height={height} viewBox={VIEW_BOX} width={width}>
        {/* Ground shadow. #efefef is 1.15:1 on white; the dark value matches. */}
        <Ellipse
          cx="770"
          cy="914"
          fill={pickThemed(colors, "#efefef", "#242A28")}
          rx="410"
          ry="34"
        />

        <G fill="none" stroke={stroke("#b9b9b9")} strokeWidth="10">
          <Circle cx="304" cy="237" r="23" />
          <Circle cx="451" cy="382" r="20" />
          <Circle cx="293" cy="684" r="22" />
          <Circle cx="1225" cy="469" r="23" />
        </G>

        <G stroke={stroke("#b9b9b9")} strokeLinecap="round" strokeWidth="10">
          <Path d="M182 489v52M156 515h52" />
          <Path d="M1048 235v58M1019 264h58" />
          <Path d="M1109 617v58M1080 646h58" />
        </G>

        {/* Coin rising out of the wallet. */}
        <G fill="none" stroke={stroke("#b4b4b4")} strokeLinejoin="round" strokeWidth="10">
          <Ellipse cx="673" cy="251" rx="103" ry="113" />
          <Ellipse cx="645" cy="251" rx="103" ry="113" />
          <Ellipse cx="644" cy="251" rx="75" ry="86" />
          <Path d="M728 148c32 7 49 20 66 36" />
          <Path d="M727 354c30-8 51-21 67-41" />
        </G>

        {/* Up arrow. */}
        <G
          fill="none"
          stroke={stroke("#b7b7b7")}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="10"
        >
          <Path d="M685 518V416" />
          <Path d="M644 454l41-41 41 41" />
        </G>

        {/* Wallet body and clasp. */}
        <G
          fill="none"
          stroke={stroke("#b6b6b6")}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="10"
        >
          <Path d="M450 521h194" />
          <Path d="M722 521h126c30 0 52 22 52 52v279c0 28-22 50-50 50H502c-29 0-52-22-52-51V575c0-30 21-54 50-54" />
          <Path d="M474 526c14 21 33 27 66 27h326" />
          <Path d="M802 627h104c12 0 21 9 21 21v77c0 12-9 21-21 21H805c-28 0-51-23-51-51v-17c0-28 20-51 48-51z" />
          <Circle cx="815" cy="686" r="22" />
        </G>

        {/* Coin stack. */}
        <G fill="none" stroke={stroke("#b4b4b4")} strokeLinejoin="round" strokeWidth="9">
          <Path d="M691 865c0-17 42-31 94-31s94 14 94 31v37c0 17-42 31-94 31s-94-14-94-31z" />
          <Ellipse cx="785" cy="865" rx="94" ry="31" />
          <Path d="M716 808c0-16 37-29 83-29s83 13 83 29v41c0 16-37 29-83 29s-83-13-83-29z" />
          <Ellipse cx="799" cy="808" rx="83" ry="29" />
        </G>

        {/* Leaning coin. */}
        <G
          fill="none"
          stroke={stroke("#b3b3b3")}
          strokeLinejoin="round"
          strokeWidth="9"
          transform="translate(956 831) rotate(30)"
        >
          <Ellipse cx="0" cy="0" rx="89" ry="112" />
          <Ellipse cx="-20" cy="0" rx="89" ry="112" />
          <Ellipse cx="-20" cy="0" rx="65" ry="84" />
          <Path d="M55 -87c20 7 34 18 46 33" />
          <Path d="M53 87c21-8 35-18 48-34" />
        </G>
      </Svg>
    </View>
  );
}
