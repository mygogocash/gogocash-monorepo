import { StyleSheet, View } from "react-native";

import { GuideButton } from "@mobile/design/guide/GuideControls";
import { GuideSheet } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";

import { useCopy } from "@mobile/i18n/useCopy";
import { useGuide } from "@mobile/design/guide/useGuide";

import { SETTINGS_GUIDE_COPY as COPY } from "./settingsGuideCopy";
import { DangerButton, UnderlineButton } from "./SettingsGuideParts";

/*
 * The two asks nobody drew: built from the drawn pieces (the sheet, the red
 * button and the underlined ยกเลิก of the delete page), today's words where
 * they exist and one short line each.
 */

/** ออกจากระบบทุกอุปกรณ์: one accidental tap must never sign someone out of every device, so it asks first. */
export function SignOutSheet({ onCancel, onConfirm, pending }: { onCancel: () => void; onConfirm: () => void; pending: boolean }) {
  const g = useGuide();
  const tc = useCopy();
  return (
    <GuideSheet onClose={onCancel} testID="settings-guide-signout-sheet" title={tc(COPY.signOutTitle)} visible>
      <GText color={g.ink2} size={14}>
        {tc(COPY.signOutBody)}
      </GText>
      <View style={styles.actions}>
        <DangerButton label={tc(COPY.signOutYes)} loading={pending} loadingLabel={tc(COPY.signingOut)} onPress={onConfirm} />
        <UnderlineButton disabled={pending} label={tc(COPY.cancel)} onPress={onCancel} />
      </View>
    </GuideSheet>
  );
}

/** ดาวน์โหลดข้อมูลของฉัน: says where the file goes, then asks the server for it. */
export function DownloadSheet({
  email,
  onCancel,
  onSend,
  pending,
}: {
  /** The member's email, masked; null when the session has none. */
  email: string | null;
  onCancel: () => void;
  onSend: () => void;
  pending: boolean;
}) {
  const g = useGuide();
  const tc = useCopy();
  return (
    <GuideSheet onClose={onCancel} testID="settings-guide-download-sheet" title={tc(COPY.download)} visible>
      <GText color={g.ink2} size={14}>
        {email ? tc(COPY.downloadBody, { email }) : tc(COPY.downloadBodyNoEmail)}
      </GText>
      <View style={styles.actions}>
        <GuideButton label={tc(COPY.downloadSend)} loading={pending} onPress={onSend} />
        <UnderlineButton disabled={pending} label={tc(COPY.cancel)} onPress={onCancel} />
      </View>
    </GuideSheet>
  );
}

const styles = StyleSheet.create({
  actions: { gap: 4, marginTop: 8 },
});
