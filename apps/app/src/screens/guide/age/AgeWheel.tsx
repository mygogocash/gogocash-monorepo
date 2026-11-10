import { useEffect, useMemo, useRef } from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";

import { GText } from "@mobile/design/guide/GuideText";
import { type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import {
  daysInMonth,
  monthLabel,
  wheelPick,
  wheelYears,
  yearLabel,
  type BirthParts,
} from "./ageWheelModel";

/** As drawn: 5 rows of 40, the middle one picked on a Surface band. */
const ROW = 40;
const VISIBLE = 5;
const PAD = ROW * Math.floor(VISIBLE / 2);
const isWeb = Platform.OS === "web";
const WEB_SCROLL_END_MS = 120;

type Item = { label: string; value: number };

/**
 * The day / month / year wheel (age check, design B). Scrolling snaps to a
 * row; tapping a row picks it too (and is what screen readers and tests use).
 */
export function AgeWheel({
  onChange,
  value,
}: {
  onChange(next: BirthParts): void;
  value: BirthParts;
}) {
  const styles = useGuideStyles(createStyles);
  const tc = useCopy();
  const locale = useActiveLocale();
  const years = useMemo(() => wheelYears(new Date()), []);
  const days = Array.from({ length: daysInMonth(value.year, value.month) }, (_, index) => ({
    label: String(index + 1),
    value: index + 1,
  }));
  const months = Array.from({ length: 12 }, (_, month) => ({
    label: monthLabel(month, locale),
    value: month,
  }));
  const yearItems = years.map((year) => ({ label: yearLabel(year, locale), value: year }));

  return (
    <View>
      <View style={styles.heads}>
        <Head flex={1} words={tc("Day")} />
        <Head flex={2} words={tc("Month")} />
        <Head flex={1.4} words={tc("Year")} />
      </View>
      <View style={styles.wheel}>
        <View style={styles.band} />
        <Column flex={1} items={days} name="day" onPick={(day) => onChange(wheelPick(value, { day }))} picked={value.day} />
        <Column flex={2} items={months} name="month" onPick={(month) => onChange(wheelPick(value, { month }))} picked={value.month} />
        <Column flex={1.4} items={yearItems} name="year" onPick={(year) => onChange(wheelPick(value, { year }))} picked={value.year} />
      </View>
    </View>
  );
}

function Head({ flex, words }: { flex: number; words: string }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <View style={[styles.head, { flex }]}>
      <GText bold color={g.ink3} size={12}>
        {words}
      </GText>
    </View>
  );
}

function Column({
  flex,
  items,
  name,
  onPick,
  picked,
}: {
  flex: number;
  items: readonly Item[];
  name: string;
  onPick(value: number): void;
  picked: number;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const scrollRef = useRef<ScrollView>(null);
  const webScrollEnd = useRef<ReturnType<typeof setTimeout> | null>(null);
  const index = Math.max(0, items.findIndex((item) => item.value === picked));

  useEffect(() => {
    scrollRef.current?.scrollTo({ animated: false, y: index * ROW });
  }, [index]);

  useEffect(
    () => () => {
      if (webScrollEnd.current) clearTimeout(webScrollEnd.current);
    },
    [],
  );

  /*
   * A wheel is a picker: the value changes once, when a row is picked (a tap) or
   * when a scroll settles on a new one, so that is the one tick (#6058). Rows
   * passing under the band while it spins are scrolling, which is silent, and
   * settling back on the picked row or tapping it changes nothing.
   */
  const pick = (next: number) => {
    if (next !== picked) playHaptic("segmentChange");
    onPick(next);
  };

  const settle = (offsetY: number) => {
    const row = Math.min(items.length - 1, Math.max(0, Math.round(offsetY / ROW)));
    if (items[row] && items[row].value !== picked) pick(items[row].value);
  };
  const settleEvent = (event: NativeSyntheticEvent<NativeScrollEvent>) =>
    settle(event.nativeEvent.contentOffset.y);

  // react-native-web ignores snapToInterval and does not reliably fire the
  // drag / momentum-end events (as HomeV2HeroCarousel): settle once scrolling stops.
  const onWebScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const offsetY = event.nativeEvent.contentOffset.y;
    if (webScrollEnd.current) clearTimeout(webScrollEnd.current);
    webScrollEnd.current = setTimeout(() => settle(offsetY), WEB_SCROLL_END_MS);
  };

  return (
    <ScrollView
      contentContainerStyle={styles.track}
      decelerationRate="fast"
      nestedScrollEnabled
      onMomentumScrollEnd={settleEvent}
      onScroll={isWeb ? onWebScroll : undefined}
      onScrollEndDrag={settleEvent}
      ref={scrollRef}
      scrollEventThrottle={16}
      showsVerticalScrollIndicator={false}
      snapToInterval={ROW}
      style={[styles.column, { flex }, isWeb ? webSnapTrack : null]}
      testID={`age-wheel-${name}`}
    >
      {items.map((item, row) => {
        const away = Math.abs(row - index);
        const on = away === 0;
        return (
          <Pressable
            accessibilityLabel={item.label}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            // RN Web does not turn accessibilityState into aria-selected (as GuideSegmented).
            aria-selected={on}
            key={item.value}
            onPress={() => pick(item.value)}
            style={[styles.row, isWeb ? webSnapRow : null, { opacity: away >= 2 ? 0.45 : 1 }]}
            testID={`age-wheel-${name}-${item.value}`}
          >
            <GText
              bold={on}
              color={on ? g.ink : away === 1 ? g.ink2 : g.ink3}
              numberOfLines={1}
              size={on ? 20 : 16}
            >
              {item.label}
            </GText>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

/* Web-only CSS snapping: each row settles on the middle band. */
const webSnapTrack = { scrollSnapType: "y mandatory" } as unknown as object;
const webSnapRow = { scrollSnapAlign: "center" } as unknown as object;

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    band: {
      backgroundColor: g.surface,
      borderRadius: 12,
      height: ROW,
      left: 0,
      pointerEvents: "none",
      position: "absolute",
      right: 0,
      top: PAD,
    },
    column: { height: ROW * VISIBLE },
    head: { alignItems: "center" },
    heads: { flexDirection: "row", marginBottom: 4, paddingHorizontal: 8 },
    row: { alignItems: "center", height: ROW, justifyContent: "center" },
    track: { paddingVertical: PAD },
    wheel: { flexDirection: "row", height: ROW * VISIBLE, paddingHorizontal: 8 },
  });
