import { StyleSheet, View } from "react-native";

import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { QuestListCard as QuestListCardView } from "@mobile/components/QuestListCard";
import { useCopy } from "@mobile/i18n/useCopy";
import type { QuestListCard } from "@mobile/quest/questListMapper";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { spacing, typography } from "@mobile/theme/tokens";
import { Text } from "@mobile/theme/AppText";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

/**
 * The quest chooser — the only new screen in the sponsor-quest work.
 *
 * It exists solely because more than one quest can now be live at once. With a
 * single quest running the Quest tab still opens that quest directly, so this
 * screen is not on the path anyone walks in a normal month.
 *
 * Presentational on purpose: the route owns the fetch and the routing decision,
 * which keeps this testable without a network and keeps the "list or quest?"
 * rule in one place instead of two.
 */
export type CustomerQuestListScreenProps = {
  cards: readonly QuestListCard[];
  /** Ordinal place per quest ("4th"), for the quests we know one for. */
  rankByQuestId?: Readonly<Record<string, string>>;
  onOpenQuest?: (questId: string) => void;
  onRefresh?: () => Promise<unknown> | unknown;
};

export function CustomerQuestListScreen({
  cards,
  rankByQuestId,
  onOpenQuest,
  onRefresh,
}: CustomerQuestListScreenProps) {
  const styles = useThemedStyles(createStyles);
  const tc = useCopy();

  return (
    <AccountPageShell
      activeRouteId="quest"
      onRefresh={onRefresh}
      tabletContentMode="fluid"
      title={tc("Quest")}
    >
      <Text style={styles.caption}>
        {tc("{count} quests running now", { count: cards.length })}
      </Text>
      <View style={styles.list}>
        {cards.map((card) => (
          <QuestListCardView
            card={card}
            key={card.questId}
            onPress={() => onOpenQuest?.(card.questId)}
            rankLabel={rankByQuestId?.[card.questId]}
          />
        ))}
      </View>
    </AccountPageShell>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    caption: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: typography.captionLineHeight,
    },
    list: {
      gap: spacing.sm,
      marginTop: spacing.sm,
    },
  });
