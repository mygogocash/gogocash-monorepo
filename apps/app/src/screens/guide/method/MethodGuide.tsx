import {
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import { KeyboardAwareScreen } from "@mobile/components/KeyboardAwareScreen";
import { GuideSearch, GuideSegmented } from "@mobile/design/guide/GuideBlocks";
import { GuideButton, GuideRoundButton, GuideSwitch } from "@mobile/design/guide/GuideControls";
import { GuideSheet, GuideSheetPresence } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_EDGE, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import {
  ArrowLeft,
  ChevronRight,
  DeviceMobile,
  Landmark,
  Wallet,
  type IconComponent,
} from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import {
  BankMark,
  BankPicker,
  MethodField,
  useBankName,
} from "./MethodFields";
import { searchBanks } from "./thaiBanks";

export type MethodKind = "bank" | "promptpay" | "crypto";

export type MethodGuideProps = {
  /** Allowed in this market. */
  kinds: readonly MethodKind[];
  kind: MethodKind;
  editing: boolean;
  onChooseKind(kind: MethodKind): void;
  onLeave(): void;
  bank: {
    name: string;
    onPickBank(savedName: string): void;
    accountNo: string;
    onAccountNo(value: string): void;
    ownerTh: string;
    onOwnerTh(value: string): void;
    ownerEn: string;
    onOwnerEn(value: string): void;
  };
  promptpay: {
    idType: "phone" | "citizen";
    onIdType(value: "phone" | "citizen"): void;
    code: string;
    onCode(value: string): void;
    ownerTh: string;
    onOwnerTh(value: string): void;
    ownerEn: string;
    onOwnerEn(value: string): void;
  };
  crypto: { address: string; onAddress(value: string): void };
  isDefault: boolean;
  onToggleDefault(): void;
  canSave: boolean;
  onSave(): void;
  /** Already translated. */
  errors: readonly string[];
  successText: string;
  /** Rendered last (the new-member "saved" sheet). */
  footer?: ReactNode;
  /**
   * Where the member is on this page, held by the screen (useMethodGuideView). The
   * screen swaps this page for the desktop form at the desktop line, so a page that
   * kept this itself would start over after a fold or a rotation across it. Left out,
   * the page keeps it itself.
   */
  viewState?: MethodGuideViewState;
};

type MethodGuideView = {
  /** False once a kind is picked, true again after Back; null until either happens. */
  readonly choosing: boolean | null;
  readonly banksOpen: boolean;
  readonly bankQuery: string;
};

/** The place and its setter travel together, so neither can be passed alone. */
type MethodGuideViewState = {
  readonly view: MethodGuideView;
  readonly setView: Dispatch<SetStateAction<MethodGuideView>>;
};

const START_VIEW: MethodGuideView = {
  choosing: null,
  banksOpen: false,
  bankQuery: "",
};

/** The page's place: kept by the screen above its desktop-line switch, or by the page. */
export function useMethodGuideView(): MethodGuideViewState {
  const [view, setView] = useState<MethodGuideView>(START_VIEW);
  return { view, setView };
}

/** As drawn: PromptPay first (recommended), then bank, then the crypto wallet. */
const KIND_ORDER: readonly MethodKind[] = ["promptpay", "bank", "crypto"];

const KIND_CARD: Record<
  MethodKind,
  { icon: IconComponent; title: string; sub: string; tag?: string }
> = {
  promptpay: {
    icon: DeviceMobile,
    title: "PromptPay",
    sub: "Use your phone number or citizen ID",
    tag: "Recommended",
  },
  bank: { icon: Landmark, title: "Bank", sub: "Send it to your bank account" },
  crypto: { icon: Wallet, title: "Crypto", sub: "Send it to your crypto wallet" },
};

/**
 * Owner, 2026-10-20 (canvas "ชื่อบัญชีรับเงิน + ชื่อจริง", B picked): a note under
 * each account-name box, so the name matches the bank account.
 */
const NAME_NOTE = "Please make sure the name matches the name on your bank account.";

const FORM_TITLE: Record<MethodKind, string> = {
  promptpay: "PromptPay",
  bank: "Bank account",
  crypto: "Crypto",
};

/**
 * Add payout method, design B (owner picked 2026-10-09; canvas
 * "เพิ่มช่องทางการรับเงิน" B1–B2 + the bank list): choose where the money
 * goes first, then fill only that kind's boxes; the bank comes from a list.
 * Presentation only: every rule and the save stay in CustomerMoneyActionScreen.
 */
export function MethodGuide(props: MethodGuideProps) {
  const styles = useGuideStyles(createStyles);
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const offered = KIND_ORDER.filter((kind) => props.kinds.includes(kind));
  const canChoose = !props.editing && offered.length > 1;
  const ownViewState = useMethodGuideView();
  const { view, setView } = props.viewState ?? ownViewState;
  // Editing, or a market with one kind, never shows the choice.
  const choosing = canChoose && view.choosing !== false;

  const back = () => {
    if (choosing || !canChoose) {
      props.onLeave();
      return;
    }
    // Back to the kinds: the bank list goes with the form it belongs to.
    setView((current) => ({ ...current, banksOpen: false, choosing: true }));
  };

  return (
    <View style={styles.root} testID="method-guide-screen">
      <KeyboardAwareScreen
        contentContainerStyle={[
          styles.page,
          { paddingBottom: insets.bottom + 40, paddingTop: insets.top + 16 },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.topBar}>
          <GuideRoundButton
            accessibilityLabel={tc("Back")}
            icon={ArrowLeft}
            onPress={back}
          />
          <GText bold size={16}>
            {tc("Payout method")}
          </GText>
          <View style={styles.spacer} />
        </View>
        <GText accessibilityRole="header" bold size={22} style={styles.title}>
          {choosing
            ? tc("Where should we send your cashback?")
            : props.kind === "promptpay"
              ? FORM_TITLE.promptpay
              : tc(FORM_TITLE[props.kind])}
        </GText>
        {choosing ? (
          <View style={styles.cards}>
            {offered.map((kind) => (
              <KindCard
                key={kind}
                kind={kind}
                onPress={() => {
                  props.onChooseKind(kind);
                  setView((current) => ({ ...current, choosing: false }));
                }}
              />
            ))}
          </View>
        ) : (
          <MethodForm {...props} guideView={view} setGuideView={setView} />
        )}
      </KeyboardAwareScreen>
      {props.footer}
    </View>
  );
}

function KindCard({ kind, onPress }: { kind: MethodKind; onPress(): void }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const card = KIND_CARD[kind];
  const Icon = card.icon;
  return (
    <MotionPressable
      hoverLift={false}
      pressScale={motion.scale.tilePress}
      accessibilityRole="button"
      onPress={() => {
        // The cards show no selected state: each tap is a fresh choice that
        // swaps the panel below for that kind's form, like a tab.
        playHaptic("segmentChange");
        onPress();
      }}
      pressedTint={g.surface}
      style={[styles.card]}
      testID={`method-kind-${kind}`}
    >
      <View style={styles.disc}>
        <Icon color={g.green} size={20} />
      </View>
      <View style={styles.cardWords}>
        <View style={styles.cardHead}>
          <GText bold size={16}>
            {/* PromptPay is a brand name: kept as written, as drawn. */}
            {kind === "promptpay" ? card.title : tc(card.title)}
          </GText>
          {card.tag ? (
            <View style={styles.tag}>
              <GText bold color={g.green} size={12}>
                {tc(card.tag)}
              </GText>
            </View>
          ) : null}
        </View>
        <GText color={g.ink2} size={12}>
          {tc(card.sub)}
        </GText>
      </View>
      <ChevronRight color={g.ink3} size={20} />
    </MotionPressable>
  );
}

function MethodForm(
  props: MethodGuideProps & {
    guideView: MethodGuideView;
    setGuideView: Dispatch<SetStateAction<MethodGuideView>>;
  },
) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const { guideView, setGuideView } = props;
  const closeBanks = () =>
    setGuideView((current) => ({ ...current, banksOpen: false }));
  return (
    <View style={styles.form}>
      {props.kind === "bank" ? (
        <>
          <BankPicker
            // Each opening starts with an empty search, as when the list kept its own.
            onPress={() =>
              setGuideView((current) => ({
                ...current,
                bankQuery: "",
                banksOpen: true,
              }))
            }
            savedName={props.bank.name}
          />
          <MethodField
            label={tc("Account Number")}
            numeric
            onChangeText={props.bank.onAccountNo}
            placeholder={tc("Account Number")}
            value={props.bank.accountNo}
          />
          {/* Owner, 2026-10-14: "ชื่อบัญชี (ภาษาไทย/อังกฤษ)" on both forms; today's page keeps "Account Owner Name". */}
          <MethodField
            label={tc("Account name (Thai)")}
            note={tc(NAME_NOTE)}
            onChangeText={props.bank.onOwnerTh}
            placeholder={tc("Full Name")}
            value={props.bank.ownerTh}
          />
          <MethodField
            label={tc("Account name (English)")}
            note={tc(NAME_NOTE)}
            onChangeText={props.bank.onOwnerEn}
            placeholder={tc("English Name")}
            value={props.bank.ownerEn}
          />
        </>
      ) : null}
      {props.kind === "promptpay" ? (
        <>
          <GuideSegmented
            onChange={props.promptpay.onIdType}
            options={[
              { label: tc("Phone ID"), value: "phone" as const },
              { label: tc("Citizen ID"), value: "citizen" as const },
            ]}
            value={props.promptpay.idType}
          />
          <MethodField
            label={tc("PromptPay Code")}
            numeric
            onChangeText={props.promptpay.onCode}
            placeholder={tc("Phone number or 13-digit ID")}
            value={props.promptpay.code}
          />
          <MethodField
            label={tc("Account name (Thai)")}
            note={tc(NAME_NOTE)}
            onChangeText={props.promptpay.onOwnerTh}
            placeholder={tc("ภาษาไทย")}
            value={props.promptpay.ownerTh}
          />
          <MethodField
            label={tc("Account name (English)")}
            note={tc(NAME_NOTE)}
            onChangeText={props.promptpay.onOwnerEn}
            placeholder={tc("English Name")}
            value={props.promptpay.ownerEn}
          />
        </>
      ) : null}
      {props.kind === "crypto" ? (
        <MethodField
          label={tc("Crypto Wallet Address")}
          onChangeText={props.crypto.onAddress}
          placeholder="0x..."
          value={props.crypto.address}
        />
      ) : null}
      <DefaultSwitch on={props.isDefault} onToggle={props.onToggleDefault} />
      {props.errors.map((message) => (
        <GText accessibilityRole="alert" color={g.red} key={message} size={12}>
          {message}
        </GText>
      ))}
      {props.successText ? (
        <GText bold color={g.greenText} size={14}>
          {props.successText}
        </GText>
      ) : null}
      <GuideButton
        disabled={!props.canSave}
        label={tc("Save")}
        onPress={props.onSave}
        style={styles.save}
        testID="method-save"
      />
      {/* Mounted only while open, so closing leaves nothing behind. The desktop form
          can change the kind while the list is open, so it shows only on the bank form. */}
      <GuideSheetPresence>{props.kind === "bank" && guideView.banksOpen ? (
        <BankSheet
          current={props.bank.name}
          onClose={closeBanks}
          onPick={(savedName) => {
            props.bank.onPickBank(savedName);
            closeBanks();
          }}
          onQuery={(bankQuery) =>
            setGuideView((current) => ({ ...current, bankQuery }))
          }
          query={guideView.bankQuery}
        />
      ) : null}</GuideSheetPresence>
    </View>
  );
}

/** "Set as Default Method": a 51×31 switch as drawn. */
function DefaultSwitch({ on, onToggle }: { on: boolean; onToggle(): void }) {
  const styles = useGuideStyles(createStyles);
  const tc = useCopy();
  return (
    <MotionPressable
      hoverLift={false}
      pressScale={motion.scale.subtlePress}
      accessibilityLabel={tc("Set as Default Method")}
      accessibilityRole="switch"
      accessibilityState={{ checked: on }}
      onPress={onToggle}
      style={styles.switchRow}
    >
      <GText bold size={14}>
        {tc("Set as Default Method")}
      </GText>
      <GuideSwitch on={on} />
    </MotionPressable>
  );
}

function BankSheet({
  current,
  onClose,
  onPick,
  onQuery,
  query,
}: {
  /** The bank on the form now (its saved English name), so choosing it again is silent. */
  current: string;
  onClose(): void;
  onPick(savedName: string): void;
  onQuery(query: string): void;
  /** Held with the page's place, so a crossing of the desktop line keeps it. */
  query: string;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const bankName = useBankName();
  return (
    <GuideSheet
      fromTop={120}
      gap={8}
      onClose={onClose}
      testID="method-bank-sheet"
      title={tc("Choose a bank")}
      visible
    >
      <GuideSearch
        onChange={onQuery}
        placeholder={tc("Search banks")}
        value={query}
      />
      <ScrollView keyboardShouldPersistTaps="handled">
        {searchBanks(query).map((bank) => (
          <MotionPressable
            hoverLift={false}
            pressScale={motion.scale.subtlePress}
            accessibilityRole="button"
            key={bank.id}
            onPress={() => {
              // Only a real change ticks: the bank already on the form changes nothing.
              if (bank.en !== current) playHaptic("segmentChange");
              onPick(bank.en);
            }}
            pressedTint={g.surface}
            style={[styles.bankRow]}
            testID={`method-bank-${bank.id}`}
          >
            <BankMark bank={bank} />
            <GText size={16} style={styles.grow}>
              {bankName(bank)}
            </GText>
            <ChevronRight color={g.ink3} size={20} />
          </MotionPressable>
        ))}
      </ScrollView>
    </GuideSheet>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    bankRow: {
      alignItems: "center",
      borderBottomColor: g.line,
      borderBottomWidth: 1,
      flexDirection: "row",
      gap: 12,
      minHeight: 56,
    },
    card: {
      alignItems: "center",
      backgroundColor: g.card,
      borderColor: g.line,
      borderRadius: 16,
      borderWidth: 1,
      flexDirection: "row",
      gap: 12,
      minHeight: 72,
      paddingHorizontal: 16,
      paddingVertical: 12,
    },
    cardHead: { alignItems: "center", flexDirection: "row", gap: 8 },
    cardWords: { flex: 1, gap: 2, minWidth: 0 },
    cards: { gap: 12 },
    disc: {
      alignItems: "center",
      backgroundColor: g.tint,
      borderRadius: 999,
      height: 40,
      justifyContent: "center",
      width: 40,
    },
    form: { gap: 16 },
    grow: { flex: 1 },
    page: { paddingHorizontal: GUIDE_EDGE },
    root: { backgroundColor: g.page, flex: 1 },
    save: { marginTop: 8 },
    spacer: { width: 44 },
    switchRow: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
      minHeight: 44,
    },
    tag: {
      alignItems: "center",
      backgroundColor: g.tint,
      borderRadius: 999,
      height: 24,
      justifyContent: "center",
      paddingHorizontal: 8,
    },
    title: { marginBottom: 24, marginTop: 16 },
    topBar: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
    },
  });
