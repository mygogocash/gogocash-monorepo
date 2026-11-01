import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import { KeyboardAwareScreen } from "@mobile/components/KeyboardAwareScreen";
import { PaidOnlyWithdrawNotice } from "@mobile/components/PaidOnlyWithdrawNotice";
import { GuideCopyPill } from "@mobile/design/guide/GuideBlocks";
import { GuideButton, GuideRoundButton } from "@mobile/design/guide/GuideControls";
import { useCountUp } from "@mobile/design/guide/useCountUp";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { GuideChevron, GuideCollapse } from "@mobile/design/guide/GuideCollapse";
import { GuideSelectedFill, GuideSpinIn } from "@mobile/design/guide/GuideMotion";
import { GuideSheet, GuideSheetPresence } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_EDGE, GUIDE_ROUND, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import { withdrawCopy } from "@mobile/screens/customerMoneyAction/moneyActionCopy";
import { MethodMark, useMethodWords } from "@mobile/screens/guide/method/MethodMark";
import { walletLongDate } from "@mobile/screens/guide/wallet/walletGuideModel";
import { TextInput } from "@mobile/theme/AppText";
import {
  ArrowLeft,
  BadgePercent,
  CalendarDays,
  Check,
  CheckCircle,
  ChevronUp,
  Coins,
  HelpCircle,
  Info,
  PencilLine,
  Plus,
  ReceiptText,
  ShieldCheck,
  Wallet,
  X,
  type IconComponent,
} from "@mobile/theme/icons";
import type { PayoutMethod } from "@mobile/withdraw/payoutMethodModel";
import type { WithdrawAmountProblem } from "@mobile/withdraw/withdrawAmountProblem";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import { WITHDRAW_CHIP_COUNT_MS, WITHDRAW_QUICK_AMOUNTS, cutThb, withdrawAmountInput, withdrawGuideMethods, type WithdrawGuideReceipt } from "./withdrawGuideModel";

export type WithdrawGuideProps = {
  onBack(): void;
  /** Withdrawable GoGoCash; null while unknown. */
  available: number | null;
  amount: string;
  onChangeAmount(value: string): void;
  amountProblem: WithdrawAmountProblem;
  methods: readonly PayoutMethod[];
  selectedMethodId: string;
  onSelectMethod(id: string): void;
  onAddMethod(): void;
  onManageMethods(): void;
  coupon: {
    input: string;
    onChange(value: string): void;
    /** The applied code, once the server quoted it. */
    applied: string | null;
    applying: boolean;
    /** Already translated. */
    error: string | null;
    discount: number;
    onApply(): void;
    onRemove(): void;
  };
  /** The fee this withdrawal pays (after any coupon). */
  fee: number;
  /** The plain fee per withdrawal, for the rules. */
  baseFee: number;
  minimum: number;
  /**
   * #3107: the paid-only cut-over the server announces (ISO instant); the
   * notice sits under the amount. Null or absent shows nothing.
   */
  paidOnlyFrom?: string | null;
  /** The business-day range shown to the member, for example "3-5". */
  processingDays: string;
  /** MyCashback added to this withdrawal; 0 when none is. */
  myCashback: number;
  /** The member has MyCashback linked with some available. */
  hasMyCashback: boolean;
  /** Withdrawable GoGoCash a member needs before MyCashback is added. */
  mcbFloor: number;
  receive: number | null;
  /** Already translated. */
  errors: readonly string[];
  withdrawing: boolean;
  /** Checks the form (and says why not); true opens the check sheet. */
  onNext(): boolean;
  onConfirm(): void;
  receipt: WithdrawGuideReceipt | null;
  onBackToWallet(): void;
  onHistory(): void;
};

/**
 * Withdraw, design B (owner approved 2026-10-14, canvas "ถอนเงิน" WdrR3*):
 * fill → check sheet → request sent. The account is a normal dropdown above
 * the coupon code; MyCashback, when included, is one line of the summary.
 * Presentation only: every rule, quote and the submit stay in
 * CustomerMoneyActionScreen.
 */
export function WithdrawGuide(props: WithdrawGuideProps) {
  return props.receipt ? <WithdrawSent props={props} receipt={props.receipt} /> : <WithdrawFill props={props} />;
}

