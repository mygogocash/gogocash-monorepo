import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";

import { GuideButton, GuideSection } from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE, GUIDE_ROUND } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import {
  CalendarX,
  DeviceMobile,
  DownloadSimple,
  Envelope,
  FileText,
  GlobeHemisphereEast,
  LogOut,
  MessageCircle,
  Translate,
  Trash,
} from "@mobile/theme/icons";

import { GUIDE_NAV_CLEARANCE } from "../wallet/WalletGuide";
import { SETTINGS_GUIDE_COPY as COPY } from "./settingsGuideCopy";
import { CommunityGrid } from "./SettingsGuideCommunity";
import { GUIDE_LANGUAGES, type CommunityItem, type PushRowState } from "./settingsGuideModel";
import {
  LookTiles,
  PickSheet,
  RowSpinner,
  SettingsHeader,
  SettingsList,
  SettingsRow,
  SettingsSwitch,
  SoonTag,
  ValueCaret,
  type LookValue,
  type PickOption,
} from "./SettingsGuideParts";
import { SignOutSheet } from "./SettingsGuideSheets";

export type SettingsGuideProps = {
  community: readonly CommunityItem[];
  /** Locked when the account sets the shopping country: shown, not changeable. */
  country: { flag: string; locked: boolean; onPick(code: string): void; options: readonly PickOption[]; picked: string; value: string };
  deletion: { checking: boolean; onDelete(): void };
  email: { disabled: boolean; on: boolean; onToggle(next: boolean): void; sub: string | null };
  language: { onPick(code: string): void; picked: string; value: string };
  look: { onPick(value: LookValue): void; value: LookValue };
  onBack(): void;
  onDownload(): void;
  onOpenCommunity(href: string): void;
  onTerms(): void;
  push: PushRowState & { onPress(): void };
  /** A deletion already set: its date in words, and keeping the account. */
  scheduled: { date: string; onKeep(): void; pending: boolean } | null;
  /** Resolves true once every session was signed out. */
  signOut: { onConfirm(): Promise<boolean>; pending: boolean };
};

type OpenSheet = "language" | "country" | "signOut" | null;

/** SetDel4: coming back inside the 30 days, the Red bg card on top with a green เก็บบัญชีไว้. */
function ScheduledCard({ scheduled }: { scheduled: NonNullable<SettingsGuideProps["scheduled"]> }) {
  const tc = useCopy();
  return (
    <View style={styles.scheduled} testID="settings-guide-scheduled">
      <View style={styles.scheduledHead}>
        <View style={styles.whiteDisc}>
          <CalendarX color={GUIDE.red} size={20} />
        </View>
        <View style={styles.grow}>
          <GText bold size={16}>
            {tc(COPY.scheduledTitle)}
          </GText>
          <GText color={GUIDE.ink2} size={14}>
            {tc(COPY.scheduledDate, { date: scheduled.date })}
          </GText>
        </View>
      </View>
      <GuideButton label={tc(COPY.keepAccount)} loading={scheduled.pending} onPress={scheduled.onKeep} />
    </View>
  );
}

/**
 * Account Settings, look A round 2 (SetA2 / SetA3, owner 2026-10-17): the
 * section in the bar and the page's name beneath; General with the display
 * pictures last, Notifications, Security, My data, Join our Community, then
 * the red Delete account row (hidden while a deletion is already set).
 */
