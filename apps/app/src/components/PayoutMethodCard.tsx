import { StyleSheet, View } from "react-native";
import Svg, { Circle, Defs, LinearGradient, Path, RadialGradient, Rect, Stop } from "react-native-svg";

/* Through the theme's adapter, like every other icon in the app — `src/theme/icons.tsx` is
   the only module that imports phosphor directly, so a glyph swap lands in one place. */
import { Landmark as BankIcon } from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";

import { useCopy } from "@mobile/i18n/useCopy";
import { webWithdrawMethodPage } from "@mobile/design/webDesignParity";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { radii, typography } from "@mobile/theme/tokens";

/*
 * The saved payout method, drawn as a premium card.
 *
 * Founder call 2026-08-14, picked from a preview: Platinum on light, Obsidian on dark, the
 * bank seal (mark C of five shown), and a lift on BOTH grounds.
 *
 * It replaces a pale panel that put the holder's name in the largest type and left the
 * account number as a footnote. On a control whose only job is "which account does my money
 * land in", the number is what is being chosen, so it leads.
 */

/* Gradient ids are module constants. `url(#id)` resolves against a DOCUMENT-wide table on
   web, so an id built per render could let one card paint with another's fill. Every card on
   a page draws the same two gradients, so sharing one id each is correct as well as cheap —
   duplicate identical defs resolve to the first, which is visually the same object. */
const OBSIDIAN_BODY_GRADIENT = "payoutCardObsidianBody";
const OBSIDIAN_SHEEN_GRADIENT = "payoutCardObsidianSheen";
const PLATINUM_BODY_GRADIENT = "payoutCardPlatinumBody";
const PLATINUM_EDGE_GRADIENT = "payoutCardPlatinumEdge";
const PLATINUM_ARC_GRADIENT = "payoutCardPlatinumArc";

/** Real cards are ~1.586:1; this is that ratio at the width the list gives it. */
const CARD_MIN_HEIGHT = 196;

/** Gold carries the premium cue on the dark card; the light card uses the brand green. */
const SEAL_COLOR = { obsidian: "#E4C87E", platinum: "#00AA80" } as const;

export type PayoutMethodCardVariant = "obsidian" | "platinum";

/**
 * The account number as a card shows it.
 *
 * `maskAccountNumber` returns `****7890`, and it must keep doing so — the withdraw bank
 * picker shares it, and #1134 needs the raw value to stay digits-only for validation. So the
 * bullets are made HERE, at the one place that draws a card.
 *
 * An asterisk sits at the top of the line box, which reads as a raised prefix rather than a
 * mask; a bullet is vertically centred, which is why every real card uses one. A value with
 * no mask at all (a short account number is returned whole) is passed through untouched.
 */
export function formatPayoutCardNumber(masked: string): string {
  const parts = /^(\*+)(\d+)$/.exec(masked);

  return parts ? `${"•".repeat(parts[1].length)} ${parts[2]}` : masked;
}

/**
 * What a screen reader announces.
 *
 * The bullets would otherwise be read out one by one, so the label swaps them for the digits
 * they stand in for and names the parts in the order a person would say them.
 */
export function payoutMethodCardLabel({
  accountName,
  bankName,
  defaultLabel,
  isDefault,
  maskedAccount,
}: {
  accountName: string;
  bankName: string;
  defaultLabel: string;
  isDefault: boolean;
  maskedAccount: string;
}): string {
  const spoken = /(\d+)$/.exec(maskedAccount)?.[1] ?? maskedAccount;

  return [accountName, bankName, spoken, isDefault ? defaultLabel : null]
    .filter(Boolean)
    .join(", ");
}

/* ── Obsidian — the dark-mode ground ──────────────────────────────────────────────────
 * Near-black emerald with a cool sheen raking across the top-right, the way light catches
 * brushed metal, plus one faint diagonal so a flat fill does not read as plastic.
 */
