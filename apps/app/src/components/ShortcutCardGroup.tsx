import { useRouter } from "expo-router";
import { Image, StyleSheet, View } from "react-native";

import missingOrdersShortcutArt from "../../assets/shortcut-card-track-order.png";
import termsShortcutArt from "../../assets/shortcut-card-terms.png";
import withdrawShortcutArt from "../../assets/shortcut-card-withdraw.png";
import { ShortcutCard } from "@mobile/components/ShortcutCard";
import { shortcutCardCatalog } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";

/**
 * A group of shortcut cards for any page that wants them (owner decision
 * 2026-08-15, expanding the cards past Missing Orders onto Personal Information,
 * My Rating Score, Account Settings and Favorite Brands).
 *
 * A page opts in by naming the cards it wants — `<ShortcutCardGroup cards={["terms"]} />`
 * — so adding a card to another page is one line rather than a copy of this block.
 * Copy comes from `shortcutCardCatalog` so a reworded card changes everywhere at once.
 *
 * Missing Orders deliberately keeps its own group: it owns a card order the other
 * pages do not share, and it mixes in the Contact Support card plus a Learn Center
 * card that opens the in-app viewer instead of navigating.
 *
 * Every card here navigates to a real in-app route. The pages that host them are all
 * behind the auth guard, and so are most of these destinations, so a member seeing a
 * card can always reach it — no card ever bounces someone to the sign-in screen.
 */
const SHORTCUT_CARD_ROUTES = {
  terms: "/terms-of-service",
  withdraw: "/withdraw",
  missingOrders: "/missing-orders",
} as const;

const SHORTCUT_CARD_ART = {
  terms: termsShortcutArt,
  withdraw: withdrawShortcutArt,
  /* The asset is named for the picture (a tracked parcel), the card for the job. */
  missingOrders: missingOrdersShortcutArt,
} as const;

export type ShortcutCardId = keyof typeof SHORTCUT_CARD_ROUTES;

export function ShortcutCardGroup({
  cards,
}: {
  cards: readonly ShortcutCardId[];
}) {
  const router = useRouter();
  const tc = useCopy();

  if (cards.length === 0) return null;

  return (
    <View style={styles.group}>
      {cards.map((id) => {
        const card = shortcutCardCatalog[id];
        return (
          <ShortcutCard
            accessibilityLabel={`${tc(card.title)} ${tc(card.accent)}`}
            accent={tc(card.accent)}
            art={
              <Image
                accessibilityIgnoresInvertColors
                // Decorative: the card's own label already names it, so a screen
                // reader should not sit through the picture as well.
                alt=""
                resizeMode="contain"
                source={SHORTCUT_CARD_ART[id]}
                style={styles.art}
              />
            }
            key={id}
            onPress={() => router.push(SHORTCUT_CARD_ROUTES[id])}
            title={tc(card.title)}
          />
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  /** The rhythm Missing Orders established: one container, one gap. */
  group: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
  },
  /** Fills the card's artwork slot; the slot itself holds the proportions. */
  art: { height: "100%", width: "100%" },
});
