import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { KeyboardAwareScreen } from "@mobile/components/KeyboardAwareScreen";
import { GuideCopyPill } from "@mobile/design/guide/GuideBlocks";
import { GuideButton, GuideRoundButton } from "@mobile/design/guide/GuideControls";
import { GuideSheet } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE, GUIDE_EDGE, GUIDE_ROUND } from "@mobile/design/guide/guideTokens";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import { withdrawCopy } from "@mobile/screens/customerMoneyAction/moneyActionCopy";
import { useBankName } from "@mobile/screens/guide/method/MethodFields";
import { findBankBySavedName } from "@mobile/screens/guide/method/thaiBanks";
import { walletLongDate } from "@mobile/screens/guide/wallet/walletGuideModel";
import { TextInput } from "@mobile/theme/AppText";
import {
  ArrowLeft,
  BadgePercent,
  CalendarDays,
  Check,
  CheckCircle,
  ChevronDown,
  ChevronUp,
  Coins,
  DeviceMobile,
  HelpCircle,
  Info,
  Landmark,
  PencilLine,
  Plus,
  ReceiptText,
  ShieldCheck,
  Wallet,
  X,
  type IconComponent,
} from "@mobile/theme/icons";
import { maskAccountNumber, type PayoutMethod } from "@mobile/withdraw/payoutMethodModel";
import type { WithdrawAmountProblem } from "@mobile/withdraw/withdrawAmountProblem";

import { WITHDRAW_QUICK_AMOUNTS, cutThb, withdrawAmountInput, withdrawGuideMethods, type WithdrawGuideReceipt } from "./withdrawGuideModel";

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

function useMethodWords() {
  const tc = useCopy();
  const bankName = useBankName();
  return (method: PayoutMethod) => {
    const bank = method.type === "bank" ? findBankBySavedName(method.bankName) : null;
    const name = method.type === "promptpay" ? tc("PromptPay") : bank ? bankName(bank) : method.bankName;
    const masked = method.maskedAccount ?? maskAccountNumber(method.accountNo);
    return { masked, name, place: `${name} ${masked}` };
  };
}

/** The method's round mark: a Thai bank's short name on its colour, else an icon on Surface. */
function MethodMark({ method, size = 40 }: { method: PayoutMethod; size?: 24 | 40 }) {
  const bank = method.type === "bank" ? findBankBySavedName(method.bankName) : null;
  const box = { borderRadius: GUIDE_ROUND, height: size, width: size };
  if (bank) {
    return (
      <View style={[styles.mark, box, { backgroundColor: bank.colour }]}>
        <GText bold color={bank.colour === "#FEC43B" ? GUIDE.ink : GUIDE.white} size={size === 40 ? 14 : 10}>
          {bank.short}
        </GText>
      </View>
    );
  }
  const Icon: IconComponent = method.type === "promptpay" ? DeviceMobile : method.type === "crypto" ? Wallet : Landmark;
  return (
    <View style={[styles.mark, box, { backgroundColor: GUIDE.surface }]}>
      <Icon color={GUIDE.ink2} size={size === 40 ? 20 : 14} />
    </View>
  );
}

function TopBar({ left, right, title }: { left?: ReactNode; right?: ReactNode; title?: string }) {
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
  const insets = useSafeAreaInsets();
  return <View style={[styles.bottomBar, { paddingBottom: insets.bottom + 12 }]}>{children}</View>;
}