function ObsidianGround() {
  return (
    <Svg height="100%" style={StyleSheet.absoluteFill} width="100%">
      <Defs>
        <LinearGradient id={OBSIDIAN_BODY_GRADIENT} x1="0" x2="1" y1="0" y2="1">
          <Stop offset="0" stopColor="#0C2119" />
          <Stop offset="0.55" stopColor="#12352A" />
          <Stop offset="1" stopColor="#071510" />
        </LinearGradient>
        <RadialGradient cx="0.82" cy="0.12" id={OBSIDIAN_SHEEN_GRADIENT} r="0.75">
          <Stop offset="0" stopColor="#5EEAD4" stopOpacity="0.30" />
          <Stop offset="1" stopColor="#5EEAD4" stopOpacity="0" />
        </RadialGradient>
      </Defs>
      <Rect fill={`url(#${OBSIDIAN_BODY_GRADIENT})`} height="100%" rx={20} width="100%" />
      <Rect fill={`url(#${OBSIDIAN_SHEEN_GRADIENT})`} height="100%" rx={20} width="100%" />
      <Path d="M-40 210 L200 -30 L260 -30 L20 210 Z" fill="#FFFFFF" fillOpacity={0.035} />
    </Svg>
  );
}

/* ── Platinum — the light-mode ground ─────────────────────────────────────────────────
 * Pale silver-mint, a hairline gradient edge, and one soft coloured halo.
 */
function PlatinumGround() {
  return (
    <Svg height="100%" style={StyleSheet.absoluteFill} width="100%">
      <Defs>
        <LinearGradient id={PLATINUM_BODY_GRADIENT} x1="0" x2="1" y1="0" y2="1">
          <Stop offset="0" stopColor="#FFFFFF" />
          <Stop offset="0.6" stopColor="#F2FAF6" />
          <Stop offset="1" stopColor="#DCEFE7" />
        </LinearGradient>
        <LinearGradient id={PLATINUM_EDGE_GRADIENT} x1="0" x2="1" y1="0" y2="1">
          <Stop offset="0" stopColor="#00CC99" stopOpacity="0.55" />
          <Stop offset="0.5" stopColor="#B8D8CC" stopOpacity="0.35" />
          <Stop offset="1" stopColor="#00CC99" stopOpacity="0.55" />
        </LinearGradient>
        <RadialGradient cx="0.9" cy="0.85" id={PLATINUM_ARC_GRADIENT} r="0.6">
          <Stop offset="0" stopColor="#00CC99" stopOpacity="0.28" />
          <Stop offset="1" stopColor="#00CC99" stopOpacity="0" />
        </RadialGradient>
      </Defs>
      <Rect fill={`url(#${PLATINUM_BODY_GRADIENT})`} height="100%" rx={20} width="100%" />
      <Rect fill={`url(#${PLATINUM_ARC_GRADIENT})`} height="100%" rx={20} width="100%" />
      {/* Inset by half the stroke, or the hairline is clipped by its own bounds. */}
      <Rect
        fill="none"
        height="99%"
        rx={20}
        stroke={`url(#${PLATINUM_EDGE_GRADIENT})`}
        strokeWidth={1.5}
        width="99.5%"
        x="0.25%"
        y="0.5%"
      />
      <Circle cx="86%" cy="24%" fill="#00CC99" fillOpacity={0.07} r="46" />
    </Svg>
  );
}

/** Mark C — the bank glyph inside a ring, so it reads as stamped rather than placed. */
function BankSeal({ variant }: { variant: PayoutMethodCardVariant }) {
  const styles = useThemedStyles(createPayoutMethodCardStyles);

  return (
    <View
      style={[styles.seal, variant === "obsidian" ? styles.sealOnDark : styles.sealOnLight]}
    >
      <BankIcon color={SEAL_COLOR[variant]} size={20} strokeWidth={1.5} />
    </View>
  );
}