function TopBar({ left, right, title }: { left?: ReactNode; right?: ReactNode; title?: string }) {
  const styles = useGuideStyles(createStyles);
  return (
    <View style={styles.topBar}>
      <View style={styles.side}>{left}</View>
      {title ? (
        <GText accessibilityRole="header" bold size={16}>
          {title}
        </GText>
      ) : null}
      <View style={[styles.side, styles.sideEnd]}>{right}</View>
    </View>
  );
}

function BottomBar({ children }: { children: ReactNode }) {
  const styles = useGuideStyles(createStyles);
  const insets = useSafeAreaInsets();
  return <View style={[styles.bottomBar, { paddingBottom: insets.bottom + 12 }]}>{children}</View>;
}

function Amount({ value }: { value: number }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <View style={styles.amountRow}>
      <GText bold size={28}>
        {cutThb(value)}
      </GText>
      <GText bold color={g.ink2} size={16} style={styles.amountUnit}>
        THB
      </GText>
    </View>
  );
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <View style={styles.line}>
      <GText color={g.ink2} size={14}>
        {label}
      </GText>
      <View style={styles.lineEnd}>{children}</View>
    </View>
  );
}

function MoneyLines({ amount, fee, myCashback }: { amount: number; fee: number; myCashback: number }) {
  const tc = useCopy();
  return (
    <>
      {myCashback > 0 ? (
        <>
          <Line label={tc("GoGoCash amount")}>
            <GText size={14}>{`${cutThb(amount)} THB`}</GText>
          </Line>
          <Line label={tc("From MyCashback")}>
            <GText size={14}>{`${cutThb(myCashback)} THB`}</GText>
          </Line>
        </>
      ) : (
        <Line label={tc("Withdrawal total")}>
          <GText size={14}>{`${cutThb(amount)} THB`}</GText>
        </Line>
      )}
      <Line label={tc("Fee")}>
        <GText size={14}>{`−${cutThb(fee)} THB`}</GText>
      </Line>
    </>
  );
}

function Errors({ errors }: { errors: readonly string[] }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  if (errors.length === 0) return null;
  return (
    <View accessibilityRole="alert" style={styles.errors}>
      {errors.map((message) => (
        <GText color={g.red} key={message} size={14}>
          {message}
        </GText>
      ))}
    </View>
  );
}

/** The open account list's height: its gap and border, a 61 row per method, then Add (53) and Manage (52). */
function menuHeight(methodCount: number): number {
  return 8 + 2 + methodCount * 61 + 53 + 52;
}

function amountNumber(amount: string): number {
  const value = Number(amount.replace(/,/g, "").trim());
  return Number.isFinite(value) ? value : 0;
}

