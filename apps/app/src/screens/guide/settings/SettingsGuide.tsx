import { useState, type ReactNode } from "react";
import { ScrollView, StyleSheet, View } from "react-native";

import { GuideSheetPresence } from "@mobile/design/guide/GuideSheet";
import { GuideButton, GuideSection } from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_ROUND, type GuidePalette } from "@mobile/design/guide/guideTokens";
import type { OsGrantRowAction } from "@mobile/consent/osGrantChecklist";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import {
  Activity,
  Bell,
  CalendarX,
  Camera,
  Crown,
  DeviceMobile,
  DownloadSimple,
  Envelope,
  Eye,
  FileText,
  GlobeHemisphereEast,
  LockKeyhole,
  LogOut,
  Megaphone,
  MessageCircle,
  ShieldCheck,
  SquaresFour,
  Translate,
  Trash,
  Vibrate,
  type IconComponent,
} from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import { ProfileInfoPasswordSheet, type ProfileInfoPasswordActions } from "../profileInfo/ProfileInfoPasswordSheet";
import { GUIDE_NAV_CLEARANCE } from "../wallet/WalletGuide";
import { SETTINGS_GUIDE_COPY as COPY } from "./settingsGuideCopy";
import { CommunityGrid } from "./SettingsGuideCommunity";
import { GUIDE_LANGUAGES, type ChannelRowState, type CommunityItem, type PushRowState } from "./settingsGuideModel";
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

/** One device permission: its status, and what a tap does (ask the phone, open its settings, or nothing). */
export type SettingsPermissionRow = { action: OsGrantRowAction; hint: string | null; id: string; label: string; status: string };

export type SettingsGuideProps = {
  /** Face ID / fingerprint unlock, where this device supports it; null hides the row. */
  biometric: { on: boolean; onToggle(next: boolean): void; pending: boolean } | null;
  community: readonly CommunityItem[];
  /** Locked when the account sets the shopping country: shown, not changeable. */
  country: { flag: string; locked: boolean; onPick(code: string): void; options: readonly PickOption[]; picked: string; value: string };
  /** The Delete account row: a spinner while `checking`; shut without one while `disabled` (a deletion's sign-out runs). */
  deletion: { checking: boolean; disabled?: boolean; onDelete(): void };
  /** An export request is on its way: Download waits, so a second sheet cannot open. */
  downloadPending?: boolean;
  email: { disabled: boolean; on: boolean; onToggle(next: boolean): void; sub: string | null };
  /** The Haptics switch (on by default, this device only); null hides the row, as on the web, which has none. */
  hapticFeedback: { on: boolean; onToggle(next: boolean): void } | null;
  language: { onPick(code: string): void; picked: string; value: string };
  /** A switch once the API reports a LINE sender; null shows "Coming soon". */
  line: (ChannelRowState & { onToggle(next: boolean): void }) | null;
  look: { onPick(value: LookValue): void; value: LookValue };
  /** GoGoPass, when it is in this app; `manage` is an extra card (Manage subscription), if any. Null hides the section. */
  membership: { manage: ReactNode; onOpen(): void } | null;
  navigation: { onPick(value: string): void; options: readonly PickOption[]; picked: string; value: string };
  onBack(): void;
  /** Opens the change-password pop-up the screen keeps and draws above its desktop-line switch (D3). The screen swaps this page for today's at the desktop line, so a pop-up drawn here would close, and lose what was typed in it, on a fold or a rotation across that line. Left out, the page keeps and draws the pop-up itself, as before. */
  onChangePassword?(): void;
  onDownload(): void;
  onOpenCommunity(href: string): void;
  onTerms(): void;
  /** Email-and-password accounts only: change it (Personal Information's pop-up), or a reset link when this phone can't. Null hides it. */
  password: { kind: "change"; actions: ProfileInfoPasswordActions } | { kind: "reset"; onSend(): void; pending: boolean } | null;
  /** No rows hides the section (web, or nothing to show yet). */
  permissions: { onPress(id: string): void; rows: readonly SettingsPermissionRow[] };
  /** Consent to GoGoCash deals and news (promotional updates and pushes). */
  promos: ChannelRowState & { onToggle(next: boolean): void };
  push: PushRowState & { onPress(): void };
  /** A deletion already set: its date in words, and keeping the account (shut while a deletion request is on its way). */
  scheduled: { date: string; disabled?: boolean; onKeep(): void; pending: boolean } | null;
  /** Resolves true once every session was signed out. */
  signOut: { onConfirm(): Promise<boolean>; pending: boolean };
};

type OpenSheet = "language" | "country" | "navigation" | "password" | "signOut" | null;

