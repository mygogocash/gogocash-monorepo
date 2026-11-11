import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GuideButton, GuideRoundButton } from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_ROUND, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";
import { GOTOTRACK_MERCHANT_COPY } from "@mobile/gototrack/merchantPageCopy";
import { useCopy } from "@mobile/i18n/useCopy";
import { ArrowLeft, ShieldCheck, Store } from "@mobile/theme/icons";

import { GOTOTRACK_GUIDE_COPY as GUIDE_COPY } from "./gototrackGuideCopy";

export type GoGoTrackMerchantGuideProps = {
  merchantName: string;
  mark: string;
  catalogStatus: string;
  remindersBody: string;
  evidenceBody: string;
  /** When set, the cashback session starts in GoGoLink before the shop opens. */
  startWithGoLink: boolean;
  onBack(): void;
  onOverview(): void;
  onGoLink(): void;
};

/**
 * Phone + automatic shop page built from approved guideGoGoTrack pieces
 * (#3674). Presentation only — CustomerGoGoTrackScreen keeps the supported-
 * shop check and cashback session start decisions.
 */
export function GoGoTrackMerchantGuide({
  catalogStatus,
  evidenceBody,
  mark,
  merchantName,
  onBack,
  onGoLink,
  onOverview,
  remindersBody,
  startWithGoLink,
}: GoGoTrackMerchantGuideProps) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const insets = useSafeAreaInsets();

  return (
    <View
      style={[styles.root, { paddingBottom: insets.bottom + 24, paddingTop: insets.top + 12 }]}
      testID="gototrack-merchant-guide"
    >
      <View style={styles.header}>
        <GuideRoundButton
          accessibilityLabel={tc(GUIDE_COPY.back)}
          icon={ArrowLeft}
          onPress={onBack}
        />
        <GText accessibilityRole="header" bold size={16}>
          GoGoTrack
        </GText>
      </View>

      <View style={styles.board}>
        <View style={styles.hero}>
          <View style={styles.mark}>
            <GText bold color={g.greenText} size={16}>
              {mark}
            </GText>
          </View>
          <GText accessibilityRole="header" bold numberOfLines={2} size={22}>
            {merchantName}
          </GText>
        </View>

        <InfoBlock
          body={catalogStatus}
          icon={ShieldCheck}
          title="Catalog status"
        />
        <InfoBlock
          body={remindersBody}
          icon={Store}
          title={GOTOTRACK_MERCHANT_COPY.reminders}
        />
        <InfoBlock
          body={evidenceBody}
          icon={ShieldCheck}
          title="Cashback evidence"
        />
      </View>

      <View style={styles.footer}>
        {startWithGoLink ? (
          <GuideButton
            haptic="navigate"
            label={tc("Start with GoGoLink")}
            onPress={onGoLink}
            testID="gototrack-merchant-golink"
          />
        ) : null}
        <GuideButton
          kind="outline"
          label={tc("GoGoTrack overview")}
          onPress={onOverview}
          testID="gototrack-merchant-overview"
        />
      </View>
    </View>
  );
}

function InfoBlock({
  body,
  icon: Icon,
  title,
}: {
  body: string;
  icon: typeof ShieldCheck;
  title: string;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  return (
    <View style={styles.info}>
      <View style={styles.infoDisc}>
        <Icon color={g.greenText} size={20} />
      </View>
      <View style={styles.grow}>
        <GText bold numberOfLines={1} size={14}>
          {tc(title)}
        </GText>
        <GText color={g.ink2} size={14}>
          {tc(body)}
        </GText>
      </View>
    </View>
  );
}

function createStyles(g: GuidePalette) {
  return StyleSheet.create({
    root: {
      backgroundColor: g.page,
      flex: 1,
      gap: 20,
      paddingHorizontal: 20,
    },
    header: {
      alignItems: "center",
      flexDirection: "row",
      gap: 12,
      minHeight: 44,
    },
    board: {
      flex: 1,
      gap: 16,
    },
    hero: {
      alignItems: "center",
      flexDirection: "row",
      gap: 12,
    },
    mark: {
      alignItems: "center",
      backgroundColor: g.tint,
      borderRadius: GUIDE_ROUND,
      height: 48,
      justifyContent: "center",
      width: 48,
    },
    info: {
      alignItems: "flex-start",
      flexDirection: "row",
      gap: 12,
    },
    infoDisc: {
      alignItems: "center",
      backgroundColor: g.surface,
      borderRadius: GUIDE_ROUND,
      height: 40,
      justifyContent: "center",
      width: 40,
    },
    grow: {
      flex: 1,
      gap: 4,
      minWidth: 0,
    },
    footer: {
      gap: 12,
    },
  });
}