function WithdrawFill({ props }: { props: WithdrawGuideProps }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const words = useMethodWords();
  const [menuOpen, setMenuOpen] = useState(false);
  const [couponOpen, setCouponOpen] = useState(false);
  // A code (typed, applied or brought from Daily Rewards) or its message is never hidden.
  const couponShown = couponOpen || Boolean(props.coupon.applied || props.coupon.input || props.coupon.error);
  const [checkOpen, setCheckOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const methods = withdrawGuideMethods(props.methods);
  const selected = methods.find((method) => method.id === props.selectedMethodId) ?? null;
  const amount = amountNumber(props.amount);

  // While the request is being sent, the check sheet stays: closing it would read as cancelling.
  const closeCheck = () => {
    if (!props.withdrawing) setCheckOpen(false);
  };

  const next = () => {
    setMenuOpen(false);
    if (props.onNext()) setCheckOpen(true);
  };

  return (
    <View style={styles.root} testID="withdraw-guide-screen">
      <KeyboardAwareScreen
        contentContainerStyle={[styles.page, { paddingBottom: 32, paddingTop: insets.top + 16 }]}
        showsVerticalScrollIndicator={false}
      >
        <TopBar
          left={<GuideRoundButton accessibilityLabel={tc("Back")} icon={ArrowLeft} onPress={props.onBack} />}
          right={<GuideRoundButton accessibilityLabel={tc("Withdrawal rules")} icon={HelpCircle} onPress={() => setRulesOpen(true)} />}
          title={tc(withdrawCopy.screenTitle)}
        />
        <AmountBox props={props} />
        <PaidOnlyWithdrawNotice
          from={props.paidOnlyFrom}
          style={styles.notice}
          testID="withdraw-paid-only-notice"
        />
        <View style={[styles.group, styles.accountGroup]}>
          <GText color={g.ink2} size={14}>
            {tc("Withdraw to account")}
          </GText>
          <View style={styles.dropdownWrap}>
            <MotionPressable
              hoverLift={false}
              accessibilityLabel={`${tc("Withdraw to account")}: ${selected ? words(selected).place : tc("Choose a payout method")}`}
              accessibilityRole="button"
              aria-expanded={menuOpen}
              onPress={() => setMenuOpen((open) => !open)}
              style={[styles.field, menuOpen ? styles.fieldOpen : null]}
              testID="withdraw-guide-account"
            >
              {selected ? <MethodMark method={selected} /> : null}
              <View style={styles.fieldWords}>
                <GText numberOfLines={1} size={16}>
                  {selected ? words(selected).name : tc("Choose a payout method")}
                </GText>
                {selected ? (
                  <GText color={g.ink3} numberOfLines={1} size={12}>
                    {selected.type === "promptpay" ? words(selected).masked : tc("To account {account}", { account: words(selected).masked })}
                  </GText>
                ) : null}
              </View>
              <GuideChevron color={g.ink2} open={menuOpen} />
            </MotionPressable>
            {/* The list hangs under the field; inside, it folds open and shut (founder option B, 2026-10-23). */}
            <View style={styles.menuHang}>
              <GuideCollapse open={menuOpen}>
              {/* RN's Role list has no "listbox"; react-native-web passes it straight to the DOM. */}
              <View role={"listbox" as never} style={styles.menu}>
                {methods.map((method) => {
                  const picked = method.id === props.selectedMethodId;
                  const w = words(method);
                  return (
                    <MotionPressable
                      hoverLift={false}
                      pressScale={motion.scale.subtlePress}
                      accessibilityLabel={w.place}
                      aria-selected={picked}
                      key={method.id}
                      onPress={() => {
                        props.onSelectMethod(method.id);
                        setMenuOpen(false);
                      }}
                      role="option"
                      style={[styles.menuRow, styles.menuLine, picked ? styles.menuPicked : null]}
                    >
                      <MethodMark method={method} />
                      <View style={styles.fieldWords}>
                        <GText numberOfLines={1} size={16}>
                          {w.name}
                        </GText>
                        <GText color={g.ink3} numberOfLines={1} size={12}>
                          {method.type === "promptpay" ? w.masked : tc("To account {account}", { account: w.masked })}
                        </GText>
                      </View>
                      {picked ? <Check color={g.green} size={20} /> : <View style={styles.tickSpace} />}
                    </MotionPressable>
                  );
                })}
                <MotionPressable
                  hoverLift={false}
                  pressScale={motion.scale.subtlePress}
                  accessibilityLabel={tc("Add a withdrawal method")}
                  accessibilityRole="button"
                  onPress={() => {
                    setMenuOpen(false);
                    props.onAddMethod();
                  }}
                  style={[styles.menuAction, styles.menuLine]}
                >
                  <Plus color={g.greenText} size={20} />
                  <GText color={g.greenText} size={16}>
                    {tc("Add a withdrawal method")}
                  </GText>
                </MotionPressable>
                <MotionPressable
                  hoverLift={false}
                  pressScale={motion.scale.subtlePress}
                  accessibilityLabel={tc(withdrawCopy.manageMethod)}
                  accessibilityRole="button"
                  onPress={() => {
                    setMenuOpen(false);
                    props.onManageMethods();
                  }}
                  style={styles.menuAction}
                >
                  <PencilLine color={g.ink2} size={20} />
                  <GText color={g.ink2} size={16}>
                    {tc(withdrawCopy.manageMethod)}
                  </GText>
                </MotionPressable>
              </View>
              </GuideCollapse>
            </View>
          </View>
        </View>
        {/* No sum under the coupon (owner, 2026-10-14): Next's check sheet shows the calculation. */}
        <CouponBox open={couponShown} onOpen={() => setCouponOpen((open) => !open)} props={props} />
        {checkOpen ? null : <Errors errors={props.errors} />}
        {/* The open list hangs over the page; a phone's scroll area does not count it, so room is added. */}
        <GuideCollapse open={menuOpen}>
          <View style={{ height: menuHeight(methods.length) }} testID="withdraw-guide-menu-room" />
        </GuideCollapse>
      </KeyboardAwareScreen>
      <BottomBar>
        <GuideButton label={tc("Next")} onPress={next} testID="withdraw-guide-next" />
      </BottomBar>
      <GuideSheetPresence>{checkOpen ? (
        <GuideSheet onClose={closeCheck} testID="withdraw-guide-check" title={tc("Confirm your withdrawal")} visible>
          <View style={styles.checkHero}>
            <GText color={g.ink2} size={14}>
              {tc(withdrawCopy.receiveLabel)}
            </GText>
            <Amount value={props.receive ?? 0} />
          </View>
          <View style={styles.card}>
            <Line label={tc("Paid to")}>
              {selected ? (
                <>
                  <MethodMark method={selected} size={24} />
                  <GText size={14}>{words(selected).place}</GText>
                </>
              ) : null}
            </Line>
            <View style={styles.divider} />
            <MoneyLines amount={amount} fee={props.fee} myCashback={props.myCashback} />
            {/* Names the coupon that took the fee off (owner, 2026-10-14). */}
            {props.coupon.applied ? (
              <Line label={tc(withdrawCopy.couponLabel)}>
                <GText size={14}>{props.coupon.applied}</GText>
              </Line>
            ) : null}
          </View>
          <View style={styles.note}>
            <ShieldCheck color={g.ink3} size={16} />
            <GText color={g.ink2} size={12} style={styles.noteWords}>
              {tc("Our accountant checks every request, then pays into your account within {days} business days", { days: props.processingDays })}
            </GText>
          </View>
          <Errors errors={props.errors} />
          <View>
            <GuideButton label={tc("Confirm and withdraw")} loading={props.withdrawing} onPress={props.onConfirm} testID="withdraw-guide-confirm" />
            <MotionPressable hoverLift={false} accessibilityLabel={tc("Edit")} accessibilityRole="button" disabled={props.withdrawing} onPress={closeCheck} style={styles.textButton}>
              <GText color={g.ink2} size={14} style={styles.underline}>
                {tc("Edit")}
              </GText>
            </MotionPressable>
          </View>
        </GuideSheet>
      ) : null}</GuideSheetPresence>
      <GuideSheetPresence>{rulesOpen ? <RulesSheet onClose={() => setRulesOpen(false)} props={props} /> : null}</GuideSheetPresence>
    </View>
  );
}

function AmountBox({ props }: { props: WithdrawGuideProps }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const problem = props.amountProblem;
  // "THB" sits right after the number (as drawn), the pair centred. On a phone
  // the box sizes itself to its text in the same frame (native measure), so it
  // never clips and scrolls a figure, typing or counting. A browser input
  // cannot, so on the web the box takes a hidden copy's measured width.
  const web = Platform.OS === "web";
  const [numberWidth, setNumberWidth] = useState(0);
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);
  // A quick amount counts up to it (founder option B, 2026-10-23), in the box
  // itself: the form takes the final amount at once and only the shown figure
  // moves. Typing never counts. Reduce Motion shows the amount at once.
  const reducedMotion = useReducedMotion();
  const [counting, setCounting] = useState(false);
  const target = amountNumber(props.amount);
  const count = useCountUp(target, { durationMs: WITHDRAW_CHIP_COUNT_MS, instant: !counting, paintMs: WITHDRAW_CHIP_COUNT_PAINT_MS });
  useEffect(() => {
    if (counting && count.value === target) setCounting(false);
  }, [count.value, counting, target]);
  const shown = counting ? withdrawAmountInput(count.value) : props.amount;
  const pickAmount = (value: number) => {
    // A chip ends typing: no caret or keyboard over the counting figure.
    inputRef.current?.blur();
    if (!reducedMotion) setCounting(true);
    props.onChangeAmount(withdrawAmountInput(value));
  };
  const typeAmount = (text: string) => {
    setCounting(false);
    props.onChangeAmount(text);
  };
  return (
    <View style={styles.amountBlock}>
      <GText color={g.ink2} size={14} style={styles.center}>
        {tc("Amount")}
      </GText>
      <View style={styles.amountRow}>
        {web ? (
          <GText
            aria-hidden
            bold
            onLayout={(event) => setNumberWidth(event.nativeEvent.layout.width)}
            size={44}
            style={styles.amountTwin}
          >
            {shown || "0.00"}
          </GText>
        ) : null}
        <TextInput
          accessibilityLabel={tc("Amount")}
          // @ts-expect-error RN Web dataSet → data-ph-block (kept out of session replay, as today's box)
          dataSet={{ phBlock: "true" }}
          inputMode="decimal"
          keyboardType="decimal-pad"
          onChangeText={typeAmount}
          placeholder="0.00"
          placeholderTextColor={g.ink3}
          ref={inputRef}
          style={[styles.amountInput, web ? ({ outlineStyle: "none", width: Math.ceil(numberWidth) + 8 } as never) : null]}
          testID="withdraw-guide-amount"
          textRole="guide"
          value={shown}
        />
        <GText bold color={g.ink2} size={16} style={styles.amountUnitBig}>
          THB
        </GText>
      </View>
      <View style={styles.amountBar} />
      <GText color={g.ink3} size={12} style={styles.center}>
        {tc("Withdrawable {amount}", { amount: props.available === null ? "—" : `฿${cutThb(props.available)}` })}
      </GText>
      {problem ? (
        <GText color={g.red} size={12} style={styles.center} testID="withdraw-guide-amount-problem">
          {problem.kind === "above_balance"
            ? tc("Only {amount} THB can be withdrawn", { amount: cutThb(problem.available) })
            : tc("Minimum withdrawal {amount} THB", { amount: cutThb(problem.minimum) })}
        </GText>
      ) : null}
      <View style={styles.chips}>
        {WITHDRAW_QUICK_AMOUNTS.map((value) => (
          <Chip key={value} label={`฿${value.toLocaleString("en-US")}`} onPress={() => pickAmount(value)} selected={props.amount === withdrawAmountInput(value)} />
        ))}
        <Chip
          label={tc("All")}
          onPress={() => (props.available === null ? undefined : pickAmount(props.available))}
          selected={props.available !== null && props.available > 0 && props.amount === withdrawAmountInput(props.available)}
        />
      </View>
    </View>
  );
}