function Amount({ value }: { value: number }) {
  return (
    <View style={styles.amountRow}>
      <GText bold size={28}>
        {cutThb(value)}
      </GText>
      <GText bold color={GUIDE.ink2} size={16} style={styles.amountUnit}>
        THB
      </GText>
    </View>
  );
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View style={styles.line}>
      <GText color={GUIDE.ink2} size={14}>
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
  if (errors.length === 0) return null;
  return (
    <View accessibilityRole="alert" style={styles.errors}>
      {errors.map((message) => (
        <GText color={GUIDE.red} key={message} size={14}>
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
        <View style={[styles.group, styles.accountGroup]}>
          <GText color={GUIDE.ink2} size={14}>
            {tc("Withdraw to account")}
          </GText>
          <View style={styles.dropdownWrap}>
            <Pressable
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
                  <GText color={GUIDE.ink3} numberOfLines={1} size={12}>
                    {selected.type === "promptpay" ? words(selected).masked : tc("To account {account}", { account: words(selected).masked })}
                  </GText>
                ) : null}
              </View>
              {menuOpen ? <ChevronUp color={GUIDE.ink2} size={20} /> : <ChevronDown color={GUIDE.ink2} size={20} />}
            </Pressable>
            {menuOpen ? (
              // RN's Role list has no "listbox"; react-native-web passes it straight to the DOM.
              <View role={"listbox" as never} style={styles.menu}>
                {methods.map((method) => {
                  const picked = method.id === props.selectedMethodId;
                  const w = words(method);
                  return (
                    <Pressable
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
                        <GText color={GUIDE.ink3} numberOfLines={1} size={12}>
                          {method.type === "promptpay" ? w.masked : tc("To account {account}", { account: w.masked })}
                        </GText>
                      </View>
                      {picked ? <Check color={GUIDE.green} size={20} /> : <View style={styles.tickSpace} />}
                    </Pressable>
                  );
                })}
                <Pressable
                  accessibilityLabel={tc("Add a withdrawal method")}
                  accessibilityRole="button"
                  onPress={() => {
                    setMenuOpen(false);
                    props.onAddMethod();
                  }}
                  style={[styles.menuAction, styles.menuLine]}
                >
                  <Plus color={GUIDE.greenText} size={20} />
                  <GText color={GUIDE.greenText} size={16}>
                    {tc("Add a withdrawal method")}
                  </GText>
                </Pressable>
                <Pressable
                  accessibilityLabel={tc(withdrawCopy.manageMethod)}
                  accessibilityRole="button"
                  onPress={() => {
                    setMenuOpen(false);
                    props.onManageMethods();
                  }}
                  style={styles.menuAction}
                >
                  <PencilLine color={GUIDE.ink2} size={20} />
                  <GText color={GUIDE.ink2} size={16}>
                    {tc(withdrawCopy.manageMethod)}
                  </GText>
                </Pressable>
              </View>
            ) : null}
          </View>
        </View>
        <CouponBox open={couponShown} onOpen={() => setCouponOpen((open) => !open)} props={props} />
        <View style={styles.summary}>
          <GText color={GUIDE.ink2} size={14} style={styles.center}>
            {tc("Fee deducted {amount} THB", { amount: cutThb(props.fee) })}
          </GText>
          {props.myCashback > 0 ? (
            <GText color={GUIDE.ink2} size={14} style={styles.center}>
              {tc("MyCashback added automatically {amount} THB", { amount: cutThb(props.myCashback) })}
            </GText>
          ) : null}
          {props.receive !== null ? (
            <GText bold size={14} style={styles.center}>
              {tc("You will receive {amount} THB", { amount: cutThb(props.receive) })}
            </GText>
          ) : null}
        </View>
        {checkOpen ? null : <Errors errors={props.errors} />}
        {/* The open list hangs over the page; a phone's scroll area does not count it, so room is added. */}
        {menuOpen ? <View style={{ height: menuHeight(methods.length) }} testID="withdraw-guide-menu-room" /> : null}
      </KeyboardAwareScreen>
      <BottomBar>
        <GuideButton label={tc("Next")} onPress={next} testID="withdraw-guide-next" />
      </BottomBar>
      {checkOpen ? (
        <GuideSheet onClose={closeCheck} testID="withdraw-guide-check" title={tc("Confirm your withdrawal")} visible>
          <View style={styles.checkHero}>
            <GText color={GUIDE.ink2} size={14}>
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
          </View>
          <View style={styles.note}>
            <ShieldCheck color={GUIDE.ink3} size={16} />
            <GText color={GUIDE.ink2} size={12} style={styles.noteWords}>
              {tc("Our accountant checks every request, then pays into your account within 3 business days")}
            </GText>
          </View>
          <Errors errors={props.errors} />
          <View>
            <GuideButton label={tc("Confirm and withdraw")} loading={props.withdrawing} onPress={props.onConfirm} testID="withdraw-guide-confirm" />
            <Pressable accessibilityLabel={tc("Edit")} accessibilityRole="button" disabled={props.withdrawing} onPress={closeCheck} style={styles.textButton}>
              <GText color={GUIDE.ink2} size={14} style={styles.underline}>
                {tc("Edit")}
              </GText>
            </Pressable>
          </View>
        </GuideSheet>
      ) : null}
      {rulesOpen ? <RulesSheet onClose={() => setRulesOpen(false)} props={props} /> : null}
    </View>
  );
}

function AmountBox({ props }: { props: WithdrawGuideProps }) {
  const tc = useCopy();
  const problem = props.amountProblem;
  // The box is as wide as its number, so "THB" sits right after it (as drawn).
  const [numberWidth, setNumberWidth] = useState(0);
  return (
    <View style={styles.amountBlock}>
      <GText color={GUIDE.ink2} size={14} style={styles.center}>
        {tc("Amount")}
      </GText>
      <View style={styles.amountRow}>
        <GText
          aria-hidden
          bold
          onLayout={(event) => setNumberWidth(event.nativeEvent.layout.width)}
          size={44}
          style={styles.amountTwin}
        >
          {props.amount || "0.00"}
        </GText>
        <TextInput
          accessibilityLabel={tc("Amount")}
          // @ts-expect-error RN Web dataSet → data-ph-block (kept out of session replay, as today's box)
          dataSet={{ phBlock: "true" }}
          inputMode="decimal"
          keyboardType="decimal-pad"
          onChangeText={props.onChangeAmount}
          placeholder="0.00"
          placeholderTextColor={GUIDE.ink3}
          style={[styles.amountInput, { outlineStyle: "none", width: Math.ceil(numberWidth) + 8 } as never]}
          testID="withdraw-guide-amount"
          textRole="guide"
          value={props.amount}
        />
        <GText bold color={GUIDE.ink2} size={16} style={styles.amountUnitBig}>
          THB
        </GText>
      </View>
      <View style={styles.amountBar} />
      <GText color={GUIDE.ink3} size={12} style={styles.center}>
        {tc("Withdrawable {amount}", { amount: props.available === null ? "—" : `฿${cutThb(props.available)}` })}
      </GText>
      {problem ? (
        <GText color={GUIDE.red} size={12} style={styles.center} testID="withdraw-guide-amount-problem">
          {problem.kind === "above_balance"
            ? tc("Only {amount} THB can be withdrawn", { amount: cutThb(problem.available) })
            : tc("Minimum withdrawal {amount} THB", { amount: cutThb(problem.minimum) })}
        </GText>
      ) : null}
      <View style={styles.chips}>
        {WITHDRAW_QUICK_AMOUNTS.map((value) => (
          <Chip key={value} label={`฿${value.toLocaleString("en-US")}`} onPress={() => props.onChangeAmount(withdrawAmountInput(value))} selected={props.amount === withdrawAmountInput(value)} />
        ))}
        <Chip
          label={tc("All")}
          onPress={() => (props.available === null ? undefined : props.onChangeAmount(withdrawAmountInput(props.available)))}
          selected={props.available !== null && props.available > 0 && props.amount === withdrawAmountInput(props.available)}
        />
      </View>
    </View>
  );
}

function Chip({ label, onPress, selected }: { label: string; onPress: () => void; selected: boolean }) {
  return (
    <Pressable accessibilityLabel={label} accessibilityRole="button" aria-selected={selected} onPress={onPress} style={styles.chipHit}>
      <View style={[styles.chip, selected ? styles.chipOn : null]}>
        <GText bold={selected} color={selected ? GUIDE.greenText : GUIDE.ink} size={14}>
          {label}
        </GText>
      </View>
    </Pressable>
  );
}

function CouponBox({ onOpen, open, props }: { onOpen: () => void; open: boolean; props: WithdrawGuideProps }) {
  const tc = useCopy();
  const coupon = props.coupon;
  return (
    <View style={styles.couponCard}>
      <Pressable accessibilityLabel={tc(withdrawCopy.couponLabel)} accessibilityRole="button" aria-expanded={open} onPress={onOpen} style={styles.couponHead}>
        <View style={[styles.mark, styles.disc]}>
          <BadgePercent color={GUIDE.green} size={20} />
        </View>
        <View style={styles.fieldWords}>
          <View style={styles.couponTitle}>
            <GText size={16}>{tc(withdrawCopy.couponLabel)}</GText>
            <View style={styles.tag}>
              <GText color={GUIDE.ink2} size={12}>
                {tc("Optional")}
              </GText>
            </View>
          </View>
          <GText color={GUIDE.ink3} size={12}>
            {tc("Use a code to lower the withdrawal fee")}
          </GText>
        </View>
        {open ? <ChevronUp color={GUIDE.ink2} size={20} /> : <Plus color={GUIDE.ink2} size={20} />}
      </Pressable>
      {open ? (
        <View style={styles.couponBody}>
          {coupon.applied ? (
            <View style={styles.couponApplied}>
              <View style={styles.fieldWords}>
                <GText bold size={16}>
                  {coupon.applied}
                </GText>
                <GText color={GUIDE.greenText} size={12}>
                  {tc("Coupon saves {amount} THB", { amount: cutThb(coupon.discount) })}
                </GText>
              </View>
              <Pressable accessibilityLabel={tc("Remove coupon")} accessibilityRole="button" onPress={coupon.onRemove} style={styles.iconButton}>
                <X color={GUIDE.ink2} size={20} />
              </Pressable>
            </View>
          ) : (
            <View style={styles.couponRow}>
              <View style={styles.couponInputBox}>
                <TextInput
                  accessibilityLabel={tc(withdrawCopy.couponPlaceholder)}
                  autoCapitalize="characters"
                  onChangeText={coupon.onChange}
                  placeholder={tc(withdrawCopy.couponPlaceholder)}
                  placeholderTextColor={GUIDE.ink3}
                  style={[styles.couponInput, { outlineStyle: "none" } as never]}
                  value={coupon.input}
                />
              </View>
              <GuideButton kind="bandSmall" label={tc(withdrawCopy.couponApply)} loading={coupon.applying} onPress={coupon.onApply} style={styles.applyButton} />
            </View>
          )}
          {coupon.error ? (
            <GText color={GUIDE.red} size={12}>
              {coupon.error}
            </GText>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function Rule({ icon: Icon, sub, title }: { icon: IconComponent; sub: string; title: string }) {
  return (
    <View style={styles.rule}>
      <View style={[styles.mark, styles.disc, { backgroundColor: GUIDE.surface }]}>
        <Icon color={GUIDE.ink2} size={20} />
      </View>
      <View style={styles.fieldWords}>
        <GText size={16}>{title}</GText>
        <GText color={GUIDE.ink3} size={12}>
          {sub}
        </GText>
      </View>
    </View>
  );
}

function RulesSheet({ onClose, props }: { onClose: () => void; props: WithdrawGuideProps }) {
  const tc = useCopy();
  return (
    <GuideSheet gap={8} onClose={onClose} testID="withdraw-guide-rules" title={tc("Withdrawal rules")} visible>
      <Rule icon={Wallet} sub={tc("And no more than your withdrawable amount")} title={tc("Minimum withdrawal {amount} THB", { amount: cutThb(props.minimum) })} />
      <Rule icon={ReceiptText} sub={tc("A coupon code can lower the fee")} title={tc("Fee {amount} THB per withdrawal", { amount: cutThb(props.baseFee) })} />
      <Rule icon={ShieldCheck} sub={tc("Account details must be complete and correct")} title={tc("Our accountant checks every request")} />
      <Rule icon={CalendarDays} sub={tc("Weekends and public holidays don't count")} title={tc("Paid into your account within 3 business days")} />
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
  return (
    <View style={styles.step}>
      <View style={styles.stepRail}>
        {done ? (
          <View style={[styles.stepDot, styles.stepDone]}>
            <Check color={GUIDE.white} size={14} />
          </View>
        ) : (
          <View style={[styles.stepDot, styles.stepNext]} />
        )}
        {last ? null : <View style={[styles.stepLine, { backgroundColor: done ? GUIDE.green : GUIDE.line }]} />}
      </View>
      <View style={[styles.stepWords, last ? null : styles.stepGap]}>
        <GText bold={done} color={done ? GUIDE.ink : GUIDE.ink2} size={14}>
          {title}
        </GText>
        <GText color={GUIDE.ink3} size={12}>
          {sub}
        </GText>
      </View>
    </View>
  );
}

function WithdrawSent({ props, receipt }: { props: WithdrawGuideProps; receipt: WithdrawGuideReceipt }) {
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
            <CheckCircle color={GUIDE.green} size={48} />
          </View>
          <GText accessibilityRole="header" bold size={22} style={styles.center}>
            {tc("Withdrawal requested")}
          </GText>
          <Amount value={receipt.receive ?? receipt.amount} />
          <GText color={GUIDE.ink2} size={14} style={styles.center}>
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
            <Step done={false} last sub={tc("Within 3 business days")} title={tc("Paid out")} />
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
        <Pressable accessibilityLabel={tc("View withdrawal history")} accessibilityRole="button" onPress={props.onHistory} style={styles.textButton}>
          <GText color={GUIDE.ink2} size={14} style={styles.underline}>
            {tc("View withdrawal history")}
          </GText>
        </Pressable>
      </BottomBar>
    </View>
  );
}

const styles = StyleSheet.create({
  accountGroup: { position: "relative", zIndex: 3 },
  amountBar: { backgroundColor: GUIDE.green, borderRadius: 2, height: 2, marginBottom: 12, marginTop: 8 },
  amountBlock: { marginTop: 24 },
  amountInput: { color: GUIDE.ink, fontSize: 44, fontWeight: "700", lineHeight: 52, maxWidth: 280, minWidth: 48, padding: 0, textAlign: "center" },
  amountTwin: { left: 0, opacity: 0, position: "absolute", top: 0 },
  amountRow: { alignItems: "flex-end", flexDirection: "row", gap: 6, justifyContent: "center" },
  amountUnit: { paddingBottom: 3 },
  amountUnitBig: { paddingBottom: 6 },
  applyButton: { height: 44 },
  bottomBar: { backgroundColor: GUIDE.white, borderTopColor: GUIDE.line, borderTopWidth: 1, gap: 4, paddingHorizontal: GUIDE_EDGE, paddingTop: 12 },
  card: { borderColor: GUIDE.line, borderRadius: 16, borderWidth: 1, gap: 12, padding: 16 },
  center: { textAlign: "center" },
  checkHero: { alignItems: "center", gap: 4 },
  chip: { alignItems: "center", backgroundColor: GUIDE.white, borderColor: GUIDE.line, borderRadius: GUIDE_ROUND, borderWidth: 1, height: 36, justifyContent: "center", paddingHorizontal: 14 },
  chipHit: { height: 44, justifyContent: "center" },
  chipOn: { backgroundColor: GUIDE.tint, borderColor: GUIDE.tint },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "center", marginTop: 4 },
  couponApplied: { alignItems: "center", flexDirection: "row", gap: 8 },
  couponBody: { gap: 8, paddingBottom: 12, paddingHorizontal: 16 },
  couponCard: { borderColor: GUIDE.line, borderRadius: 16, borderWidth: 1, marginTop: 24 },
  couponHead: { alignItems: "center", flexDirection: "row", gap: 12, minHeight: 64, paddingHorizontal: 16, paddingVertical: 8 },
  couponInput: { color: GUIDE.ink, fontSize: 16, height: 42, paddingHorizontal: 16 },
  couponInputBox: { borderColor: GUIDE.line, borderRadius: 12, borderWidth: 1, flex: 1, justifyContent: "center" },
  couponRow: { alignItems: "center", flexDirection: "row", gap: 8 },
  couponTitle: { alignItems: "center", flexDirection: "row", gap: 8 },
  disc: { backgroundColor: GUIDE.tint, borderRadius: GUIDE_ROUND, height: 40, width: 40 },
  divider: { backgroundColor: GUIDE.line, height: 1 },
  dropdownWrap: { position: "relative", zIndex: 2 },
  errors: { backgroundColor: GUIDE.redBg, borderRadius: 12, gap: 4, marginTop: 16, padding: 12 },
  field: { alignItems: "center", backgroundColor: GUIDE.white, borderColor: GUIDE.line, borderRadius: 16, borderWidth: 1, flexDirection: "row", gap: 12, minHeight: 64, paddingHorizontal: 16, paddingVertical: 8 },
  fieldOpen: { borderColor: GUIDE.green, borderWidth: 2, paddingHorizontal: 15, paddingVertical: 7 },
  fieldWords: { flex: 1, gap: 2, minWidth: 0 },
  group: { gap: 8, marginTop: 32 },
  iconButton: { alignItems: "center", height: 44, justifyContent: "center", width: 44 },
  line: { alignItems: "center", flexDirection: "row", gap: 8, justifyContent: "space-between", minHeight: 24 },
  lineEnd: { alignItems: "center", flexDirection: "row", flexShrink: 1, gap: 8, justifyContent: "flex-end" },
  mark: { alignItems: "center", flexShrink: 0, justifyContent: "center" },
  menu: { backgroundColor: GUIDE.white, borderColor: GUIDE.line, borderRadius: 16, borderWidth: 1, left: 0, overflow: "hidden", position: "absolute", right: 0, top: "100%", marginTop: 8, filter: "drop-shadow(0px 8px 24px rgba(16, 24, 20, 0.14))" } as never,
  menuAction: { alignItems: "center", flexDirection: "row", gap: 12, minHeight: 52, paddingHorizontal: 16 },
  menuLine: { borderBottomColor: GUIDE.line, borderBottomWidth: 1 },
  menuPicked: { backgroundColor: GUIDE.surface },
  menuRow: { alignItems: "center", flexDirection: "row", gap: 12, minHeight: 60, paddingHorizontal: 16, paddingVertical: 8 },
  note: { alignItems: "flex-start", backgroundColor: GUIDE.surface, borderRadius: 12, flexDirection: "row", gap: 8, padding: 12 },
  noteWords: { flex: 1 },
  page: { paddingHorizontal: GUIDE_EDGE },
  reference: { flexShrink: 1 },
  root: { backgroundColor: GUIDE.white, flex: 1 },
  rule: { alignItems: "center", flexDirection: "row", gap: 12, minHeight: 52 },
  rulesButton: { marginTop: 16 },
  sentDetails: { marginTop: 24 },
  sentDisc: { alignItems: "center", backgroundColor: GUIDE.tint, borderRadius: GUIDE_ROUND, height: 72, justifyContent: "center", marginBottom: 8, width: 72 },
  sentHero: { alignItems: "center", gap: 8, marginTop: 8 },
  side: { flex: 1, flexDirection: "row", minWidth: 44 },
  sideEnd: { justifyContent: "flex-end" },
  step: { flexDirection: "row", gap: 12 },
  stepDone: { backgroundColor: GUIDE.green },
  stepDot: { alignItems: "center", borderRadius: GUIDE_ROUND, height: 24, justifyContent: "center", width: 24 },
  stepGap: { paddingBottom: 12 },
  stepLine: { flex: 1, marginVertical: 4, minHeight: 20, width: 2 },
  stepNext: { backgroundColor: GUIDE.white, borderColor: GUIDE.lineStrong, borderWidth: 2 },
  stepRail: { alignItems: "center", width: 24 },
  stepWords: { flex: 1, gap: 2 },
  summary: { gap: 2, marginTop: 16 },
  tag: { backgroundColor: GUIDE.surface, borderRadius: GUIDE_ROUND, height: 22, justifyContent: "center", paddingHorizontal: 8 },
  textButton: { alignItems: "center", alignSelf: "center", justifyContent: "center", minHeight: 44 },
  tickSpace: { width: 20 },
  topBar: { alignItems: "center", flexDirection: "row", justifyContent: "space-between" },
  underline: { textDecorationLine: "underline" },
});
