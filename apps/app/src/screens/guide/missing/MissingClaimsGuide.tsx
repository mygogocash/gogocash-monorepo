import { useState } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, View } from "react-native";
import { RefreshControl } from "@mobile/components/RefreshControl";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import type { CustomerMissingOrderClaim } from "@mobile/account/missingOrderResource";
import { GuideSelectedFill } from "@mobile/design/guide/GuideMotion";
import { GuideSearch } from "@mobile/design/guide/GuideBlocks";
import { GuideEmptyState, GuideRoundButton, GuideTextLink } from "@mobile/design/guide/GuideControls";
import { GuideSheet, GuideSheetPresence } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_ROUND, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { ChevronLeft, ChevronRight, MessageCircle, ReceiptText } from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import {
  MissingCard,
  MissingCopyValue,
  MissingDisc,
  MissingLine,
  MissingPage,
  MissingSteps,
  missingStyles,
  type MissingSection,
} from "./MissingGuideParts";
import {
  MISSING_GUIDE_STATUS_FILTERS,
  missingAmount,
  missingClaimSteps,
  missingDateFromIso,
  missingRowLine,
  missingStatus,
} from "./missingGuideModel";

export type MissingClaimsGuideProps = {
  onBack(): void;
  onSection(section: MissingSection): void;
  claims: readonly CustomerMissingOrderClaim[];
  status: "loading" | "error" | "ready";
  /** Already translated. */
  errorMessage: string;
  onRetry(): void;
  /** Pull to refresh: reads the list again (this page, these filters). */
  onRefresh?(): void;
  refreshing?: boolean;
  search: string;
  onSearch(value: string): void;
  /** A status from MISSING_GUIDE_STATUS_FILTERS. */
  filter: string;
  onFilter(value: string): void;
  /** A search or status is narrowing the list. */
  filtered: boolean;
  onClearFilters(): void;
  page: number;
  pageCount: number;
  total: number;
  onPage(page: number): void;
  /** In-app chat about this claim when it is on, LINE OA when it is off (owner, 2026-10-14). */
  onChat(claimId: string): void;
};

type Locale = "th" | "en" | "vi";

function useGuideLocale(): Locale {
  const active = useActiveLocale();
  return active === "th" ? "th" : active === "vi" ? "vi" : "en";
}

/**
 * The Under review tab as picked (owner, 2026-10-14): search, status chips and
 * Wallet-style claim rows ("order · date · amount", a coloured status word, an
 * arrow); a row opens the details pop-up. Presentation only: the list comes
 * from the server, filtered and paged there.
 */
export function MissingClaimsGuide(props: MissingClaimsGuideProps) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const locale = useGuideLocale();
  const [openId, setOpenId] = useState<string | null>(null);
  const open = props.claims.find((claim) => claim.id === openId) ?? null;
  // A member who has never sent a claim sees only the empty state (as drawn).
  const neverSent = props.status === "ready" && props.claims.length === 0 && !props.filtered;

  return (
    <MissingPage
      onBack={props.onBack}
      onSection={props.onSection}
      refreshControl={
        props.onRefresh ? (
          <RefreshControl onRefresh={props.onRefresh} progressViewOffset={insets.top} refreshing={props.refreshing ?? false} style={{ zIndex: 1 }} tintColor={g.greenText} />
        ) : undefined
      }
      section="review"
      testID="missing-guide-claims"
    >
      {neverSent ? (
        <View style={styles.empty}>
          <GuideEmptyState icon={ReceiptText} line={tc("Claims you submit will appear here with their review status.")} title={tc("No missing conversions yet")} />
        </View>
      ) : (
        <>
          <View style={styles.search}>
            <GuideSearch onChange={props.onSearch} placeholder={tc("Search store or order ID")} value={props.search} />
          </View>
          <ScrollView contentContainerStyle={styles.chips} horizontal showsHorizontalScrollIndicator={false} style={styles.chipsRow}>
            {MISSING_GUIDE_STATUS_FILTERS.map((option) => {
              const on = option.value === props.filter;
              return (
                <MotionPressable
                  hoverLift={false}
                  accessibilityLabel={tc(option.label)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  hitSlop={{ bottom: 4, top: 4 }}
                  key={option.value}
                  onPress={() => {
                    // Only a real change ticks: the filter already on changes nothing.
                    if (!on) playHaptic("segmentChange");
                    props.onFilter(option.value);
                  }}
                  style={styles.chip}
                >
                  <GuideSelectedFill borderColor={g.tint} color={g.tint} outset={1} radius={GUIDE_ROUND} selected={on} />
                  <GText bold={on} color={on ? g.green : g.ink} size={14}>
                    {tc(option.label)}
                  </GText>
                </MotionPressable>
              );
            })}
          </ScrollView>
          <ClaimList locale={locale} onOpen={setOpenId} props={props} />
        </>
      )}
      <GuideSheetPresence>{open ? <DetailsSheet claim={open} locale={locale} onChat={props.onChat} onClose={() => setOpenId(null)} /> : null}</GuideSheetPresence>
    </MissingPage>
  );
}