/** A chip's count is short (320 ms), so it paints every frame rather than every other one. */
const WITHDRAW_CHIP_COUNT_PAINT_MS = 16;

function Chip({ label, onPress, selected }: { label: string; onPress: () => void; selected: boolean }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <MotionPressable hoverLift={false} accessibilityLabel={label} accessibilityRole="button" aria-selected={selected} onPress={onPress} style={styles.chipHit}>
      <View style={styles.chip}>
        {/* The chosen chip's fill fades in over its edge (founder option B, 2026-10-23). */}
        <GuideSelectedFill borderColor={g.tint} color={g.tint} outset={1} radius={GUIDE_ROUND} selected={selected} />
        <GText bold={selected} color={selected ? g.green : g.ink} size={14}>
          {label}
        </GText>
      </View>
    </MotionPressable>
  );
}

function CouponBox({ onOpen, open, props }: { onOpen: () => void; open: boolean; props: WithdrawGuideProps }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const coupon = props.coupon;
  // The mark spins only after a tap; the one the page opens with stays still.
  const [tapped, setTapped] = useState(false);
  return (
    <View style={styles.couponCard}>
      <MotionPressable hoverLift={false} accessibilityLabel={tc(withdrawCopy.couponLabel)} accessibilityRole="button" aria-expanded={open} onPress={() => {
          setTapped(true);
          onOpen();
        }} style={styles.couponHead}>
        <View style={[styles.mark, styles.disc]}>
          <BadgePercent color={g.green} size={20} />
        </View>
        <View style={styles.fieldWords}>
          <View style={styles.couponTitle}>
            <GText size={16}>{tc(withdrawCopy.couponLabel)}</GText>
            <View style={styles.tag}>
              <GText color={g.ink2} size={12}>
                {tc("Optional")}
              </GText>
            </View>
          </View>
          <GText color={g.ink3} size={12}>
            {tc("Use a code to lower the withdrawal fee")}
          </GText>
        </View>
        {/* The owner's two marks stay; a tap turns one into the other (founder option B, 2026-10-23). */}
        <GuideSpinIn key={open ? "open" : "closed"} spin={tapped}>
          {open ? <ChevronUp color={g.ink2} size={20} /> : <Plus color={g.ink2} size={20} />}
        </GuideSpinIn>
      </MotionPressable>
      <GuideCollapse open={open}>
        <View style={styles.couponBody}>
          {coupon.applied ? (
            <View style={styles.couponApplied}>
              <View style={styles.fieldWords}>
                <GText bold size={16}>
                  {coupon.applied}
                </GText>
                <GText color={g.greenText} size={12}>
                  {tc("Coupon saves {amount} THB", { amount: cutThb(coupon.discount) })}
                </GText>
              </View>
              <MotionPressable hoverLift={false} accessibilityLabel={tc("Remove coupon")} accessibilityRole="button" onPress={coupon.onRemove} style={styles.iconButton}>
                <X color={g.ink2} size={20} />
              </MotionPressable>
            </View>
          ) : (
            <View style={styles.couponRow}>
              <View style={styles.couponInputBox}>
                <TextInput
                  accessibilityLabel={tc(withdrawCopy.couponPlaceholder)}
                  autoCapitalize="characters"
                  onChangeText={coupon.onChange}
                  placeholder={tc(withdrawCopy.couponPlaceholder)}
                  placeholderTextColor={g.ink3}
                  style={[styles.couponInput, { outlineStyle: "none" } as never]}
                  value={coupon.input}
                />
              </View>
              <GuideButton kind="bandSmall" label={tc(withdrawCopy.couponApply)} loading={coupon.applying} onPress={coupon.onApply} style={styles.applyButton} />
            </View>
          )}
          {coupon.error ? (
            <GText color={g.red} size={12}>
              {coupon.error}
            </GText>
          ) : null}
        </View>
      </GuideCollapse>
    </View>
  );
}

