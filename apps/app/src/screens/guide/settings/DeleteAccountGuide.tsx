import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { CLOSURE_PAYOUT_COPY, type ClosurePayoutNotice } from "@mobile/account/accountClosurePayout";
import { ACCOUNT_DELETION_CONFIRM_WORD } from "@mobile/account/useAccountDataRights";
import { GuideSection } from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_ROUND, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useCopy, useCopyLine } from "@mobile/i18n/useCopy";
import { TextInput } from "@mobile/theme/AppText";
import { CalendarX, ChevronRight, Crown, DownloadSimple, LogOut, Scales, Wallet } from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import { GUIDE_NAV_CLEARANCE } from "../wallet/WalletGuide";
import { SETTINGS_GUIDE_COPY as COPY } from "./settingsGuideCopy";
import { DangerButton, SettingsHeader, SettingsList, SettingsRow, UnderlineButton, ValueCaret } from "./SettingsGuideParts";

export type DeleteAccountGuideProps = {
  /** #3113 decision 17: the balance box, or null while there is nothing to show. */
  closure?: ClosurePayoutNotice | null;
  /** An export request is on its way: its row waits, so a second sheet cannot open. */
  downloadPending?: boolean;
  onBack(): void;
  onCancel(): void;
  onDelete(): void;
  onDownload(): void;
  onText(text: string): void;
  /** Opens the member's withdraw screen ("Withdraw first"). */
  onWithdrawFirst?: () => void;
  /** GoGoPass members only: where to manage it, or that it was bought on another platform. */
  pass: { elsewhere: boolean; onManage: (() => void) | null } | null;
  pending: boolean;
  text: string;
};

/** SetDel5: deleting does not stop a GoGoPass charge, so its members are told before they type. */
function PassNote({ pass }: { pass: NonNullable<DeleteAccountGuideProps["pass"]> }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  return (
    <View style={styles.pass} testID="delete-guide-gogopass">
      <View style={styles.whiteDisc}>
        <Crown color={g.ink2} size={20} />
      </View>
      <View style={styles.passWords}>
        <GText bold size={16}>
          {tc(COPY.passTitle)}
        </GText>
        <GText color={g.ink2} size={14}>
          {tc(COPY.passBody)}
        </GText>
        {pass.onManage ? (
          <MotionPressable hoverLift={false} accessibilityLabel={tc(COPY.passManage)} accessibilityRole="link" onPress={pass.onManage} style={styles.passLink}>
            <GText bold color={g.greenText} size={14}>
              {tc(COPY.passManage)}
            </GText>
            <ChevronRight color={g.greenText} size={16} />
          </MotionPressable>
        ) : pass.elsewhere ? (
          <GText color={g.ink2} size={14}>
            {tc(COPY.passElsewhere)}
          </GText>
        ) : null}
      </View>
    </View>
  );
}

/** #3113 decision 17 (A's screen): the balance now and "Withdraw first", in the GoGoPass box's look. */
function ClosureNote({ notice, onWithdrawFirst }: { notice: ClosurePayoutNotice; onWithdrawFirst?: () => void }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const line = useCopyLine();
  return (
    <View style={styles.pass} testID="delete-guide-closure-payout">
      <View style={styles.whiteDisc}>
        <Wallet color={g.ink2} size={20} />
      </View>
      <View style={styles.passWords}>
        {notice.title ? (
          <GText bold size={16}>
            {line(notice.title)}
          </GText>
        ) : null}
        <GText color={g.ink2} size={14}>
          {line(notice.body)}
        </GText>
        {notice.withdrawFirst && onWithdrawFirst ? (
          <MotionPressable hoverLift={false} accessibilityLabel={tc(CLOSURE_PAYOUT_COPY.withdrawFirst)} accessibilityRole="link" onPress={onWithdrawFirst} style={styles.passLink}>
            <GText bold color={g.greenText} size={14}>
              {tc(CLOSURE_PAYOUT_COPY.withdrawFirst)}
            </GText>
            <ChevronRight color={g.greenText} size={16} />
          </MotionPressable>
        ) : null}
      </View>
    </View>
  );
}