export function PayoutMethodCard({
  accountName,
  bankName,
  isDefault,
  maskedAccount,
}: {
  accountName: string;
  bankName: string;
  isDefault: boolean;
  maskedAccount: string;
}) {
  const styles = useThemedStyles(createPayoutMethodCardStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const dark = colors.isDark;
  const variant: PayoutMethodCardVariant = dark ? "obsidian" : "platinum";
  const defaultLabel = tc(webWithdrawMethodPage.defaultLabel);

  return (
    <View
      accessibilityLabel={payoutMethodCardLabel({
        accountName,
        bankName,
        defaultLabel,
        isDefault,
        maskedAccount,
      })}
      style={[styles.card, dark ? styles.shadowOnDark : styles.shadowOnLight]}
    >
      {dark ? <ObsidianGround /> : <PlatinumGround />}

      <View style={styles.topRow}>
        <BankSeal variant={variant} />
        {isDefault ? (
          <View style={styles.defaultBadge}>
            <Text style={styles.defaultBadgeText}>{defaultLabel}</Text>
          </View>
        ) : null}
      </View>

      {/* The card's own text is hidden from assistive tech: the label above already says all
          of it, in an order that reads aloud, and without the bullet run. */}
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.bottom}>
        <Text style={dark ? styles.numberOnDark : styles.numberOnLight}>
          {formatPayoutCardNumber(maskedAccount)}
        </Text>
        <View style={styles.footRow}>
          <Text numberOfLines={1} style={dark ? styles.holderOnDark : styles.holderOnLight}>
            {accountName.toUpperCase()}
          </Text>
          <Text numberOfLines={1} style={dark ? styles.issuerOnDark : styles.issuerOnLight}>
            {bankName}
          </Text>
        </View>
      </View>
    </View>
  );
}

function createPayoutMethodCardStyles(colors: ThemeColors) {
  return StyleSheet.create({
    card: {
      borderRadius: 20,
      justifyContent: "space-between",
      minHeight: CARD_MIN_HEIGHT,
      overflow: "hidden",
      padding: 20,
      width: "100%",
    },
    /* Founder call: a lift on BOTH. The dark card can take a deep one; on the pale ground a
       shadow that strong reads as dirt, so the light card gets a wider, fainter spread. */
    shadowOnDark: { boxShadow: "0 10px 28px rgba(6, 40, 30, 0.28)" },
    shadowOnLight: { boxShadow: "0 8px 24px rgba(16, 53, 34, 0.10)" },

    seal: {
      alignItems: "center",
      borderRadius: radii.chip,
      borderWidth: 1,
      height: 34,
      justifyContent: "center",
      width: 34,
    },
    sealOnDark: {
      backgroundColor: "rgba(228,200,126,0.10)",
      borderColor: "rgba(228,200,126,0.55)",
    },
    sealOnLight: {
      backgroundColor: "rgba(0,170,128,0.08)",
      borderColor: "rgba(0,170,128,0.45)",
    },

    topRow: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
    },
    bottom: { gap: 10 },
    footRow: {
      alignItems: "flex-end",
      flexDirection: "row",
      gap: 12,
      justifyContent: "space-between",
    },

    /* The number is the headline — tracked, the way an embossed number reads. */
    numberOnDark: {
      color: "#FFFFFF",
      fontFamily: typography.family,
      fontSize: 28,
      fontWeight: "600",
      letterSpacing: 3,
    },
    numberOnLight: {
      color: "#0C2119",
      fontFamily: typography.family,
      fontSize: 28,
      fontWeight: "600",
      letterSpacing: 3,
    },
    holderOnDark: {
      color: "rgba(255,255,255,0.82)",
      flexShrink: 1,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "500",
      letterSpacing: 1.2,
    },
    holderOnLight: {
      color: "#3D6B5C",
      flexShrink: 1,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "500",
      letterSpacing: 1.2,
    },
    issuerOnDark: {
      color: "#FFFFFF",
      flexShrink: 1,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    issuerOnLight: {
      /* Deepened from the brand green: the bank name sits in the card's bottom-right, the
         DARKEST corner of the Platinum gradient plus its halo. It measured 3.6:1 there,
         under the 4.5:1 that 14px text needs; this reads 5.2:1 on the same ground. */
      color: "#006B4C",
      flexShrink: 1,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },

    /*
     * Founder call 2026-08-14: the label is white in light mode, as the preview drew it.
     *
     * So the GREEN moves rather than the label. White on the brand green is 2.97:1, under the
     * 4.5:1 this size needs; on the deep accent it is 8.5:1 — the same white, made readable by
     * the surface behind it instead of by overruling the choice.
     *
     * Dark mode keeps a near-black label on the mint badge (9.3:1). White there would be
     * 1.8:1, which is not a contrast margin but an invisible one.
     */
    defaultBadge: {
      backgroundColor: pickThemed(colors, colors.accent, colors.primaryDark),
      borderRadius: radii.chip,
      paddingHorizontal: 12,
      paddingVertical: 4,
    },
    defaultBadgeText: {
      color: pickThemed(colors, colors.white, colors.onPrimaryDark),
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "700",
      letterSpacing: 0.4,
    },
  });
}