function Rule({ icon: Icon, sub, title }: { icon: IconComponent; sub: string; title: string }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <View style={styles.rule}>
      <View style={[styles.mark, styles.disc, { backgroundColor: g.surface }]}>
        <Icon color={g.ink2} size={20} />
      </View>
      <View style={styles.fieldWords}>
        <GText size={16}>{title}</GText>
        <GText color={g.ink3} size={12}>
          {sub}
        </GText>
      </View>
    </View>
  );
}

function RulesSheet({ onClose, props }: { onClose: () => void; props: WithdrawGuideProps }) {
  const styles = useGuideStyles(createStyles);
  const tc = useCopy();
  return (
    <GuideSheet gap={8} onClose={onClose} testID="withdraw-guide-rules" title={tc("Withdrawal rules")} visible>
      <Rule icon={Wallet} sub={tc("And no more than your withdrawable amount")} title={tc("Minimum withdrawal {amount} THB", { amount: cutThb(props.minimum) })} />
      <Rule icon={ReceiptText} sub={tc("A coupon code can lower the fee")} title={tc("Fee {amount} THB per withdrawal", { amount: cutThb(props.baseFee) })} />
      <Rule icon={ShieldCheck} sub={tc("Account details must be complete and correct")} title={tc("Our accountant checks every request")} />
      <Rule icon={CalendarDays} sub={tc("Weekends and public holidays don't count")} title={tc("Paid into your account within {days} business days", { days: props.processingDays })} />
      {props.hasMyCashback ? (
        <>
          <Rule icon={Coins} sub={tc("No fee · no more than your GoGoCash amount")} title={tc("MyCashback is added automatically")} />
          <Rule icon={Info} sub={tc("You have at least {amount} THB withdrawable in GoGoCash", { amount: cutThb(props.mcbFloor) })} title={tc("Added when")} />
        </>
      ) : null}
      <View style={styles.rulesButton}>
        <GuideButton label={tc("Understood")} onPress={onClose} />
      </View>
    </GuideSheet>
  );
}

