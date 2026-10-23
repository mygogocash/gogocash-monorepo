import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_ROUND } from "@mobile/design/guide/guideTokens";
import {
  DiscordLogo,
  FacebookLogo,
  GithubLogo,
  HandPeace,
  InstagramLogo,
  LinkedinLogo,
  Sparkles,
  TelegramLogo,
  XLogo,
  YoutubeLogo,
  type IconComponent,
} from "@mobile/theme/icons";
import { useGuide } from "@mobile/design/guide/useGuide";

import type { CommunityId, CommunityItem } from "./settingsGuideModel";

/** Each channel's own colour and white mark, as drawn (a word where the icon set has no logo). */
const BRAND: Record<CommunityId, { color: string; mark: IconComponent | string }> = {
  facebook: { color: "#1877F2", mark: FacebookLogo },
  instagram: { color: "#E1306C", mark: InstagramLogo },
  line: { color: "#06C755", mark: "LINE" },
  youtube: { color: "#FF0000", mark: YoutubeLogo },
  x: { color: "#000000", mark: XLogo },
  telegram: { color: "#229ED9", mark: TelegramLogo },
  // Luma and QuestN have no brand colour of their own: a dark tile, like X's and GitHub's.
  luma: { color: "#1F2421", mark: Sparkles },
  linkedin: { color: "#0A66C2", mark: LinkedinLogo },
  discord: { color: "#5865F2", mark: DiscordLogo },
  questn: { color: "#1F2421", mark: "QN" },
  github: { color: "#181717", mark: GithubLogo },
  angellist: { color: "#000000", mark: HandPeace },
  crunchbase: { color: "#146AFF", mark: "cb" },
};

const PER_ROW = 5;
const COLUMN_GAP = 8;

function Mark({ id }: { id: CommunityId }) {
  const g = useGuide();
  const { color, mark: Mark } = BRAND[id];
  return (
    <View style={[styles.disc, { backgroundColor: color }]}>
      {typeof Mark === "string" ? (
        <GText bold color={g.white} size={12}>
          {Mark}
        </GText>
      ) : (
        <Mark color={g.white} size={26} weight="fill" />
      )}
    </View>
  );
}

/**
 * เข้าร่วมชุมชนของเรา (community as B): five to a row, 8 apart, 16 between
 * rows; a 52 brand disc over the 12 Ink name. A channel with an address is a
 * link; one without stays a picture until the owner gives its address.
 */
export function CommunityGrid({ items, onOpen }: { items: readonly CommunityItem[]; onOpen: (href: string) => void }) {
  const [width, setWidth] = useState(0);
  const itemWidth = width > 0 ? (width - COLUMN_GAP * (PER_ROW - 1)) / PER_ROW : undefined;
  return (
    <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={styles.grid} testID="settings-guide-community">
      {items.map((item) => {
        const body = (
          <>
            <Mark id={item.id} />
            <GText numberOfLines={1} size={12} style={styles.name}>
              {item.label}
            </GText>
          </>
        );
        const frame = [styles.item, itemWidth ? { width: itemWidth } : styles.itemFallback];
        const href = item.href;
        return href ? (
          <MotionPressable hoverLift={false} pressScale={motion.scale.tilePress} accessibilityLabel={item.label} accessibilityRole="link" key={item.id} onPress={() => onOpen(href)} style={frame}>
            {body}
          </MotionPressable>
        ) : (
          <View key={item.id} style={frame}>
            {body}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  disc: { alignItems: "center", borderRadius: GUIDE_ROUND, height: 52, justifyContent: "center", width: 52 },
  grid: { columnGap: COLUMN_GAP, flexDirection: "row", flexWrap: "wrap", rowGap: 16 },
  item: { alignItems: "center", gap: 6 },
  // Before the first layout pass: a fifth of the row less its share of the gaps.
  itemFallback: { width: "18%" },
  name: { textAlign: "center" },
});
