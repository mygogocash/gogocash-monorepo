import { Image, Linking, StyleSheet } from "react-native";

import contactSupportArt from "../../assets/shortcut-card-contact-support.png";
import { ShortcutCard } from "@mobile/components/ShortcutCard";
import {
  webContactSupport,
  webLineOfficialFab,
} from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";

function openExternalUrl(url: string) {
  if (typeof window !== "undefined" && typeof window.open === "function") {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  void Linking.openURL(url);
}

/**
 * #1343 — the one Contact Support section.
 *
 * There were two: Wallet had a tall explanatory block (icon + two prose lines + a LINE
 * card with title, subtitle and an external-link affordance) sitting ABOVE the cashback
 * overview, and Missing Orders had a bordered "Get help on LINE" button competing with
 * Submit claim. Both pulled attention toward an admin hand-off before the user had tried
 * the self-service action they came for.
 *
 * It became the shortcut card on 2026-08-14 (founder call), carrying the owner's headset +
 * LINE artwork. What it DOES is unchanged: one control, one destination — the LINE official
 * account. Being a single shared component is what makes that a one-file change across all
 * three places it appears (My Wallet loading, My Wallet, Missing Orders).
 *
 * Missing Orders dropped its "Contact Team Support" quick card in the same step: same
 * artwork, same meaning, and it would have sat directly above this one.
 *
 * It is still SECONDARY to each page's primary action — the card is wide but quiet, and it
 * stays below the thing the member came to do. Any new self-service surface should render
 * this rather than invent a third pattern.
 */
export function ContactSupportSection() {
  const tc = useCopy();

  return (
    <ShortcutCard
      accessibilityLabel={tc(webContactSupport.title)}
      accent={tc(webContactSupport.subtitle)}
      art={
        <Image
          accessibilityIgnoresInvertColors
          // Decorative: the card's own label already names it, so a screen reader should
          // not sit through the picture as well.
          alt=""
          resizeMode="contain"
          source={contactSupportArt}
          style={styles.art}
        />
      }
      onPress={() => openExternalUrl(webLineOfficialFab.href)}
      title={tc(webContactSupport.title)}
    />
  );
}

const styles = StyleSheet.create({
  /** Fills the card's artwork slot; the slot itself holds the proportions. */
  art: { height: "100%", width: "100%" },
});
