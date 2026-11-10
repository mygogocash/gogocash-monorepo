import { StyleSheet, type StyleProp, type TextStyle } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { Eye, EyeSlash } from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";
import {
  AMOUNT_HIDDEN_COPY,
  MASKED_AMOUNT,
  hiddenAmountA11y,
  maskAmountText,
  setAmountsHidden,
  useAmountsHidden,
} from "@mobile/wallet/hideAmounts";

/**
 * Classic-layout stand-in for GuideMoneyText / GuideMoneyEye. Same device
 * choice (`gogocash.hideAmounts.v1`). The guide pages keep their own green-band
 * eye; this one is ink, for the wallet card, the phone hero, and MyCashback.
 */
export function useMaskedFigure(text: string): {
  text: string;
  a11y?: ReturnType<typeof hiddenAmountA11y>;
} {
  const tc = useCopy();
  const hidden = useAmountsHidden();
  if (!hidden) return { text };
  const masked = maskAmountText(text);
  if (masked === text) return { text };
  return { text: masked, a11y: hiddenAmountA11y(tc(AMOUNT_HIDDEN_COPY)) };
}

/** A single string that already includes its unit, such as "3,180.24 THB". */
export function MaskedAmountText({
  numberOfLines,
  style,
  text,
}: {
  numberOfLines?: number;
  style?: StyleProp<TextStyle>;
  text: string;
}) {
  const figure = useMaskedFigure(text);
  return (
    <Text numberOfLines={numberOfLines} style={style} {...(figure.a11y ?? {})}>
      {figure.text}
    </Text>
  );
}

/**
 * Amount and currency as the surrounding row already lays them out. A fragment
 * on purpose: an extra wrapper would break the metric row's flex. `nestedCurrency`
 * keeps the phone cell's currency inside the amount text, with the leading space.
 */
export function MaskedAmountPair({
  adjustsFontSizeToFit,
  amount,
  amountStyle,
  currency,
  currencyStyle,
  nestedCurrency = false,
  numberOfLines,
}: {
  adjustsFontSizeToFit?: boolean;
  amount: string;
  amountStyle?: StyleProp<TextStyle>;
  currency?: string;
  currencyStyle?: StyleProp<TextStyle>;
  nestedCurrency?: boolean;
  numberOfLines?: number;
}) {
  const tc = useCopy();
  const hidden = useAmountsHidden();
  const hideFigure = hidden && /\d/.test(amount);
  const a11y = hideFigure ? hiddenAmountA11y(tc(AMOUNT_HIDDEN_COPY)) : undefined;
  const shownAmount = hideFigure ? MASKED_AMOUNT : amount;

  if (nestedCurrency) {
    return (
      <Text
        adjustsFontSizeToFit={adjustsFontSizeToFit}
        numberOfLines={numberOfLines}
        style={amountStyle}
        {...(a11y ?? {})}
      >
        {shownAmount}
        {currency ? <Text style={currencyStyle}>{` ${currency}`}</Text> : null}
      </Text>
    );
  }

  return (
    <>
      <Text
        adjustsFontSizeToFit={adjustsFontSizeToFit}
        numberOfLines={numberOfLines}
        style={amountStyle}
        {...(a11y ?? {})}
      >
        {shownAmount}
      </Text>
      {currency ? <Text style={currencyStyle}>{currency}</Text> : null}
    </>
  );
}

/** The eye for a classic money card. Toggles the same key the guide pages read. */
export function HideAmountsEye() {
  const tc = useCopy();
  const { colors } = useTheme();
  const hidden = useAmountsHidden();
  const Icon = hidden ? Eye : EyeSlash;
  return (
    <MotionPressable
      accessibilityLabel={tc(hidden ? "Show balance" : "Hide balance")}
      accessibilityRole="button"
      hoverLift={false}
      onPress={() => {
        void setAmountsHidden(!hidden);
      }}
      style={styles.eye}
      testID="hide-amounts-eye"
    >
      <Icon color={colors.ink} size={18} />
    </MotionPressable>
  );
}

const styles = StyleSheet.create({
  eye: {
    alignItems: "center",
    flexShrink: 0,
    height: 44,
    justifyContent: "center",
    width: 44,
  },
});
