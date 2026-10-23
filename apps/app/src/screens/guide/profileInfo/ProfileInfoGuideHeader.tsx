import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { ProfileAvatarImage } from "@mobile/components/ProfileAvatarImage";
import { GuideRoundButton } from "@mobile/design/guide/GuideControls";
import { GuideGradientFill } from "@mobile/design/guide/GuideGradient";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_BAND_STOPS, GUIDE_ROUND, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import { ArrowLeft, Copy, Edit2, Plus, User } from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import { PROFILE_INFO_GUIDE_COPY as COPY } from "./profileInfoGuideCopy";
import { shortUserId } from "./profileInfoGuideModel";

const BAND = 168;
const PHOTO = 112;
const BADGE = 32;

export type ProfileInfoPhoto = {
  url: string | null;
  busy: boolean;
  onPress(): void;
};

/**
 * The Home band, 168 tall with only the back button on it (owner: "build
 * exactly as drawn", 2026-10-16 — no page name in the band).
 */
function Band({ onBack }: { onBack(): void }) {
  const styles = useGuideStyles(createStyles);
  const tc = useCopy();
  // On a phone with a notch the band runs up behind the status bar; the drawn 168 sits below it.
  const top = useSafeAreaInsets().top;
  return (
    <View style={[styles.band, { height: BAND + top }]} testID="profile-info-band">
      <GuideGradientFill stops={GUIDE_BAND_STOPS} />
      <View style={[styles.back, { top: 16 + top }]}>
        <GuideRoundButton accessibilityLabel={tc("Back")} icon={ArrowLeft} onPress={onBack} tone="onBand" />
      </View>
    </View>
  );
}

/**
 * The photo, as at sign-up: 112 with a 4 white ring over the sheet's edge, the
 * initial on Tint until there is a picture; a 32 badge, plus to add and the
 * pencil to change. Working, the photo dims under a white spinner.
 */
function Photo({ initial, photo }: { initial: string; photo: ProfileInfoPhoto }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const label = tc(photo.url ? COPY.changePhoto : COPY.addPhoto);
  const BadgeIcon = photo.url ? Edit2 : Plus;
  return (
    <MotionPressable
      hoverLift={false}
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ busy: photo.busy, disabled: photo.busy }}
      disabled={photo.busy}
      onPress={photo.onPress}
      style={styles.photoHit}
      testID="profile-info-photo"
    >
      <View style={styles.photo}>
        {photo.url ? (
          <ProfileAvatarImage accessibilityLabel={tc("Avatar")} avatarUrl={photo.url} size={PHOTO - 8} />
        ) : photo.busy ? null : initial ? (
          <GText bold color={g.greenText} size={28}>
            {initial}
          </GText>
        ) : (
          <User color={g.greenText} size={40} />
        )}
        {photo.busy ? (
          <View style={styles.busy} testID="profile-info-photo-busy">
            <ActivityIndicator color={g.white} />
          </View>
        ) : null}
      </View>
      <View style={styles.badge} testID={photo.url ? "profile-info-photo-change" : "profile-info-photo-add"}>
        <BadgeIcon color={g.white} size={16} weight="bold" />
      </View>
    </MotionPressable>
  );
}

/** Band, then the white sheet's top: the photo, 12, the name, 8, the status pill, 4, the user ID with its copy button. */
export function ProfileInfoGuideHeader({
  initial,
  name,
  onBack,
  onCopyUserId,
  photo,
  statusLabel,
  userId,
}: {
  initial: string;
  name: string;
  onBack(): void;
  onCopyUserId(): void;
  photo: ProfileInfoPhoto;
  /** Already translated ("GoGoCash User"). */
  statusLabel: string;
  userId: string;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  return (
    <>
      <Band onBack={onBack} />
      <View style={styles.sheetTop}>
        <View style={styles.photoRow}>
          <Photo initial={initial} photo={photo} />
        </View>
        <GText accessibilityRole="header" bold size={22} style={styles.name}>
          {name}
        </GText>
        <View style={styles.pillRow}>
          <View style={styles.pill}>
            <View style={styles.dot} />
            <GText bold color={g.green} size={12}>
              {statusLabel}
            </GText>
          </View>
        </View>
        {userId ? (
          <View style={styles.idRow}>
            <GText color={g.ink2} size={14}>
              {tc(COPY.userId, { id: shortUserId(userId) })}
            </GText>
            <MotionPressable hoverLift={false} accessibilityLabel={tc(COPY.copyUserId)} accessibilityRole="button" onPress={onCopyUserId} style={styles.copy} testID="profile-info-copy-id">
              <Copy color={g.ink2} size={16} />
            </MotionPressable>
          </View>
        ) : null}
      </View>
    </>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    back: { left: 16, position: "absolute" },
    badge: {
      alignItems: "center",
      backgroundColor: g.button,
      borderColor: g.card,
      borderRadius: GUIDE_ROUND,
      borderWidth: 2,
      bottom: -4,
      height: BADGE,
      justifyContent: "center",
      position: "absolute",
      right: -4,
      width: BADGE,
    },
    band: { overflow: "hidden" },
    busy: { alignItems: "center", backgroundColor: g.dim, borderRadius: GUIDE_ROUND, bottom: 0, justifyContent: "center", left: 0, position: "absolute", right: 0, top: 0 },
    copy: { alignItems: "center", height: 44, justifyContent: "center", marginBottom: -12, marginLeft: -8, marginRight: -12, marginTop: -12, width: 44 },
    dot: { backgroundColor: g.green, borderRadius: GUIDE_ROUND, height: 6, width: 6 },
    idRow: { alignItems: "center", flexDirection: "row", justifyContent: "center", marginTop: 4 },
    name: { marginTop: 12, paddingHorizontal: 16, textAlign: "center" },
    photo: {
      alignItems: "center",
      backgroundColor: g.tint,
      borderColor: g.card,
      borderRadius: GUIDE_ROUND,
      borderWidth: 4,
      height: PHOTO,
      justifyContent: "center",
      overflow: "hidden",
      width: PHOTO,
    },
    photoHit: { height: PHOTO, width: PHOTO },
    photoRow: { alignItems: "center", marginTop: -56 },
    pill: { alignItems: "center", backgroundColor: g.tint, borderRadius: GUIDE_ROUND, flexDirection: "row", gap: 6, height: 24, paddingHorizontal: 10 },
    pillRow: { alignItems: "center", marginTop: 8 },
    sheetTop: { backgroundColor: g.page, borderTopLeftRadius: 24, borderTopRightRadius: 24, marginTop: -24, paddingTop: 24 },
  });