const PERMISSION_ICONS: Record<string, IconComponent> = { media: Camera, notifications: Bell, tracking: Eye, usage_access: Activity };

/** SetDel4: coming back inside the 30 days, the Red bg card on top with a green เก็บบัญชีไว้. */
function ScheduledCard({ scheduled }: { scheduled: NonNullable<SettingsGuideProps["scheduled"]> }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  return (
    <View style={styles.scheduled} testID="settings-guide-scheduled">
      <View style={styles.scheduledHead}>
        <View style={styles.whiteDisc}>
          <CalendarX color={g.red} size={20} />
        </View>
        <View style={styles.grow}>
          <GText bold size={16}>
            {tc(COPY.scheduledTitle)}
          </GText>
          <GText color={g.ink2} size={14}>
            {tc(COPY.scheduledDate, { date: scheduled.date })}
          </GText>
        </View>
      </View>
      <GuideButton disabled={scheduled.disabled} label={tc(COPY.keepAccount)} loading={scheduled.pending} onPress={scheduled.onKeep} />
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
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const { biometric, community, country, deletion, downloadPending = false, email, hapticFeedback, language, line, look, membership, navigation, onBack, onChangePassword, onDownload, onOpenCommunity, onTerms, password, permissions, promos, push, scheduled, signOut } = props;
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
                onPress={country.locked ? undefined : () => setSheet("country")}
              />
              <SettingsRow
                end={<ValueCaret value={tc(navigation.value)} />}
                icon={SquaresFour}
                label={tc(COPY.navigation)}
                last={!hapticFeedback}
                onPress={() => setSheet("navigation")}
              />
              {hapticFeedback ? (
                <SettingsRow
                  accessibilityRole="switch"
                  checked={hapticFeedback.on}
                  end={<SettingsSwitch dim={false} on={hapticFeedback.on} />}
                  icon={Vibrate}
                  label={tc(COPY.haptics)}
                  last
                  onPress={() => {
                    const next = !hapticFeedback.on;
                    // Switch first, so turning it on is the first haptic it allows; turning it off is silent.
                    hapticFeedback.onToggle(next);
                    if (next) playHaptic("toggle");
                  }}
                  sub={tc(COPY.hapticsSub)}
                  testID="settings-guide-haptics"
                />
              ) : null}
            </SettingsList>
            <View style={styles.look}>
              <GText color={g.ink2} size={14}>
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
              onPress={() => {
                playHaptic("toggle");
                email.onToggle(!email.on);
              }}
              sub={email.sub ? tc(email.sub) : null}
            />
            <SettingsRow
              accessibilityRole="switch"
              checked={push.on}
              disabled={push.disabled}
              end={push.busy ? <RowSpinner /> : <SettingsSwitch dim={push.disabled} on={push.on} />}
              icon={DeviceMobile}
              label={tc(COPY.phone)}
              onPress={() => {
                // Only switching it off flips the value here; switching it on
                // opens the permission primer first, and a blocked one opens settings.
                if (push.action === "disable") playHaptic("toggle");
                push.onPress();
              }}
              sub={push.sub ? tc(push.sub) : null}
            />
            {line ? (
              <SettingsRow
                accessibilityRole="switch"
                checked={line.on}
                disabled={line.disabled}
                end={<SettingsSwitch dim={line.sub != null} on={line.on} />}
                icon={MessageCircle}
                label={tc(COPY.line)}
                onPress={() => {
                  playHaptic("toggle");
                  line.onToggle(!line.on);
                }}
                sub={line.sub ? tc(line.sub) : null}
              />
            ) : (
              <SettingsRow end={<SoonTag />} icon={MessageCircle} label={tc(COPY.line)} tone="quiet" />
            )}
            <SettingsRow
              accessibilityRole="switch"
              checked={promos.on}
              disabled={promos.disabled}
              end={<SettingsSwitch dim={promos.disabled} on={promos.on} />}
              icon={Megaphone}
              label={tc(COPY.promos)}
              last
              onPress={() => {
                playHaptic("toggle");
                promos.onToggle(!promos.on);
              }}
              sub={promos.sub ? tc(promos.sub) : null}
              testID="settings-guide-promos"
            />
          </SettingsList>
        </GuideSection>
        {permissions.rows.length > 0 ? (
          <GuideSection title={tc(COPY.permissions)}>
            <SettingsList testID="settings-guide-permissions">
              {permissions.rows.map((row, index) => (
                <SettingsRow
                  end={row.action === "none" ? null : <ValueCaret value={tc(row.action === "ask" ? COPY.allow : COPY.openSettings)} />}
                  icon={PERMISSION_ICONS[row.id] ?? DeviceMobile}
                  key={row.id}
                  label={tc(row.label)}
                  last={index === permissions.rows.length - 1}
                  onPress={row.action === "none" ? undefined : () => permissions.onPress(row.id)}
                  sub={row.hint ? `${tc(row.status)} · ${tc(row.hint)}` : tc(row.status)}
                />
              ))}
            </SettingsList>
          </GuideSection>
        ) : null}
        <GuideSection title={tc(COPY.security)}>
          <SettingsList>
            {password?.kind === "change" ? (
              <SettingsRow end={<ValueCaret />} icon={LockKeyhole} label={tc(COPY.changePassword)} onPress={onChangePassword ?? (() => setSheet("password"))} />
            ) : null}
            {password?.kind === "reset" ? (
              <SettingsRow
                disabled={password.pending}
                end={password.pending ? <RowSpinner /> : <ValueCaret />}
                icon={LockKeyhole}
                label={tc(COPY.resetPassword)}
                onPress={password.onSend}
                sub={tc(COPY.resetHelp)}
              />
            ) : null}
            {biometric ? (
              <SettingsRow
                accessibilityRole="switch"
                checked={biometric.on}
                disabled={biometric.pending}
                end={biometric.pending ? <RowSpinner /> : <SettingsSwitch dim={false} on={biometric.on} />}
                icon={ShieldCheck}
                label={tc(COPY.biometric)}
                onPress={() => biometric.onToggle(!biometric.on)}
              />
            ) : null}
            <SettingsRow end={<ValueCaret />} icon={LogOut} label={tc(COPY.signOutAll)} last onPress={() => setSheet("signOut")} />
          </SettingsList>
        </GuideSection>
        {membership ? (
          <GuideSection title={tc(COPY.subscription)}>
            <SettingsList>
              <SettingsRow
                accessibilityRole="link"
                end={<ValueCaret />}
                icon={Crown}
                label={tc(COPY.openPass)}
                last
                onPress={membership.onOpen}
                sub={tc(COPY.passHelp)}
              />
            </SettingsList>
            {membership.manage}
          </GuideSection>
        ) : null}
        <GuideSection title={tc(COPY.myData)}>
          <SettingsList>
            <SettingsRow disabled={downloadPending} end={<ValueCaret />} icon={DownloadSimple} label={tc(COPY.download)} onPress={onDownload} />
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
                disabled={deletion.checking || deletion.disabled}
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
      <GuideSheetPresence>{sheet === "language" ? (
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
      ) : null}</GuideSheetPresence>
      <GuideSheetPresence>{sheet === "country" ? (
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
      ) : null}</GuideSheetPresence>
      <GuideSheetPresence>{sheet === "navigation" ? (
        <PickSheet
          note={tc(COPY.navigationHelp)}
          onClose={close}
          onPick={(value) => {
            navigation.onPick(value);
            close();
          }}
          options={navigation.options.map((option) => ({ ...option, label: tc(option.label) }))}
          testID="settings-guide-navigation-sheet"
          title={tc(COPY.navigation)}
          value={navigation.picked}
        />
      ) : null}</GuideSheetPresence>
      <GuideSheetPresence>{sheet === "password" && password?.kind === "change" ? (
        <ProfileInfoPasswordSheet actions={password.actions} onClose={close} />
      ) : null}</GuideSheetPresence>
      <GuideSheetPresence>{sheet === "signOut" ? (
        <SignOutSheet
          onCancel={close}
          onConfirm={() => {
            void signOut.onConfirm().then((done) => {
              if (done) close();
            });
          }}
          pending={signOut.pending}
        />
      ) : null}</GuideSheetPresence>
    </ScrollView>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    body: { gap: 24, marginTop: 24 },
    // 32 above the red row, as drawn: the page's 24 plus 8.
    deleteRow: { marginTop: 8 },
    general: { gap: 16 },
    grow: { flex: 1, gap: 2, minWidth: 0 },
    look: { gap: 8 },
    scheduled: { backgroundColor: g.redBg, borderRadius: 16, gap: 16, padding: 16 },
    scheduledHead: { alignItems: "center", flexDirection: "row", gap: 12 },
    screen: { backgroundColor: g.page, flex: 1 },
    scroll: { paddingBottom: GUIDE_NAV_CLEARANCE, paddingHorizontal: 16, paddingTop: 12 },
    whiteDisc: { alignItems: "center", backgroundColor: g.card, borderRadius: GUIDE_ROUND, height: 40, justifyContent: "center", width: 40 },
  });
