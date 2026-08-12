import { View } from "react-native";
import Svg, { Circle, Ellipse, G, Path, Rect } from "react-native-svg";

import { pickThemed } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";

/**
 * Wallet-and-coins line art for the empty withdrawal-methods state.
 *
 * Drawn to match the owner's reference image (2026-08-12). The accompanying
 * GoGoCash_Empty_Withdraw_Method_Illustration.svg was traced first and rejected:
 * that file is a rough approximation of the reference, not a vector of it, and
 * rendering it raw reproduces the same three faults the owner saw on screen —
 * the floating coin is a scribble of offset ovals rather than a coin with a rim,
 * the clasp sits inside the wallet body instead of protruding from its edge, and
 * the coin stack tangles with the leaning coin into one unreadable shape.
 *
 * So the geometry here is authored against the picture: a coin with a rim and a
 * back edge showing as a crescent, an arrow into the wallet, a wallet with a
 * fold line and a clasp on its right edge, a three-disc stack, and a coin
 * leaning against it. The file's palette and its decoration positions are kept.
 *
 * The greys were drawn for a white page and sit at ~2:1 on it. On the dark card
 * they would be all but invisible, so dark lifts them to a single grey at the
 * same contrast against its own surface (owner call: "lighten the strokes in
 * dark"). Light keeps every original value.
 *
 * Decorative: the two lines of copy beside it carry the meaning, so it is hidden
 * from screen readers rather than given a label they would have to sit through.
 */
const VIEW_BOX = "162 133 1109 848";
const ASPECT_RATIO = 1109 / 848;

/** One lifted grey for dark — the palette's five greys differ by at most 6/255. */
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
          cx="699"
          cy="907"
          fill={pickThemed(colors, "#efefef", "#242A28")}
          rx="393"
          ry="30"
        />

        <G fill="none" stroke={stroke("#b9b9b9")} strokeWidth="10">
          <Circle cx="348" cy="278" r="22" />
          <Circle cx="486" cy="406" r="20" />
          <Circle cx="338" cy="692" r="22" />
          <Circle cx="1204" cy="489" r="22" />
        </G>

        <G stroke={stroke("#b9b9b9")} strokeLinecap="round" strokeWidth="10">
          <Path d="M233 512v52M207 538h52" />
          <Path d="M1051 264v52M1025 290h52" />
          <Path d="M1108 634v52M1082 660h52" />
        </G>

        {/* Coin rising out of the wallet: face, rim, and the back edge as a crescent. */}
        <G fill="none" stroke={stroke("#b4b4b4")} strokeLinecap="round" strokeWidth="10">
          <Path d="M781 187A118 118 0 0 1 781 405" />
          <Circle cx="713" cy="296" r="118" />
          <Circle cx="713" cy="296" r="89" />
        </G>

        {/* Arrow, tipped clear of the coin. */}
        <G
          fill="none"
          stroke={stroke("#b7b7b7")}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="10"
        >
          <Path d="M719 529V436" />
          <Path d="M681 474l38-38 38 38" />
        </G>

        {/* Wallet: body, fold line, and the clasp protruding from the right edge. */}
        <G
          fill="none"
          stroke={stroke("#b6b6b6")}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="10"
        >
          <Rect height="373" rx="40" width="437" x="502" y="529" />
          <Path d="M508 556c8 12 22 18 42 18h335" />
          <Rect height="90" rx="45" width="151" x="798" y="640" />
          <Circle cx="849" cy="685" r="18" />
        </G>

        {/* Three-disc stack, in front of the wallet's bottom-right. */}
        <G fill="none" stroke={stroke("#b4b4b4")} strokeLinecap="round" strokeWidth="9">
          <Path d="M731 790v114" />
          <Path d="M921 790v114" />
          <Path d="M731 904a95 32 0 0 0 190 0" />
          <Path d="M731 866a95 32 0 0 0 190 0" />
          <Path d="M731 828a95 32 0 0 0 190 0" />
          <Ellipse cx="826" cy="790" rx="95" ry="32" />
        </G>

        {/* Coin leaning against the stack, top tilted right. */}
        <G
          fill="none"
          stroke={stroke("#b3b3b3")}
          strokeLinecap="round"
          strokeWidth="9"
          transform="translate(986 833) rotate(20)"
        >
          <Path d="M20 -92a64 98 0 0 1 0 190" />
          <Ellipse cx="0" cy="0" rx="64" ry="98" />
          <Ellipse cx="0" cy="0" rx="44" ry="74" />
        </G>
      </Svg>
    </View>
  );
}
