import { useRouter } from "expo-router";
import { StyleSheet, View } from "react-native";

import { CustomerFaqAccordion } from "@mobile/components/CustomerFaqAccordion";
import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { ShortcutCardGroup } from "@mobile/components/ShortcutCardGroup";
import { customerFaqGroups } from "@mobile/design/faqCatalog";
import {
  resolveMarketLiveFeature,
  useSessionAppChrome,
} from "@mobile/navigation/appChrome";
import { useCopy } from "@mobile/i18n/useCopy";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";
import { Text } from "@mobile/theme/AppText";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

/**
 * FAQs — every answer in the app, on one page (owner call 2026-08-17).
 *
 * The three sets it gathers still render on Missing Orders, Invite your Friends and
 * GoGoPass; this is a second way in, for a member who has a question before they are
 * anywhere near the page that answers it. `faqCatalog` holds the groups, and points at
 * the very objects those pages render, so the two views can never disagree.
 *
 * Groups are direct children of the frame, so each takes the locked 24 between
 * sections. A wrapper around them would have no gap of its own and would render them
 * flush — the defect Privacy Center hit when it adopted this layout.
 */
export function CustomerFaqsScreen() {
  const styles = useThemedStyles(createCustomerFaqsScreenStyles);
  const router = useRouter();
  const tc = useCopy();
  // Same per-market switch the Referral screen reads: a market with referral
  // hidden should not answer questions about a programme it does not run.
  const chrome = useSessionAppChrome();
  const groups = customerFaqGroups({
    referralLive: resolveMarketLiveFeature(chrome.features.referral, true),
  });

  /*
   * The frame's default back row is a fixed Link to /profile, which is right only for a
   * page reached from the Profile menu. This one is also opened from a FAQs link inside
   * another page, so the fixed link would jump the member over whatever they were
   * reading. /profile is the fallback when there is no history to return to.
   */
  const goBackFromFaqs = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace("/profile");
  };

  return (
    <ProfileSubPageFrame onBackPress={goBackFromFaqs} title={tc("FAQs")}>
      {groups.map((group) => (
        <View key={group.heading} style={styles.group}>
          <Text style={styles.groupHeading}>{tc(group.heading)}</Text>
          <CustomerFaqAccordion items={group.items} />
        </View>
      ))}
      {/*
       * Somewhere to go when an answer was not enough (owner call 2026-08-17). LINE
       * leads, because it is the fallback for "none of this helped"; the four app
       * destinations follow. Below the answers, never above them — a member came here
       * to read, and a hand-off offered first would talk them out of self-service.
       */}
      <ShortcutCardGroup
        cards={["support", "cashback", "missingOrders", "withdraw", "terms"]}
      />
    </ProfileSubPageFrame>
  );
}

function createCustomerFaqsScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
    /* Heading to its own list only. The 24 BETWEEN groups is the frame's. */
    group: {
      gap: 12,
    },
    groupHeading: sectionHeaderStyle(colors),
  });
}
