import { ScrollView, StyleSheet, Text, View } from "react-native";
import {
  screenContentStyle,
  screenStyle,
  space,
  type as typeScale,
  useThemedStyles,
  type AdminTheme,
} from "@admin/theme";

export type InfoSection = { heading?: string; body: string };

export type StaticInfoScreenProps = {
  title: string;
  sections: readonly InfoSection[];
};

/**
 * Shared shell for the prose-only screens (support, gogopass).
 *
 * On web these were `prose`-classed markup. There is no RN equivalent, and
 * translating each one into bespoke <Text> trees would duplicate the same
 * layout three times, so the content is data and the layout is here once.
 */
export function StaticInfoScreen({ title, sections }: StaticInfoScreenProps) {
  const styles = useThemedStyles(createStaticInfoStyles);
  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
      {sections.map((section, index) => (
        <View key={section.heading ?? String(index)} style={styles.section}>
          {section.heading ? (
            <Text style={styles.heading}>{section.heading}</Text>
          ) : null}
          <Text style={styles.body}>{section.body}</Text>
        </View>
      ))}
    </ScrollView>
  );
}

function createStaticInfoStyles(t: AdminTheme) {
  return StyleSheet.create({
    container: {
      ...screenContentStyle(t.layout.screenPadding, t.layout.maxContentWidth),
      ...screenStyle(t.colors),
      gap: space.lg,
    },
    title: { ...typeScale.screenTitle, color: t.colors.ink },
    section: { gap: space.xs },
    heading: { ...typeScale.subtitle, color: t.colors.ink },
    body: { ...typeScale.value, color: t.colors.inkMuted },
  });
}
