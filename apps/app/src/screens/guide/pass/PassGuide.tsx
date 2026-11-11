import { useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import type { GoGoPassBrandedCheckoutProps } from "@mobile/billing/GoGoPassBrandedCheckout.types";
import { GoGoPassMark } from "@mobile/components/GoGoPassMark";
import { MEMBERSHIP_FAQ_ITEMS } from "@mobile/design/faqCatalog";
import { GuideCollapse } from "@mobile/design/guide/GuideCollapse";
import { GuideSelectedFill, GuideSpinIn } from "@mobile/design/guide/GuideMotion";
import { GuideButton, GuideIconDisc, GuideRoundButton, GuideSection, GuideTextLink } from "@mobile/design/guide/GuideControls";
import { GuideGradientFill } from "@mobile/design/guide/GuideGradient";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_BAND_STOPS, GUIDE_ROUND, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";
import { webMembershipLanding } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { ArrowLeft, Check, CheckCircle, DeviceMobile, Minus, Plus, Sparkles, Wallet, type IconComponent } from "@mobile/theme/icons";

import { GUIDE_NAV_CLEARANCE } from "../wallet/WalletGuide";
import type { PassNotice } from "./passGuideModel";

/** Today's page's trust strip, word for word (its Thai ships in the catalog). */
const TRUST = [
  "All charges are in Thai Baht (THB).",
  "Cancel anytime from your account — no lock-in.",
  "If you cancel, you keep full access until the end of your paid period.",
] as const;

export type PassGuideProps = {
  /** The offer card's three lines, already translated with the numbers the server grants. */
  benefits: readonly string[];
  checkout: GoGoPassBrandedCheckoutProps;
  /** Today's error line for the last checkout step, English for tc(); null when none. */
  errorLine: string | null;
  manageError: boolean;
  notice: PassNotice | null;
  onBack(): void;
  /** "Check membership status": shown after an error, mid-action, or while benefits are paused. */
  onCheckStatus?: () => void;
  /** "Manage subscription": an active member with a store link. */
  onManage?: () => void;
  /** The two perk bodies composed from the server's numbers. */
  perks: { boost: string; withdraw: string };
};

/** A plan to pick: name, price, the trial line; the picked one in Tint with a Green edge and tick. */
function PlanCard({
  badge,
  disabled,
  hint,
  label,
  onPress,
  picked,
  price,
}: {
  badge?: string;
  disabled: boolean;
  hint: string;
  label: string;
  onPress(): void;
  picked: boolean;
  price: string;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <MotionPressable
      hoverLift={false}
      pressScale={motion.scale.tilePress}
      accessibilityLabel={`${label}, ${price}`}
      accessibilityRole="radio"
      accessibilityState={{ checked: picked, disabled }}
      // RN Web does not turn accessibilityState into aria-checked (as GuideSegmented's aria-selected).
      aria-checked={picked}
      disabled={disabled}
      onPress={onPress}
      style={styles.plan}
    >
      {/* The chosen plan's tint and 2 point green edge fade in (founder option B, 2026-10-23). */}
      <GuideSelectedFill borderColor={g.green} color={g.tint} edgeWidth={2} outset={1} radius={16} selected={picked} />
      <View style={styles.planHead}>
        {badge ? (
          <View style={styles.badge}>
            <GText bold color={g.amber} size={10}>
              {badge}
            </GText>
          </View>
        ) : (
          <View />
        )}
        {picked ? (
          <View style={styles.tick}>
            <Check color={g.white} size={12} weight="bold" />
          </View>
        ) : (
          <View style={styles.tickOff} />
        )}
      </View>
      <GText bold numberOfLines={1} size={14}>
        {label}
      </GText>
      <GText bold color={picked ? g.greenText : g.ink} size={20}>
        {price}
      </GText>
      <GText color={g.ink2} numberOfLines={3} size={12}>
        {hint}
      </GText>
    </MotionPressable>
  );
}

/** One perk: a 40 Tint disc, the title in 16 Bold, the body in 12 Ink 2. */
function Perk({ body, icon, last = false, title }: { body: string; icon: IconComponent; last?: boolean; title: string }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <View style={[styles.perk, last ? null : styles.perkRule]}>
      <GuideIconDisc icon={icon} />
      <View style={styles.grow}>
        <GText bold size={16}>
          {title}
        </GText>
        <GText color={g.ink2} size={12}>
          {body}
        </GText>
      </View>
    </View>
  );
}