function ClaimList({ locale, onOpen, props }: { locale: Locale; onOpen(id: string): void; props: MissingClaimsGuideProps }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  if (props.status === "loading") {
    return <ActivityIndicator accessibilityLabel={tc("Loading missing conversions")} color={g.greenText} style={styles.state} />;
  }
  if (props.status === "error") {
    return (
      <View style={styles.state}>
        <GText bold size={16} style={missingStyles.center}>
          {tc("We could not load missing conversions")}
        </GText>
        <GText color={g.ink2} size={14} style={missingStyles.center}>
          {props.errorMessage}
        </GText>
        <GuideTextLink label={tc("Try again")} onPress={props.onRetry} />
      </View>
    );
  }
  if (props.claims.length === 0) {
    return (
      <View style={styles.state}>
        <GText bold size={16} style={missingStyles.center}>
          {tc("No claims match")}
        </GText>
        <GText color={g.ink2} size={14} style={missingStyles.center}>
          {tc("Try a different word or status.")}
        </GText>
        <GuideTextLink label={tc("Clear filters")} onPress={props.onClearFilters} />
      </View>
    );
  }
  return (
    <View style={styles.list}>
      {props.claims.map((claim, index) => {
        const status = missingStatus(claim.status, g);
        const shop = claim.merchantName || tc("Shop");
        return (
          <MotionPressable
            hoverLift={false}
            pressScale={motion.scale.subtlePress}
            accessibilityLabel={`${shop}, ${tc(status.word)}`}
            accessibilityRole="button"
            key={claim.id}
            onPress={() => onOpen(claim.id)}
            pressedTint={g.surface}
            style={[styles.row, index < props.claims.length - 1 ? styles.rowLine : null]}
            testID={`missing-guide-claim-${claim.id}`}
          >
            <MissingDisc />
            <View style={missingStyles.words}>
              <GText numberOfLines={1} size={16}>
                {shop}
              </GText>
              <GText color={g.ink3} numberOfLines={1} size={12}>
                {missingRowLine(claim, locale)}
              </GText>
              <GText color={status.color} size={12}>
                {tc(status.word)}
              </GText>
            </View>
            <ChevronRight color={g.ink3} size={16} />
          </MotionPressable>
        );
      })}
      {props.pageCount > 1 ? (
        <View style={styles.pager}>
          <GuideRoundButton accessibilityLabel={tc("Previous page")} icon={ChevronLeft} onPress={() => props.onPage(Math.max(1, props.page - 1))} />
          <GText color={g.ink2} size={14}>
            {tc("Page {page} of {pageCount} · {total} claims", { page: props.page, pageCount: props.pageCount, total: props.total })}
          </GText>
          <GuideRoundButton
            accessibilityLabel={tc("Next page")}
            icon={ChevronRight}
            onPress={() => props.onPage(Math.min(props.pageCount, props.page + 1))}
          />
        </View>
      ) : null}
    </View>
  );
}

function DetailsSheet({
  claim,
  locale,
  onChat,
  onClose,
}: {
  claim: CustomerMissingOrderClaim;
  locale: Locale;
  onChat(claimId: string): void;
  onClose(): void;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const status = missingStatus(claim.status, g);
  return (
    <GuideSheet centerTitle onClose={onClose} testID="missing-guide-details" title={tc("Claim details")} visible>
      <View style={styles.detailsHead}>
        <MissingDisc />
        <View style={missingStyles.words}>
          <GText bold numberOfLines={1} size={16}>
            {claim.merchantName || tc("Shop")}
          </GText>
          <GText color={status.color} size={12}>
            {tc(status.word)}
          </GText>
        </View>
        <GText bold size={16}>
          {missingAmount(claim.orderAmount, claim.currency)}
        </GText>
      </View>
      <MissingCard>
        <MissingSteps
          brand={claim.merchantName}
          steps={missingClaimSteps(claim, locale, undefined, g)}
        />
      </MissingCard>
      <View style={styles.detailsLines}>
        <MissingCard compact>
          <MissingLine label={tc("Reference number")}>
            <MissingCopyValue value={claim.id} />
          </MissingLine>
          <MissingLine label={tc("Order ID")}>
            <MissingCopyValue value={claim.orderId} />
          </MissingLine>
          <MissingLine label={tc("Purchase Date")}>
            <GText size={14}>{missingDateFromIso(claim.purchaseDate, locale)}</GText>
          </MissingLine>
        </MissingCard>
      </View>
      <MotionPressable
        hoverLift={false}
        accessibilityLabel={tc("Chat with us about this claim")}
        accessibilityRole="button"
        onPress={() => onChat(claim.id)}
        pressedTint={g.surface}
        style={[styles.chat]}
        testID="missing-guide-chat"
      >
        <MessageCircle color={g.ink} size={20} weight="fill" />
        <GText bold size={14}>
          {tc("Chat with us about this claim")}
        </GText>
      </MotionPressable>
    </GuideSheet>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    chat: {
      alignItems: "center",
      backgroundColor: g.card,
      borderColor: g.line,
      borderRadius: GUIDE_ROUND,
      borderWidth: 1,
      flexDirection: "row",
      gap: 8,
      height: 52,
      justifyContent: "center",
    },
    chip: {
      alignItems: "center",
      backgroundColor: g.card,
      borderColor: g.line,
      borderRadius: GUIDE_ROUND,
      borderWidth: 1,
      height: 36,
      justifyContent: "center",
      paddingHorizontal: 14,
    },
    chips: { gap: 8 },
    chipsRow: { flexGrow: 0, marginTop: 12 },
    detailsHead: { alignItems: "center", flexDirection: "row", gap: 12 },
    detailsLines: { marginTop: -4 },
    empty: { paddingTop: 64 },
    list: { marginTop: 16 },
    pager: { alignItems: "center", flexDirection: "row", justifyContent: "space-between", marginTop: 16 },
    row: { alignItems: "center", flexDirection: "row", gap: 12, paddingVertical: 12 },
    rowLine: { borderBottomColor: g.line, borderBottomWidth: 1 },
    search: { marginTop: 24 },
    state: { alignItems: "center", gap: 8, paddingVertical: 48 },
  });