function Step({ done, last = false, sub, title }: { done: boolean; last?: boolean; sub: string; title: string }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <View style={styles.step}>
      <View style={styles.stepRail}>
        {done ? (
          <View style={[styles.stepDot, styles.stepDone]}>
            <Check color={g.white} size={14} />
          </View>
        ) : (
          <View style={[styles.stepDot, styles.stepNext]} />
        )}
        {last ? null : <View style={[styles.stepLine, { backgroundColor: done ? g.green : g.line }]} />}
      </View>
      <View style={[styles.stepWords, last ? null : styles.stepGap]}>
        <GText bold={done} color={done ? g.ink : g.ink2} size={14}>
          {title}
        </GText>
        <GText color={g.ink3} size={12}>
          {sub}
        </GText>
      </View>
    </View>
  );
}

function WithdrawSent({ props, receipt }: { props: WithdrawGuideProps; receipt: WithdrawGuideReceipt }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const locale = useActiveLocale();
  const insets = useSafeAreaInsets();
  const words = useMethodWords();
  const at = new Date(receipt.at);
  const time = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  return (
    <View style={styles.root} testID="withdraw-guide-sent">
      <KeyboardAwareScreen contentContainerStyle={[styles.page, { paddingBottom: 32, paddingTop: insets.top + 16 }]} showsVerticalScrollIndicator={false}>
        <TopBar right={<GuideRoundButton accessibilityLabel={tc("Close")} icon={X} onPress={props.onBackToWallet} />} />
        <View style={styles.sentHero}>
          <View style={styles.sentDisc}>
            <CheckCircle color={g.green} size={48} />
          </View>
          <GText accessibilityRole="header" bold size={22} style={styles.center}>
            {tc("Withdrawal requested")}
          </GText>
          <Amount value={receipt.receive ?? receipt.amount} />
          <GText color={g.ink2} size={14} style={styles.center}>
            {tc("To {account}", { account: words(receipt.method).place })}
          </GText>
        </View>
        <View style={styles.group}>
          <GText bold size={16}>
            {tc("Status")}
          </GText>
          <View style={styles.card}>
            <Step done sub={`${walletLongDate(receipt.at, locale === "th" ? "th" : "en")} · ${time}`} title={tc("Withdrawal requested")} />
            <Step done={false} sub={tc("Our accountant checks your request")} title={tc("Processing your withdrawal")} />
            <Step done={false} last sub={tc("Within {days} business days", { days: receipt.processingDays })} title={tc("Paid out")} />
          </View>
        </View>
        <View style={[styles.card, styles.sentDetails]}>
          {receipt.id ? (
            <Line label={tc("Reference no.")}>
              <GText numberOfLines={1} size={14} style={styles.reference}>
                {receipt.id}
              </GText>
              <GuideCopyPill value={receipt.id} />
            </Line>
          ) : null}
          <MoneyLines amount={receipt.amount} fee={receipt.fee} myCashback={receipt.myCashback} />
        </View>
      </KeyboardAwareScreen>
      <BottomBar>
        <GuideButton label={tc("Back to my wallet")} onPress={props.onBackToWallet} />
        <MotionPressable hoverLift={false} accessibilityLabel={tc("View withdrawal history")} accessibilityRole="button" onPress={props.onHistory} style={styles.textButton}>
          <GText color={g.ink2} size={14} style={styles.underline}>
            {tc("View withdrawal history")}
          </GText>
        </MotionPressable>
      </BottomBar>
    </View>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    accountGroup: { position: "relative", zIndex: 3 },
    amountBar: { backgroundColor: g.green, borderRadius: 2, height: 2, marginBottom: 12, marginTop: 8 },
    amountBlock: { marginTop: 24 },
    amountInput: { color: g.ink, fontSize: 44, fontWeight: "700", lineHeight: 52, maxWidth: 280, minWidth: 48, padding: 0, textAlign: "center" },
    amountTwin: { left: 0, opacity: 0, position: "absolute", top: 0 },
    amountRow: { alignItems: "flex-end", flexDirection: "row", gap: 6, justifyContent: "center" },
    amountUnit: { paddingBottom: 3 },
    amountUnitBig: { paddingBottom: 6 },
    applyButton: { height: 44 },
    bottomBar: { backgroundColor: g.card, borderTopColor: g.line, borderTopWidth: 1, gap: 4, paddingHorizontal: GUIDE_EDGE, paddingTop: 12 },
    card: { borderColor: g.line, borderRadius: 16, borderWidth: 1, gap: 12, padding: 16 },
    center: { textAlign: "center" },
    checkHero: { alignItems: "center", gap: 4 },
    chip: { alignItems: "center", backgroundColor: g.card, borderColor: g.line, borderRadius: GUIDE_ROUND, borderWidth: 1, height: 36, justifyContent: "center", paddingHorizontal: 14 },
    chipHit: { height: 44, justifyContent: "center" },
    chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "center", marginTop: 4 },
    couponApplied: { alignItems: "center", flexDirection: "row", gap: 8 },
    couponBody: { gap: 8, paddingBottom: 12, paddingHorizontal: 16 },
    couponCard: { borderColor: g.line, borderRadius: 16, borderWidth: 1, marginTop: 24 },
    couponHead: { alignItems: "center", flexDirection: "row", gap: 12, minHeight: 64, paddingHorizontal: 16, paddingVertical: 8 },
    couponInput: { color: g.ink, fontSize: 16, height: 42, paddingHorizontal: 16 },
    couponInputBox: { borderColor: g.line, borderRadius: 12, borderWidth: 1, flex: 1, justifyContent: "center" },
    couponRow: { alignItems: "center", flexDirection: "row", gap: 8 },
    couponTitle: { alignItems: "center", flexDirection: "row", gap: 8 },
    disc: { backgroundColor: g.tint, borderRadius: GUIDE_ROUND, height: 40, width: 40 },
    divider: { backgroundColor: g.line, height: 1 },
    dropdownWrap: { position: "relative", zIndex: 2 },
    errors: { backgroundColor: g.redBg, borderRadius: 12, gap: 4, marginTop: 16, padding: 12 },
    field: { alignItems: "center", backgroundColor: g.card, borderColor: g.line, borderRadius: 16, borderWidth: 1, flexDirection: "row", gap: 12, minHeight: 64, paddingHorizontal: 16, paddingVertical: 8 },
    fieldOpen: { borderColor: g.green, borderWidth: 2, paddingHorizontal: 15, paddingVertical: 7 },
    fieldWords: { flex: 1, gap: 2, minWidth: 0 },
    group: { gap: 8, marginTop: 32 },
    iconButton: { alignItems: "center", height: 44, justifyContent: "center", width: 44 },
    line: { alignItems: "center", flexDirection: "row", gap: 8, justifyContent: "space-between", minHeight: 24 },
    lineEnd: { alignItems: "center", flexDirection: "row", flexShrink: 1, gap: 8, justifyContent: "flex-end" },
    mark: { alignItems: "center", flexShrink: 0, justifyContent: "center" },
    menu: { backgroundColor: g.card, borderColor: g.line, borderRadius: 16, borderWidth: 1, overflow: "hidden" },
    menuHang: { left: 0, position: "absolute", right: 0, top: "100%", marginTop: 8, filter: "drop-shadow(0px 8px 24px rgba(16, 24, 20, 0.14))" } as never,
    menuAction: { alignItems: "center", flexDirection: "row", gap: 12, minHeight: 52, paddingHorizontal: 16 },
    menuLine: { borderBottomColor: g.line, borderBottomWidth: 1 },
    menuPicked: { backgroundColor: g.surface },
    menuRow: { alignItems: "center", flexDirection: "row", gap: 12, minHeight: 60, paddingHorizontal: 16, paddingVertical: 8 },
    note: { alignItems: "flex-start", backgroundColor: g.surface, borderRadius: 12, flexDirection: "row", gap: 8, padding: 12 },
    noteWords: { flex: 1 },
    notice: { marginTop: 32 },
    page: { paddingHorizontal: GUIDE_EDGE },
    reference: { flexShrink: 1 },
    root: { backgroundColor: g.page, flex: 1 },
    rule: { alignItems: "center", flexDirection: "row", gap: 12, minHeight: 52 },
    rulesButton: { marginTop: 16 },
    sentDetails: { marginTop: 24 },
    sentDisc: { alignItems: "center", backgroundColor: g.tint, borderRadius: GUIDE_ROUND, height: 72, justifyContent: "center", marginBottom: 8, width: 72 },
    sentHero: { alignItems: "center", gap: 8, marginTop: 8 },
    side: { flex: 1, flexDirection: "row", minWidth: 44 },
    sideEnd: { justifyContent: "flex-end" },
    step: { flexDirection: "row", gap: 12 },
    stepDone: { backgroundColor: g.green },
    stepDot: { alignItems: "center", borderRadius: GUIDE_ROUND, height: 24, justifyContent: "center", width: 24 },
    stepGap: { paddingBottom: 12 },
    stepLine: { flex: 1, marginVertical: 4, minHeight: 20, width: 2 },
    stepNext: { backgroundColor: g.card, borderColor: g.lineStrong, borderWidth: 2 },
    stepRail: { alignItems: "center", width: 24 },
    stepWords: { flex: 1, gap: 2 },
    tag: { backgroundColor: g.surface, borderRadius: GUIDE_ROUND, height: 22, justifyContent: "center", paddingHorizontal: 8 },
    textButton: { alignItems: "center", alignSelf: "center", justifyContent: "center", minHeight: 44 },
    tickSpace: { width: 20 },
    topBar: { alignItems: "center", flexDirection: "row", justifyContent: "space-between" },
    underline: { textDecorationLine: "underline" },
  });