/** The FAQ as Personal information's rows: the question, a + that turns to −, the answer under it. */
function FaqRow({ answer, last, onPress, open, question }: { answer: string; last: boolean; onPress(): void; open: boolean; question: string }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const Icon = open ? Minus : Plus;
  // The mark spins only after a tap on this row; the one the page opens with stays still.
  const [tapped, setTapped] = useState(false);
  return (
    <View style={[styles.faq, last ? null : styles.perkRule]}>
      <MotionPressable
        hoverLift={false}
        pressScale={motion.scale.subtlePress}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        aria-expanded={open}
        onPress={() => {
          setTapped(true);
          onPress();
        }}
        style={styles.faqHead}
      >
        <GText bold numberOfLines={2} size={14} style={styles.grow}>
          {question}
        </GText>
        <GuideSpinIn key={open ? "open" : "closed"} spin={tapped}>
          <Icon color={g.green} size={20} />
        </GuideSpinIn>
      </MotionPressable>
      <GuideCollapse open={open}>
        <GText color={g.ink2} size={14}>
          {answer}
        </GText>
      </GuideCollapse>
    </View>
  );
}

/**
 * GoGoPass in the design guide (owner, 2026-10-18: "align with the UX/UI design
 * system, the same style as Personal information and My Rating Score"). The
 * Account bar and the page's name, the offer on the band's green, the plans as
 * two cards to pick from and one main button, then what the membership gives,
 * the yearly saving, the numbers and the FAQ. Every state, word and step is
 * today's page's: the purchase, restore and status calls come in through
 * `checkout` and the handlers, unchanged.
 */
