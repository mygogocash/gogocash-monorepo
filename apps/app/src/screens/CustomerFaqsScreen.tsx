import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef } from "react";
import {
  findNodeHandle,
  StyleSheet,
  useWindowDimensions,
  View,
  type ScrollView,
} from "react-native";

import { CustomerFaqAccordion } from "@mobile/components/CustomerFaqAccordion";
import {
  faqSectionAnchorTestId,
  scrollFaqSectionIntoView,
} from "@mobile/faq/faqSectionFocus";
import {
  parseFaqsSectionParam,
  type FaqsSectionId,
} from "@mobile/navigation/profileSectionNav";
import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { ShortcutCardGroup } from "@mobile/components/ShortcutCardGroup";
import { isDesignMixOn } from "@mobile/design/designMix";
import { customerFaqGroups } from "@mobile/design/faqCatalog";
import { mobileShellLayout } from "@mobile/design/webDesignParity";
import {
  resolveMarketLiveFeature,
  useSessionAppChrome,
} from "@mobile/navigation/appChrome";
import { referralCashBonusPercent, useReferralProgramme } from "@mobile/api/referralProgramme";
import { useCopy } from "@mobile/i18n/useCopy";
import { HowItWorksFaqRow } from "@mobile/howItWorks/HowItWorksFaqRow";
import { useHowItWorksEntry } from "@mobile/howItWorks/useHowItWorksEntry";
import { FaqsGuideRoute } from "@mobile/screens/guide/faqs/FaqsGuideRoute";
import { useFaqsView } from "@mobile/screens/guide/faqs/faqsView";
import { useQuestTaskRows } from "@mobile/quest/questTaskResource";
import { liveReferralRules } from "@mobile/referral/referralRewardCards";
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
  const { width } = useWindowDimensions();
  // FAQs design A (owner, 2026-10-15): phones only, behind its design-mix piece.
  const guide = width < mobileShellLayout.desktopBreakpoint && isDesignMixOn("guideFaqs");
  // Each layout's place (the guide's search, open questions and topic, today's open
  // questions) sits above that switch, so a crossing of the desktop line keeps it.
  const faqsView = useFaqsView();
  const tc = useCopy();
  // "How GoGoCash works" heads the page (design C1) while `how-it-works-v1` is on.
  const openHowItWorks = useHowItWorksEntry();
  // Same per-market switch the Referral screen reads: a market with referral
  // hidden should not answer questions about a programme it does not run.
  const chrome = useSessionAppChrome();
  // #2586 — the referral payout answer follows the rules the server runs, read
  // through the same gate as the Referral screen's points card.
  const referralRules = liveReferralRules(useQuestTaskRows().rows);
  // #2598 — the window answer quotes the live ceiling and window.
  const programme = useReferralProgramme();
  const groups = customerFaqGroups({
    // #3101 — the cash-bonus answers show only while the admin switch is on.
    cashBonus: referralCashBonusPercent(programme) !== null,
    friendPurchaseLimit: programme?.maxConversions,
    purchaseWindowDays: programme?.windowDays,
    referralLive: resolveMarketLiveFeature(chrome.features.referral, true),
    referralRules,
  });
  // Rail submenu deep-links (?section=): scroll to the group, or stay at the
  // page top for a bare /faqs. Group Views register here for the native
  // measure-layout path; web scrolls by anchor testID instead.
  const params = useLocalSearchParams<{ section?: string | string[] }>();
  const section = parseFaqsSectionParam(params.section);
  const pageScrollRef = useRef<ScrollView | null>(null);
  const groupRefs = useRef(new Map<FaqsSectionId, View>());
  useEffect(() => {
    if (!section) {
      return;
    }
    scrollFaqSectionIntoView(section, () => {
      const scroll = pageScrollRef.current;
      const anchor = groupRefs.current.get(section);
      if (!scroll || !anchor) return;
      const scrollHandle = findNodeHandle(scroll);
      if (!scrollHandle) return;
      anchor.measureLayout(
        scrollHandle,
        (_x, y) => {
          scroll.scrollTo({ animated: true, y: Math.max(0, y - 16) });
        },
        () => undefined,
      );
    });
  }, [section]);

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

  if (guide) {
    return (
      <FaqsGuideRoute
        groups={groups}
        onBack={goBackFromFaqs}
        onHowItWorks={openHowItWorks ?? undefined}
        section={section}
        viewState={faqsView}
      />
    );
  }

  return (
    <ProfileSubPageFrame
      onBackPress={goBackFromFaqs}
      scrollRef={pageScrollRef}
      title={tc("FAQs")}
    >
      {openHowItWorks ? <HowItWorksFaqRow onPress={openHowItWorks} /> : null}
      {groups.map((group) => (
        <View
          key={group.heading}
          ref={(node) => {
            if (node) {
              groupRefs.current.set(group.id, node);
            } else {
              groupRefs.current.delete(group.id);
            }
          }}
          style={styles.group}
          testID={faqSectionAnchorTestId(group.id)}
        >
          <Text style={styles.groupHeading}>{tc(group.heading)}</Text>
          <CustomerFaqAccordion
            items={group.items}
            openState={{
              index: faqsView.view.accordion[group.id] ?? 0,
              setIndex: (index) =>
                faqsView.setView((current) => ({
                  ...current,
                  accordion: { ...current.accordion, [group.id]: index },
                })),
            }}
          />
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