/** The 56 box for the word: Line edge, Green text once something is typed or it has focus. */
function ConfirmWordBox({ onText, text }: { onText: (text: string) => void; text: string }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const [focused, setFocused] = useState(false);
  const lit = focused || text.length > 0;
  return (
    <View style={styles.word}>
      <GText color={g.ink2} size={14}>
        {tc(COPY.typeDelete)}
      </GText>
      <View style={[styles.box, lit ? styles.boxLit : styles.boxIdle]}>
        <TextInput
          accessibilityLabel={tc(COPY.typeDelete)}
          autoCapitalize="characters"
          autoCorrect={false}
          onBlur={() => setFocused(false)}
          onChangeText={onText}
          onFocus={() => setFocused(true)}
          placeholder={ACCOUNT_DELETION_CONFIRM_WORD}
          placeholderTextColor={g.ink3}
          // The box's own edge turns green; the browser's focus ring stays off (as the other guide boxes).
          style={[styles.input, { outlineStyle: "none" } as never]}
          value={text}
        />
      </View>
    </View>
  );
}

/**
 * Delete account (SetDel1–3 and 5, owner 2026-10-17, typed DELETE kept): what
 * will happen, download first, type DELETE, then ลบบัญชีถาวร — Surface and not
 * ready until the word is exact, Red once it is, working while it is sent.
 */
export function DeleteAccountGuide({ closure = null, downloadPending = false, onBack, onCancel, onDelete, onDownload, onText, onWithdrawFirst, pass, pending, text }: DeleteAccountGuideProps) {
  const styles = useGuideStyles(createStyles);
  const tc = useCopy();
  const ready = text === ACCOUNT_DELETION_CONFIRM_WORD;
  return (
    <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled" style={styles.screen} testID="delete-guide-screen">
      <SettingsHeader onBack={onBack} title={tc(COPY.deleteAccount)} />
      <View style={styles.body}>
        <GuideSection title={tc(COPY.whatHappens)}>
          <SettingsList>
            <SettingsRow height={64} icon={CalendarX} label={tc(COPY.deleteIn30)} sub={tc(COPY.deleteIn30Sub)} />
            <SettingsRow height={64} icon={LogOut} label={tc(COPY.deleteSignsOut)} />
            <SettingsRow height={64} icon={Scales} label={tc(COPY.deleteKept)} last sub={tc(COPY.deleteKeptSub)} />
          </SettingsList>
        </GuideSection>
        <View style={styles.afterFacts}>
          <SettingsList>
            <SettingsRow disabled={downloadPending} end={<ValueCaret />} icon={DownloadSimple} label={tc(COPY.downloadFirst)} last onPress={onDownload} />
          </SettingsList>
        </View>
        {pass ? <PassNote pass={pass} /> : null}
        {closure ? <ClosureNote notice={closure} onWithdrawFirst={onWithdrawFirst} /> : null}
        <ConfirmWordBox onText={onText} text={text} />
        <View style={styles.actions}>
          <DangerButton disabled={!ready} label={tc(COPY.deleteForever)} loading={pending} loadingLabel={tc(COPY.deleting)} onPress={onDelete} />
          <UnderlineButton disabled={pending} label={tc(COPY.cancel)} onPress={onCancel} />
        </View>
      </View>
    </ScrollView>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    actions: { gap: 4 },
    // 16 between the facts and the download row, as drawn (the page's 24 less 8).
    afterFacts: { marginTop: -8 },
    body: { gap: 24, marginTop: 24 },
    box: { backgroundColor: g.card, borderRadius: 12, height: 56, justifyContent: "center", paddingHorizontal: 16 },
    boxIdle: { borderColor: g.line, borderWidth: 1 },
    boxLit: { borderColor: g.greenText, borderWidth: 1.5 },
    input: { color: g.ink, fontSize: 16, height: 48, letterSpacing: 1 },
    pass: { alignItems: "flex-start", backgroundColor: g.surface, borderRadius: 16, flexDirection: "row", gap: 12, padding: 16 },
    passLink: { alignItems: "center", flexDirection: "row", gap: 2, minHeight: 32 },
    passWords: { flex: 1, gap: 4, minWidth: 0 },
    screen: { backgroundColor: g.page, flex: 1 },
    scroll: { paddingBottom: GUIDE_NAV_CLEARANCE, paddingHorizontal: 16, paddingTop: 12 },
    whiteDisc: { alignItems: "center", backgroundColor: g.card, borderRadius: GUIDE_ROUND, flexShrink: 0, height: 40, justifyContent: "center", width: 40 },
    word: { gap: 8 },
  });