export function SettingsGuide(props: SettingsGuideProps) {
  const { community, country, deletion, email, language, look, onBack, onDownload, onOpenCommunity, onTerms, push, scheduled, signOut } = props;
  const tc = useCopy();
  const [sheet, setSheet] = useState<OpenSheet>(null);
  const close = () => setSheet(null);
  const languages: PickOption[] = GUIDE_LANGUAGES.map((option) => ({ label: option.label, sub: option.sub, value: option.code }));
  return (
    <ScrollView contentContainerStyle={styles.scroll} style={styles.screen} testID="settings-guide-screen">
      <SettingsHeader onBack={onBack} title={tc(COPY.title)} />
      <View style={styles.body}>
        {scheduled ? <ScheduledCard scheduled={scheduled} /> : null}
        <GuideSection title={tc(COPY.general)}>
          <View style={styles.general}>
            <SettingsList>
              <SettingsRow end={<ValueCaret value={language.value} />} icon={Translate} label={tc(COPY.language)} onPress={() => setSheet("language")} />
              <SettingsRow
                end={<ValueCaret caret={!country.locked} flag={country.flag} value={tc(country.value)} />}
                icon={GlobeHemisphereEast}
                label={tc(COPY.country)}
                last
                onPress={country.locked ? undefined : () => setSheet("country")}
              />
            </SettingsList>
            <View style={styles.look}>
              <GText color={GUIDE.ink2} size={14}>
                {tc(COPY.appearance)}
              </GText>
              <LookTiles onPick={look.onPick} value={look.value} />
            </View>
          </View>
        </GuideSection>
        <GuideSection title={tc(COPY.notifications)}>
          <SettingsList>
            <SettingsRow
              accessibilityRole="switch"
              checked={email.on}
              disabled={email.disabled}
              end={<SettingsSwitch dim={email.sub != null} on={email.on} />}
              icon={Envelope}
              label={tc(COPY.email)}
              onPress={() => email.onToggle(!email.on)}
              sub={email.sub ? tc(email.sub) : null}
            />
            <SettingsRow
              accessibilityRole="switch"
              checked={push.on}
              disabled={push.disabled}
              end={push.busy ? <RowSpinner /> : <SettingsSwitch dim={push.disabled} on={push.on} />}
              icon={DeviceMobile}
              label={tc(COPY.phone)}
              onPress={push.onPress}
              sub={push.sub ? tc(push.sub) : null}
            />
            <SettingsRow end={<SoonTag />} icon={MessageCircle} label={tc(COPY.line)} last tone="quiet" />
          </SettingsList>
        </GuideSection>
        <GuideSection title={tc(COPY.security)}>
          <SettingsList>
            <SettingsRow end={<ValueCaret />} icon={LogOut} label={tc(COPY.signOutAll)} last onPress={() => setSheet("signOut")} />
          </SettingsList>
        </GuideSection>
        <GuideSection title={tc(COPY.myData)}>
          <SettingsList>
            <SettingsRow end={<ValueCaret />} icon={DownloadSimple} label={tc(COPY.download)} onPress={onDownload} />
            <SettingsRow accessibilityRole="link" end={<ValueCaret />} icon={FileText} label={tc(COPY.terms)} last onPress={onTerms} />
          </SettingsList>
        </GuideSection>
        <GuideSection title={tc(COPY.community)}>
          <CommunityGrid items={community} onOpen={onOpenCommunity} />
        </GuideSection>
        {scheduled ? null : (
          <View style={styles.deleteRow}>
            <SettingsList>
              <SettingsRow
                disabled={deletion.checking}
                end={deletion.checking ? <RowSpinner /> : <ValueCaret />}
                icon={Trash}
                label={tc(COPY.deleteAccount)}
                last
                onPress={deletion.onDelete}
                tone="danger"
              />
            </SettingsList>
          </View>
        )}
      </View>
      {sheet === "language" ? (
        <PickSheet
          onClose={close}
          onPick={(code) => {
            language.onPick(code);
            close();
          }}
          options={languages}
          testID="settings-guide-language-sheet"
          title={tc(COPY.language)}
          value={language.picked}
        />
      ) : null}
      {sheet === "country" ? (
        <PickSheet
          onClose={close}
          onPick={(code) => {
            country.onPick(code);
            close();
          }}
          options={country.options.map((option) => ({ ...option, label: tc(option.label) }))}
          testID="settings-guide-country-sheet"
          title={tc(COPY.country)}
          value={country.picked}
        />
      ) : null}
      {sheet === "signOut" ? (
        <SignOutSheet
          onCancel={close}
          onConfirm={() => {
            void signOut.onConfirm().then((done) => {
              if (done) close();
            });
          }}
          pending={signOut.pending}
        />
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { gap: 24, marginTop: 24 },
  // 32 above the red row, as drawn: the page's 24 plus 8.
  deleteRow: { marginTop: 8 },
  general: { gap: 16 },
  grow: { flex: 1, gap: 2, minWidth: 0 },
  look: { gap: 8 },
  scheduled: { backgroundColor: GUIDE.redBg, borderRadius: 16, gap: 16, padding: 16 },
  scheduledHead: { alignItems: "center", flexDirection: "row", gap: 12 },
  screen: { backgroundColor: GUIDE.white, flex: 1 },
  scroll: { paddingBottom: GUIDE_NAV_CLEARANCE, paddingHorizontal: 16, paddingTop: 12 },
  whiteDisc: { alignItems: "center", backgroundColor: GUIDE.white, borderRadius: GUIDE_ROUND, height: 40, justifyContent: "center", width: 40 },
});
