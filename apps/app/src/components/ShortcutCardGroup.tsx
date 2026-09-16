import { useRouter } from "expo-router";
import { useState } from "react";
import { Image, StyleSheet, View } from "react-native";

import cashbackShortcutArt from "../../assets/shortcut-card-cashback.png";
import inviteFriendsShortcutArt from "../../assets/shortcut-card-invite-friends.png";
import missingOrdersShortcutArt from "../../assets/shortcut-card-track-order.png";
import termsShortcutArt from "../../assets/shortcut-card-terms.png";
import withdrawShortcutArt from "../../assets/shortcut-card-withdraw.png";
import { ContactSupportSection } from "@mobile/components/ContactSupportSection";
import { LearnCenterViewer } from "@mobile/components/LearnCenterViewer";
import { ShortcutCard } from "@mobile/components/ShortcutCard";
import {
  learnCenterGuideLinks,
  shortcutCardCatalog,
} from "@mobile/design/webDesignParity";
import { ORDER_ID_CLAIM_ROUTE } from "@mobile/features/orderIdClaim";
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
 * Missing Orders still keeps its own copy of this block: it owns a card order the other
 * pages do not share, and its Learn Center card carries page-specific wiring.
 *
 * Three kinds of destination live here, because the owner's card set has three:
 *
 * - `support` — the LINE official account, rendered by the shared `ContactSupportSection`
 *   so the app has exactly one Contact Support control (#1343).
 * - `cashback` — a Learn Center ARTICLE, opened by the in-app viewer rather than handing
 *   the member to a browser mid-task (owner decision 2026-08-15).
 * - everything else — a real in-app route, pushed as normal navigation.
 *
 * The pages that host these are behind the auth guard, and so are the routed
 * destinations, so a member seeing a card can always reach it — no card ever bounces
 * someone to the sign-in screen.
 */
const SHORTCUT_CARD_ROUTES = {
  terms: "/terms-of-service",
  withdraw: "/withdraw",
  missingOrders: ORDER_ID_CLAIM_ROUTE,
  inviteFriends: "/referral",
  missingInvite: "/missing-invite",
} as const;

const SHORTCUT_CARD_ART = {
  cashback: cashbackShortcutArt,
  terms: termsShortcutArt,
  withdraw: withdrawShortcutArt,
  /* The asset is named for the picture (a tracked parcel), the card for the job. */
  missingOrders: missingOrdersShortcutArt,
  inviteFriends: inviteFriendsShortcutArt,
  /*
   * Shares the invite-friends picture (owner call 2026-09-16). The two never
   * appear together: the invite-friends card exists to send a member TO the
   * Referral page, and this one only sits ON it.
   */
  missingInvite: inviteFriendsShortcutArt,
} as const;

export type ShortcutCardId = "support" | keyof typeof SHORTCUT_CARD_ART;

export function ShortcutCardGroup({
  cards,
}: {
  cards: readonly ShortcutCardId[];
}) {
  const router = useRouter();
  const tc = useCopy();
  /** Set while a Learn Center article is open over the page. */
  const [openGuideUrl, setOpenGuideUrl] = useState<string | null>(null);

  if (cards.length === 0) return null;

  return (
    <View style={styles.group}>
      {cards.map((id) => {
        /* Its own component, and deliberately not a catalog entry: one Contact Support
           control in the app, with one destination. */
        if (id === "support") {
          return <ContactSupportSection key={id} />;
        }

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
            onPress={() => {
              // The one card that opens an article rather than a screen.
              if (id === "cashback") {
                setOpenGuideUrl(learnCenterGuideLinks.shopping);
                return;
              }
              const route = SHORTCUT_CARD_ROUTES[id];
              if (route) router.push(route);
            }}
            title={tc(card.title)}
          />
        );
      })}
      {openGuideUrl ? (
        <LearnCenterViewer onClose={() => setOpenGuideUrl(null)} url={openGuideUrl} />
      ) : null}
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