export function PassGuide({ benefits, checkout, errorLine, manageError, notice, onBack, onCheckStatus, onManage, perks }: PassGuideProps) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const [openFaq, setOpenFaq] = useState(0);
  const { annualSelected, purchaseBusy = false, restoreBusy = false, showPurchaseAction = true } = checkout;
  const locked = purchaseBusy || restoreBusy;
  // One purchase or restore at a time, as today's checkout: a second tap while one runs does nothing.
  const actionLock = useRef(false);
  const runLocked = (action?: () => void | Promise<void>) => {
    if (!action || locked || actionLock.current) return;
    actionLock.current = true;
    void Promise.resolve(action()).finally(() => {
      actionLock.current = false;
    });
  };
  const active = notice?.tone === "active";
  const savings = webMembershipLanding.savings;
  return (
    <ScrollView contentContainerStyle={styles.scroll} style={styles.screen} testID="pass-guide-screen">
      <View style={[styles.bar, { paddingTop: insets.top }]}>
        <GuideRoundButton accessibilityLabel={tc("Back")} icon={ArrowLeft} onPress={onBack} />
        <GText bold size={16} style={styles.barWords}>
          {tc("Account")}
        </GText>
        <View style={styles.side} />
      </View>
      <View style={styles.titleRow}>
        <GoGoPassMark marginLeft={0} size={22} tier="gogopass" />
        <GText accessibilityRole="header" bold size={22}>
          {tc("GoGoPass")}
        </GText>
      </View>

      <View style={styles.body}>
        <View style={styles.offer} testID="pass-guide-offer">
          <GuideGradientFill stops={GUIDE_BAND_STOPS} />
          {active ? (
            <View style={styles.activePill}>
              <CheckCircle color={g.white} size={14} weight="fill" />
              <GText bold color={g.white} size={12}>
                {tc("GoGoPass is active")}
              </GText>
            </View>
          ) : (
            <GText bold color={g.onBandWords} size={12}>
              {tc("Membership offer")}
            </GText>
          )}
          <GText bold color={g.white} size={20}>
            {tc("Go premium for less than a coffee a week.")}
          </GText>
          <GText color={g.onBandWords} size={14}>
            {tc("New members get 3 months free, then ฿49/month or ฿490/year:")}
          </GText>
          <View style={styles.benefits}>
            {benefits.map((benefit) => (
              <View key={benefit} style={styles.benefit}>
                <Check color={g.white} size={16} weight="bold" />
                <GText color={g.white} numberOfLines={2} size={14} style={styles.grow}>
                  {benefit}
                </GText>
              </View>
            ))}
          </View>
        </View>

        {notice ? (
          <View role="status" style={styles.notice} testID="pass-guide-notice">
            {notice.tone === "active" ? <CheckCircle color={g.greenText} size={20} weight="fill" /> : <Sparkles color={g.greenText} size={20} />}
            <View style={styles.grow}>
              {notice.title ? (
                <GText bold color={g.greenText} size={14}>
                  {tc(notice.title)}
                </GText>
              ) : null}
              <GText color={notice.title ? g.ink2 : g.greenText} size={notice.title ? 12 : 14}>
                {tc(notice.body)}
              </GText>
            </View>
          </View>
        ) : null}

        <GuideSection title={tc("Choose your billing")}>
          <GText color={g.ink2} size={14}>
            {tc("Same membership - pick monthly flexibility or annual savings.")}
          </GText>
          <View accessibilityLabel={tc("Billing period")} accessibilityRole="radiogroup" style={styles.plans}>
            <PlanCard
              disabled={locked}
              hint={tc("3 months free, then ฿49/mo — cancel anytime")}
              label={tc("Monthly")}
              onPress={checkout.onSelectMonthly}
              picked={!annualSelected}
              price={tc("฿49/mo")}
            />
            <PlanCard
              badge={tc("Best value")}
              disabled={locked}
              hint={tc("3 months free, then ฿490/yr")}
              label={tc("Annual")}
              onPress={checkout.onSelectAnnual}
              picked={annualSelected}
              price={tc("฿490/yr")}
            />
          </View>
          <GText color={g.ink3} size={12}>
            {tc("New members get 3 months free. After the trial, you are billed at the selected plan price in THB.")}
          </GText>
          {showPurchaseAction ? (
            <GuideButton
              accessibilityLabel={tc(annualSelected ? "Start free for 3 months — then ฿490/year" : "Start free for 3 months — then ฿49/month")}
              disabled={locked && !purchaseBusy}
              // The purchase plays `commit` on this tap (the harder knock for real money) and
              // `rewardLanded` when it lands, so the kit's press would be a second haptic.
              haptic={undefined}
              label={tc(
                purchaseBusy ? "Starting secure checkout…" : annualSelected ? "Start free for 3 months — then ฿490/year" : "Start free for 3 months — then ฿49/month",
              )}
              loading={purchaseBusy}
              onPress={() => runLocked(checkout.onPurchase)}
              testID="pass-guide-purchase"
            />
          ) : null}
          {checkout.onRestore ? (
            <View style={styles.center}>
              <GuideTextLink label={tc(restoreBusy ? "Restoring…" : "Restore purchases")} onPress={() => runLocked(checkout.onRestore)} />
            </View>
          ) : null}
          {onManage ? <GuideButton kind="outline" label={tc("Manage subscription")} onPress={onManage} /> : null}
          {manageError ? (
            <GText color={g.red} size={14}>
              {tc("Could not open subscription management. Please try again.")}
            </GText>
          ) : null}
          {errorLine ? (
            <GText color={g.red} role="alert" size={14}>
              {tc(errorLine)}
            </GText>
          ) : null}
          {onCheckStatus ? <GuideButton kind="outline" label={tc("Check membership status")} onPress={onCheckStatus} /> : null}
          <View style={styles.trust}>
            {TRUST.map((line) => (
              <View key={line} style={styles.benefit}>
                <Check color={g.green} size={14} weight="bold" />
                <GText color={g.ink2} size={12} style={styles.grow}>
                  {tc(line)}
                </GText>
              </View>
            ))}
          </View>
        </GuideSection>

        <View style={styles.card} testID="pass-guide-perks">
          <Perk body={perks.withdraw} icon={Wallet} title={tc("Withdrawal fee discounts")} />
          <Perk body={perks.boost} icon={Sparkles} title={tc("Reward boosts")} />
          <Perk body={tc("Use the same GoGoCash account on iOS, Android, and web.")} icon={DeviceMobile} last title={tc("One pass, every platform")} />
        </View>

        <GuideSection title={tc(savings.heading)}>
          <GText color={g.ink2} size={14}>
            {tc(savings.subtitle)}
          </GText>
          <View style={styles.card}>
            <View style={[styles.saveRow, styles.perkRule]}>
              <GText color={g.ink2} size={14} style={styles.grow}>
                {tc(savings.monthlyLine)}
              </GText>
              <GText bold size={14}>
                {savings.monthlyValue}
              </GText>
            </View>
            <View style={[styles.saveRow, styles.perkRule]}>
              <GText color={g.ink2} size={14} style={styles.grow}>
                {tc(savings.annualLine)}
              </GText>
              <GText bold size={14}>
                {savings.annualValue}
              </GText>
            </View>
            <View style={[styles.saveRow, styles.saveTotal]}>
              <GText bold size={14} style={styles.grow}>
                {tc(savings.youSaveLabel)}
              </GText>
              <GText bold color={g.greenText} size={16}>
                {savings.youSaveValue}
              </GText>
            </View>
          </View>
          <GText color={g.ink3} size={12}>
            {tc(savings.footnote)}
          </GText>
        </GuideSection>

        <GuideSection title={tc(webMembershipLanding.socialProof.heading)}>
          <GText color={g.ink2} size={14}>
            {tc(webMembershipLanding.socialProof.subtitle)}
          </GText>
          <View style={styles.stats}>
            {webMembershipLanding.socialProof.stats.map((stat) => (
              <View key={stat.caption} style={styles.stat}>
                <GText bold color={g.greenText} size={20}>
                  {stat.value}
                </GText>
                <GText color={g.ink2} size={12}>
                  {tc(stat.caption)}
                </GText>
              </View>
            ))}
          </View>
        </GuideSection>

        <GuideSection title={tc("Billing & membership FAQ")}>
          <View style={styles.card}>
            {MEMBERSHIP_FAQ_ITEMS.map((item, index) => (
              <FaqRow
                answer={tc(item.answer)}
                key={item.question}
                last={index === MEMBERSHIP_FAQ_ITEMS.length - 1}
                onPress={() => setOpenFaq(index === openFaq ? -1 : index)}
                open={index === openFaq}
                question={tc(item.question)}
              />
            ))}
          </View>
        </GuideSection>
      </View>
    </ScrollView>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    activePill: { alignItems: "center", alignSelf: "flex-start", backgroundColor: g.onBandSoft, borderRadius: GUIDE_ROUND, flexDirection: "row", gap: 6, paddingHorizontal: 10, paddingVertical: 4 },
    badge: { backgroundColor: g.amberBg, borderRadius: GUIDE_ROUND, paddingHorizontal: 8, paddingVertical: 2 },
    bar: { alignItems: "center", flexDirection: "row", gap: 8 },
    barWords: { flex: 1, textAlign: "center" },
    benefit: { alignItems: "flex-start", flexDirection: "row", gap: 8 },
    benefits: { gap: 8, marginTop: 4 },
    body: { gap: 32, marginTop: 16 },
    card: { borderColor: g.line, borderRadius: 16, borderWidth: 1, overflow: "hidden" },
    center: { alignItems: "center" },
    faq: { gap: 8, paddingHorizontal: 16, paddingVertical: 14 },
    faqHead: { alignItems: "center", flexDirection: "row", gap: 12, minHeight: 24 },
    grow: { flex: 1, minWidth: 0 },
    notice: { alignItems: "flex-start", backgroundColor: g.tint, borderRadius: 12, flexDirection: "row", gap: 10, marginTop: -16, padding: 12 },
    offer: { borderRadius: 20, gap: 8, overflow: "hidden", padding: 20 },
    perk: { alignItems: "center", flexDirection: "row", gap: 12, padding: 16 },
    perkRule: { borderBottomColor: g.line, borderBottomWidth: 1 },
    plan: { backgroundColor: g.card, borderColor: g.line, borderRadius: 16, borderWidth: 1, flex: 1, gap: 4, minWidth: 0, padding: 14 },
    planHead: { alignItems: "center", flexDirection: "row", justifyContent: "space-between", marginBottom: 4, minHeight: 20 },
    plans: { flexDirection: "row", gap: 12 },
    saveRow: { alignItems: "center", flexDirection: "row", gap: 12, paddingHorizontal: 16, paddingVertical: 14 },
    saveTotal: { backgroundColor: g.tint },
    screen: { backgroundColor: g.page, flex: 1 },
    scroll: { paddingBottom: GUIDE_NAV_CLEARANCE, paddingHorizontal: 16, paddingTop: 12 },
    side: { width: 44 },
    stat: { backgroundColor: g.surface, borderRadius: 16, flex: 1, gap: 2, minWidth: 0, padding: 12 },
    stats: { flexDirection: "row", gap: 8 },
    tick: { alignItems: "center", backgroundColor: g.green, borderRadius: GUIDE_ROUND, height: 20, justifyContent: "center", width: 20 },
    tickOff: { borderColor: g.lineStrong, borderRadius: GUIDE_ROUND, borderWidth: 1.5, height: 20, width: 20 },
    titleRow: { alignItems: "center", flexDirection: "row", gap: 8, marginTop: 8 },
    trust: { gap: 6, marginTop: 4 },
  });
