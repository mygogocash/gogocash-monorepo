import { Fragment, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import type { CustomerFaqItem } from "@mobile/components/CustomerFaqAccordion";
import { KeyboardAwareScreen } from "@mobile/components/KeyboardAwareScreen";
import type { CustomerFaqGroup } from "@mobile/design/faqCatalog";
import { GuideSelectedFill } from "@mobile/design/guide/GuideMotion";
import { GuideChevron, GuideCollapse } from "@mobile/design/guide/GuideCollapse";
import { GuideSearch } from "@mobile/design/guide/GuideBlocks";
import { GuideEmptyState, GuideIconDisc, GuideRoundButton, GuideSection } from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_EDGE, GUIDE_ROUND, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import {
  ArrowLeft,
  BookOpen,
  ChevronRight,
  Coins,
  ExternalLink,
  MessageCircle,
  Package,
  Search,
  ShieldCheck,
  Wallet,
  type IconComponent,
} from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import {
  FAQS_GUIDE_GROUP_WORDS,
  faqsGuideFilters,
  faqsGuideMatches,
  faqsGuideVisibleGroups,
  type FaqsGuideFilter,
  type FaqsGuideGroupId,
} from "./faqsGuideModel";
import { useFaqsView, type FaqsViewState } from "./faqsView";

export type FaqsGuideLinkId = "cashback" | "missingOrders" | "withdraw" | "terms";

export type FaqsGuideProps = {
  /** In-app support chat when it is on for this member, LINE OA otherwise (as Missing orders). */
  chat: "inApp" | "line";
  groups: readonly CustomerFaqGroup[];
  initialFilter: FaqsGuideFilter;
  onBack(): void;
  onChat(): void;
  onLink(id: FaqsGuideLinkId): void;
  /** "How GoGoCash works" as the first row (design C1); absent while its flag is off. */
  onHowItWorks?: () => void;
  /**
   * The page's place (search, open questions, topic), kept by CustomerFaqsScreen across the
   * desktop line. Left out, the page keeps its own.
   */
  viewState?: FaqsViewState;
};

/** Today's picture cards, as the drawn rows (same destinations). */
const LINKS: ReadonlyArray<{ icon: IconComponent; id: FaqsGuideLinkId; label: string }> = [
  { icon: Coins, id: "cashback", label: "How to get cashback" },
  { icon: Package, id: "missingOrders", label: "Report a missing order" },
  { icon: Wallet, id: "withdraw", label: "Withdraw" },
  { icon: ShieldCheck, id: "terms", label: "Terms of Service" },
];

/**
 * FAQs, design A as picked (canvas "คำถามที่พบบ่อย", owner 2026-10-15): a search
 * box and topic buttons over plain question rows whose answers open underneath.
 * Typing shows only the matching questions (each with its topic above), or a
 * "nothing found" note with the chat card. Below: the chat card and four rows to
 * the pages today's picture cards open. The questions are faqCatalog's own.
 */
export function FaqsGuide(props: FaqsGuideProps) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const ownViewState = useFaqsView();
  const { view, setView } = props.viewState ?? ownViewState;
  const { open, query } = view;
  // The topic the page opened on (a ?section= link's group, or All), read once as before.
  // A topic pressed since is kept with it, so a link to another group still opens there.
  const [openedOn] = useState<FaqsGuideFilter>(props.initialFilter);
  const kept =
    view.topic !== null && view.topic.openedOn === openedOn
      ? view.topic.filter
      : openedOn;
  // A topic whose group the market has hidden since (referral) falls back to the topic the
  // page opened on, then to All, so the page never selects a button it no longer draws.
  const topics = faqsGuideFilters(props.groups);
  const filter = topics.includes(kept)
    ? kept
    : topics.includes(openedOn)
      ? openedOn
      : "all";
  const setFilter = (next: FaqsGuideFilter) =>
    setView((current) => ({ ...current, topic: { filter: next, openedOn } }));
  const setQuery = (next: string) =>
    setView((current) => ({ ...current, query: next }));
  const searching = query.trim().length > 0;
  const found = searching ? faqsGuideMatches(props.groups, query, tc) : [];
  const toggle = (key: string) =>
    setView((current) => {
      const next = new Set(current.open);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return { ...current, open: next };
    });
  const row = (groupId: FaqsGuideGroupId, item: CustomerFaqItem, index: number, last: boolean, label?: string) => {
    const key = `${groupId}:${item.question}`;
    return (
      <QuestionRow
        answer={tc(item.answer, item.values)}
        key={key}
        label={label}
        last={last}
        onPress={() => toggle(key)}
        open={open.has(key)}
        question={tc(item.question)}
        testID={`faqs-guide-question-${groupId}-${index}`}
      />
    );
  };

  return (
    <View style={styles.root} testID="faqs-guide">
      <KeyboardAwareScreen contentContainerStyle={[styles.page, { paddingBottom: insets.bottom + 40, paddingTop: insets.top + 16 }]}>
        <View style={styles.topBar}>
          <View style={styles.side}>
            <GuideRoundButton accessibilityLabel={tc("Back")} icon={ArrowLeft} onPress={props.onBack} />
          </View>
          <GText accessibilityRole="header" bold size={16}>
            {tc("FAQs")}
          </GText>
          <View style={styles.side} />
        </View>
        {props.onHowItWorks ? (
          <View style={[styles.card, styles.howItWorks]} testID="how-it-works-entry-faqs">
            <MotionPressable
              hoverLift={false}
              pressScale={motion.scale.subtlePress}
              accessibilityLabel={tc("How GoGoCash works")}
              accessibilityRole="button"
              onPress={props.onHowItWorks}
              pressedTint={g.surface}
              style={styles.linkRow}
            >
              <GuideIconDisc icon={BookOpen} />
              <GText size={16} style={styles.grow}>
                {tc("How GoGoCash works")}
              </GText>
              <ChevronRight color={g.ink3} size={16} />
            </MotionPressable>
          </View>
        ) : null}
        <View style={styles.search}>
          <GuideSearch onChange={setQuery} placeholder={tc("Search questions")} value={query} />
        </View>
        {!searching ? (
          <>
            <ScrollView contentContainerStyle={styles.chips} horizontal showsHorizontalScrollIndicator={false} style={styles.chipsRow} testID="faqs-guide-chips">
              {topics.map((id) => {
                const on = id === filter;
                const label = tc(id === "all" ? "All" : FAQS_GUIDE_GROUP_WORDS[id].chip);
                return (
                  <MotionPressable
                    hoverLift={false}
                    accessibilityLabel={label}
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }}
                    // RN Web does not turn accessibilityState into aria-selected (as AgeWheel).
                    aria-selected={on}
                    hitSlop={{ bottom: 4, top: 4 }}
                    key={id}
                    onPress={() => setFilter(id)}
                    style={styles.chip}
                  >
                    <GuideSelectedFill borderColor={g.tint} color={g.tint} outset={1} radius={GUIDE_ROUND} selected={on} />
                    <GText bold={on} color={on ? g.green : g.ink} size={14}>
                      {label}
                    </GText>
                  </MotionPressable>
                );
              })}
            </ScrollView>
            {faqsGuideVisibleGroups(props.groups, filter).map((group) => (
              <View key={group.id} style={styles.group}>
                <GText accessibilityRole="header" bold size={16}>
                  {tc(FAQS_GUIDE_GROUP_WORDS[group.id].title)}
                </GText>
                <View>{group.items.map((item, index) => row(group.id, item, index, index === group.items.length - 1))}</View>
              </View>
            ))}
          </>
        ) : found.length > 0 ? (
          <View style={styles.found}>
            {found.map((match, index) => row(match.groupId, match.item, index, index === found.length - 1, tc(FAQS_GUIDE_GROUP_WORDS[match.groupId].chip)))}
          </View>
        ) : (
          <View style={styles.empty}>
            <GuideEmptyState icon={Search} line={tc("Try another word, or chat with our team")} title={tc("No matching questions")} />
          </View>
        )}
        <View style={styles.help}>
          <GuideSection title={tc("Need more help?")}>
            <ChatCard chat={props.chat} onPress={props.onChat} />
          </GuideSection>
        </View>
        {!searching || found.length > 0 ? (
          <View style={styles.help}>
            <GuideSection title={tc("Go to other pages")}>
              <View style={styles.card}>
                {LINKS.map((link, index) => (
                  <Fragment key={link.id}>
                    {index > 0 ? <View style={styles.linkDivider} /> : null}
                    <MotionPressable
                      hoverLift={false}
                      pressScale={motion.scale.subtlePress}
                      accessibilityLabel={tc(link.label)}
                      accessibilityRole="button"
                      onPress={() => props.onLink(link.id)}
                      pressedTint={g.surface}
                      style={[styles.linkRow]}
                    >
                      <GuideIconDisc icon={link.icon} />
                      <GText size={16} style={styles.grow}>
                        {tc(link.label)}
                      </GText>
                      <ChevronRight color={g.ink3} size={16} />
                    </MotionPressable>
                  </Fragment>
                ))}
              </View>
            </GuideSection>
          </View>
        ) : null}
      </KeyboardAwareScreen>
    </View>
  );
}

/** A plain row (as drawn): the question 16 with a caret; its answer opens underneath in 14 Ink 2. */
function QuestionRow({
  answer,
  label,
  last,
  onPress,
  open,
  question,
  testID,
}: {
  answer: string;
  label?: string;
  last: boolean;
  onPress(): void;
  open: boolean;
  question: string;
  testID: string;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <View style={last ? null : styles.divider} testID={testID}>
      <MotionPressable hoverLift={false} pressScale={motion.scale.subtlePress} accessibilityLabel={question} accessibilityRole="button" accessibilityState={{ expanded: open }} aria-expanded={open} onPress={onPress} style={styles.question}>
        <View style={styles.questionHead}>
          <View style={styles.words}>
            {label ? (
              <GText color={g.ink3} size={12}>
                {label}
              </GText>
            ) : null}
            <GText size={16}>{question}</GText>
          </View>
          <GuideChevron color={g.ink3} open={open} />
        </View>
        <GuideCollapse open={open}>
          <GText color={g.ink2} size={14} style={styles.answer}>
            {answer}
          </GText>
        </GuideCollapse>
      </MotionPressable>
    </View>
  );
}

/** The one chat card: LINE OA (opens outside) or, when it is on, the in-app chat. */
function ChatCard({ chat, onPress }: { chat: FaqsGuideProps["chat"]; onPress(): void }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const line = chat === "line";
  const title = tc(line ? "Chat with us on LINE" : "Chat with us");
  return (
    <MotionPressable
      hoverLift={false}
      accessibilityLabel={title}
      accessibilityRole={line ? "link" : "button"}
      onPress={onPress}
      pressedTint={g.surface}
      style={[styles.chat]}
      testID="faqs-guide-chat"
    >
      <View style={styles.chatDisc}>
        <MessageCircle color={g.green} size={20} weight="fill" />
      </View>
      <View style={styles.words}>
        <GText size={16}>{title}</GText>
        <GText color={g.ink3} size={12}>
          {tc(line ? "Our team answers every question" : "Ask GoGoCash Support here in the app.")}
        </GText>
      </View>
      {line ? <ExternalLink color={g.ink3} size={20} /> : <ChevronRight color={g.ink3} size={16} />}
    </MotionPressable>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    answer: { marginTop: 8, paddingRight: 32 },
    card: { borderColor: g.line, borderRadius: 16, borderWidth: 1, overflow: "hidden", paddingHorizontal: 16 },
    chat: { alignItems: "center", borderColor: g.line, borderRadius: 16, borderWidth: 1, flexDirection: "row", gap: 12, minHeight: 64, paddingHorizontal: 16, paddingVertical: 12 },
    chatDisc: { alignItems: "center", backgroundColor: g.tint, borderRadius: GUIDE_ROUND, height: 40, justifyContent: "center", width: 40 },
    chip: { alignItems: "center", backgroundColor: g.card, borderColor: g.line, borderRadius: GUIDE_ROUND, borderWidth: 1, height: 36, justifyContent: "center", paddingHorizontal: 14 },
    chips: { gap: 8 },
    chipsRow: { flexGrow: 0, marginTop: 16 },
    divider: { borderBottomColor: g.line, borderBottomWidth: 1 },
    empty: { marginTop: 8 },
    found: { marginTop: 24 },
    group: { gap: 4, marginTop: 24 },
    grow: { flex: 1, minWidth: 0 },
    help: { marginTop: 32 },
    howItWorks: { marginTop: 24 },
    /** Under the words only, past the 40 disc and its 12 gap (as drawn). */
    linkDivider: { backgroundColor: g.line, height: 1, marginLeft: 52 },
    linkRow: { alignItems: "center", flexDirection: "row", gap: 12, minHeight: 64 },
    page: { paddingHorizontal: GUIDE_EDGE },
    question: { minHeight: 56, paddingVertical: 16 },
    questionHead: { alignItems: "center", flexDirection: "row", gap: 12 },
    root: { backgroundColor: g.page, flex: 1 },
    search: { marginTop: 24 },
    side: { flex: 1, flexDirection: "row", minWidth: 44 },
    topBar: { alignItems: "center", flexDirection: "row" },
    words: { flex: 1, gap: 2, minWidth: 0 },
  });
