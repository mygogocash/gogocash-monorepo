import { useState, type ReactNode } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GuideSearch } from "@mobile/design/guide/GuideBlocks";
import { GuideButton, GuideRoundButton, GuideSection, GuideTextLink } from "@mobile/design/guide/GuideControls";
import { GuideSheet } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_EDGE, GUIDE_ROUND, GUIDE_SHADOW, guideButtonWords, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import { useCopy } from "@mobile/i18n/useCopy";
import { ArrowLeft, Bell, Check, Lock, Store } from "@mobile/theme/icons";

import { SettingsList, SettingsRow, SettingsSwitch, ValueCaret } from "../settings/SettingsGuideParts";
import { GOTOTRACK_GUIDE_COPY as COPY } from "./gototrackGuideCopy";
import { filterGoGoTrackShops, type GoGoTrackPageState, type GoGoTrackShop } from "./gototrackGuideModel";

/** One "Recently activated" row, its time already in words. */
export type GoGoTrackGuideRecentRow = { id: string; mark: string; name: string; time: string };

export type GoGoTrackGuideProps = {
  state: GoGoTrackPageState;
  /** The shops the page lists (supported shops for this build), A to Z. */
  shops: readonly GoGoTrackShop[];
  shopsLoading: boolean;
  onBack(): void;
  onGoLink(): void;
  onOpenShop(id: string): void;
  /** Loading the member's settings failed: try again. */
  onRetry(): void;
  turnOn: { busy: boolean; onPress(): void };
  allow: { denied: boolean; onClose(): void; onOpenSettings(): void; visible: boolean };
  reminder: { on: boolean; onToggle(): void };
  recent: readonly GoGoTrackGuideRecentRow[];
  onTurnOff(): void;
  /** The in-app activation nudge, shown on top while GoGoTrack is on. */
  nudge?: ReactNode;
};

/** How many shop marks the Off board draws before "+N shops". */
const MARKS_SHOWN = 3;

/** A shop's round mark: its first letter on the Tint (the design's brand colours are not in the shop data). */
function ShopMark({ mark, ring = false, size }: { mark: string; ring?: boolean; size: 32 | 36 | 40 }) {
  const g = useGuide();
  return (
    <View
      style={{
        alignItems: "center",
        backgroundColor: g.tint,
        borderColor: g.card,
        borderRadius: GUIDE_ROUND,
        borderWidth: ring ? 2 : 0,
        height: size,
        justifyContent: "center",
        width: size,
      }}
    >
      <GText bold color={g.greenText} size={size === 40 ? 14 : 12}>
        {mark}
      </GText>
    </View>
  );
}

function Header({ onBack }: { onBack(): void }) {
  const styles = useGuideStyles(createStyles);
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.header, { paddingTop: insets.top + 12 }]} testID="gototrack-guide-header">
      <GuideRoundButton accessibilityLabel={tc(COPY.back)} icon={ArrowLeft} onPress={onBack} />
      <GText accessibilityRole="header" bold size={16}>
        GoGoTrack
      </GText>
    </View>
  );
}

/** The design's picture: GoGoCash's ask, as it appears when Shopee opens. */
function ExamplePrompt() {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  return (
    <View accessibilityLabel={tc(COPY.exampleLabel)} accessibilityRole="image" accessible style={styles.example}>
      <View style={styles.exampleCard}>
        <View style={styles.exampleMark}>
          <GText bold color={g.white} size={16} style={guideButtonWords()}>
            G
          </GText>
        </View>
        <View style={styles.grow}>
          <GText bold size={14}>
            {tc(COPY.exampleTitle)}
          </GText>
          <GText color={g.ink2} size={12}>
            {tc(COPY.exampleLine)}
          </GText>
        </View>
        <View style={styles.examplePill}>
          <GText bold color={g.white} size={12} style={guideButtonWords()}>
            {tc(COPY.exampleButton)}
          </GText>
        </View>
      </View>
    </View>
  );
}

function OffBoard({ onSeeShops, shops }: { onSeeShops(): void; shops: readonly GoGoTrackShop[] }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const steps = [COPY.step1, COPY.step2, COPY.step3];
  const marks = shops.slice(0, MARKS_SHOWN);
  const more = shops.length - marks.length;
  return (
    <View style={styles.board} testID="gototrack-guide-off">
      <ExamplePrompt />
      <View style={styles.titleBlock}>
        <GText accessibilityRole="header" bold size={22}>
          {tc(COPY.offTitle)}
        </GText>
        <GText color={g.ink2} size={16}>
          {tc(COPY.offBody)}
        </GText>
      </View>
      <View style={styles.steps}>
        {steps.map((step, index) => (
          <View key={step} style={styles.step}>
            <View style={styles.stepDisc}>
              <GText bold color={g.white} size={14}>
                {String(index + 1)}
              </GText>
            </View>
            <GText size={14} style={styles.grow}>
              {tc(step)}
            </GText>
          </View>
        ))}
      </View>
      <View style={styles.privacy}>
        <Lock color={g.ink2} size={20} />
        <GText color={g.ink2} size={14} style={styles.grow}>
          {tc(COPY.privacy)}
        </GText>
      </View>
      <View style={styles.shopsRow}>
        <View style={styles.marks}>
          {marks.map((shop, index) => (
            <View key={shop.id} style={index === 0 ? null : styles.markOverlap}>
              <ShopMark mark={shop.mark} ring size={32} />
            </View>
          ))}
          {more > 0 ? (
            <GText color={g.ink2} size={14} style={styles.moreShops}>
              {tc(COPY.moreShops, { count: more })}
            </GText>
          ) : null}
        </View>
        <GuideTextLink label={tc(COPY.seeShops)} onPress={onSeeShops} />
      </View>
    </View>
  );
}

function AllowSheet({ allow }: { allow: GoGoTrackGuideProps["allow"] }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  return (
    <GuideSheet onClose={allow.onClose} testID="gototrack-guide-allow" title={tc(COPY.allowTitle)} visible={allow.visible}>
      <GText color={g.ink2} size={16}>
        {tc(COPY.allowBody)}
      </GText>
      <View accessibilityLabel={tc(COPY.allowPictureLabel)} accessibilityRole="image" accessible style={styles.picture}>
        <GText bold color={g.ink2} size={12}>
          {tc(COPY.allowPictureTitle)}
        </GText>
        <View style={styles.pictureRow}>
          <View style={styles.pictureMark}>
            <GText bold color={g.white} size={14} style={guideButtonWords()}>
              G
            </GText>
          </View>
          <GText bold size={14} style={styles.grow}>
            GoGoCash
          </GText>
        </View>
        <View style={styles.pictureRow}>
          <GText size={14} style={styles.grow}>
            {tc(COPY.allowSwitch)}
          </GText>
          <SettingsSwitch dim={false} on />
        </View>
      </View>
      {allow.denied ? (
        <View accessibilityLiveRegion="polite" accessibilityRole="alert" style={styles.denied} testID="gototrack-guide-allow-denied">
          <GText bold color={g.amber} size={14}>
            {tc(COPY.allowDenied)}
          </GText>
        </View>
      ) : null}
      <View style={styles.footerWords}>
        <GuideButton label={tc(COPY.allowButton)} onPress={allow.onOpenSettings} testID="gototrack-guide-open-settings" />
        <GText color={g.ink3} size={12} style={styles.center}>
          {tc(COPY.allowPrivacy)}
        </GText>
      </View>
    </GuideSheet>
  );
}

function OnBoard({
  nudge,
  onSeeShops,
  recent,
  reminder,
  shopCount,
}: {
  nudge?: ReactNode;
  onSeeShops(): void;
  recent: readonly GoGoTrackGuideRecentRow[];
  reminder: GoGoTrackGuideProps["reminder"];
  shopCount: number;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  return (
    <View style={styles.board} testID="gototrack-guide-on">
      {nudge}
      <View style={styles.status}>
        <View style={styles.statusDisc}>
          <Check color={g.white} size={24} weight="bold" />
        </View>
        <View style={styles.grow}>
          <GText accessibilityRole="header" bold color={g.greenText} size={20}>
            {tc(COPY.onTitle)}
          </GText>
          {shopCount > 0 ? (
            <GText color={g.greenText} size={14}>
              {tc(COPY.onBody, { count: shopCount })}
            </GText>
          ) : null}
        </View>
      </View>
      <SettingsList>
        <SettingsRow
          accessibilityRole="switch"
          checked={reminder.on}
          end={<SettingsSwitch dim={false} on={reminder.on} />}
          icon={Bell}
          label={tc(COPY.remind)}
          onPress={reminder.onToggle}
          sub={tc(COPY.remindSub)}
          testID="gototrack-guide-remind"
        />
        <SettingsRow
          end={<ValueCaret value={shopCount > 0 ? String(shopCount) : undefined} />}
          icon={Store}
          label={tc(COPY.shops)}
          last
          onPress={onSeeShops}
          testID="gototrack-guide-shops-row"
        />
      </SettingsList>
      {recent.length > 0 ? (
        <GuideSection testID="gototrack-guide-recent" title={tc(COPY.recent)}>
          {recent.map((row) => (
            <View key={row.id} style={styles.recentRow}>
              <ShopMark mark={row.mark} size={36} />
              <View style={styles.grow}>
                <GText bold size={14}>
                  {row.name}
                </GText>
                <GText color={g.ink3} size={12}>
                  {row.time}
                </GText>
              </View>
              <GText bold color={g.greenText} size={14}>
                {tc(COPY.activated)}
              </GText>
            </View>
          ))}
        </GuideSection>
      ) : null}
    </View>
  );
}

/** The amber note: reminders coming soon (store builds), or GoGoTrack paused by the server. */
function AmberNote({ body, testID, title }: { body: string; testID: string; title: string }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <View style={styles.amber} testID={testID}>
      <GText bold color={g.amber} size={16}>
        {title}
      </GText>
      <GText color={g.amber} size={14}>
        {body}
      </GText>
    </View>
  );
}

/** The searchable shop list: the store build's page body, and the Supported shops sheet. */
function ShopList({
  loading,
  onOpenShop,
  shops,
}: {
  loading: boolean;
  onOpenShop(id: string): void;
  shops: readonly GoGoTrackShop[];
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const [query, setQuery] = useState("");
  const shown = filterGoGoTrackShops(shops, query);
  return (
    <View style={styles.shopList}>
      <GuideSearch onChange={setQuery} placeholder={tc(COPY.search)} value={query} />
      <GText bold color={g.ink2} size={14}>
        {tc(COPY.shopsCount, { count: shops.length })}
      </GText>
      {loading ? (
        <ActivityIndicator accessibilityLabel={tc(COPY.loading)} color={g.ink3} size="small" />
      ) : shops.length === 0 ? (
        <GText color={g.ink2} size={14}>
          {tc(COPY.noShops)}
        </GText>
      ) : shown.length === 0 ? (
        <GText color={g.ink2} size={14}>
          {tc(COPY.noMatch)}
        </GText>
      ) : (
        <View>
          {shown.map((shop) => (
            <MotionPressable
              hoverLift={false}
              pressScale={motion.scale.subtlePress}
              accessibilityRole="link"
              key={shop.id}
              onPress={() => onOpenShop(shop.id)}
              pressedTint={g.surface}
              style={styles.shopRow}
            >
              <ShopMark mark={shop.mark} size={40} />
              <GText bold numberOfLines={1} size={16} style={styles.grow}>
                {shop.name}
              </GText>
              {shop.rate ? (
                <GText bold color={g.greenText} size={14}>
                  {tc(COPY.rate, { rate: shop.rate })}
                </GText>
              ) : null}
            </MotionPressable>
          ))}
        </View>
      )}
    </View>
  );
}

/** "Turn off GoGoTrack": a quiet Line-edged pill, centred, so it never competes with the page. */
function QuietButton({ label, onPress, testID }: { label: string; onPress(): void; testID: string }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <MotionPressable
      hoverLift={false}
      pressScale={motion.scale.subtlePress}
      accessibilityLabel={label}
      accessibilityRole="button"
      onPress={onPress}
      pressedTint={g.surface}
      style={styles.quiet}
      testID={testID}
    >
      <GText bold size={14}>
        {label}
      </GText>
    </MotionPressable>
  );
}

/**
 * The GoGoTrack page (design approved 2026-10-23): one page with one clear
 * call to action. Off turns it on (Android then asks for Usage Access, the
 * sheet explains that screen); On shows the reminder switch, the shops,
 * recent activations and a quiet Turn off; a store build lists the shops and
 * sends the member to GoGoLink. Loading is quiet; a paused server says so.
 */
export function GoGoTrackGuide(props: GoGoTrackGuideProps) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const [shopsOpen, setShopsOpen] = useState(false);
  const { state } = props;
  const openShop = (id: string) => {
    setShopsOpen(false);
    props.onOpenShop(id);
  };

  let body: ReactNode;
  let footer: ReactNode = null;
  if (state === "loading") {
    body = (
      <View style={styles.loading} testID="gototrack-guide-loading">
        <ActivityIndicator accessibilityLabel={tc(COPY.loading)} color={g.ink3} size="small" />
      </View>
    );
  } else if (state === "error") {
    body = (
      <View style={styles.loading} testID="gototrack-guide-error">
        <GText color={g.ink2} size={16} style={styles.center}>
          {tc(COPY.loadFailed)}
        </GText>
      </View>
    );
    footer = <GuideButton label={tc(COPY.retry)} onPress={props.onRetry} testID="gototrack-guide-retry" />;
  } else if (state === "unavailable") {
    body = <AmberNote body={tc(COPY.pausedBody)} testID="gototrack-guide-paused" title={tc(COPY.pausedTitle)} />;
    footer = <GuideButton haptic="navigate" label={tc(COPY.goLink)} onPress={props.onGoLink} testID="gototrack-guide-golink" />;
  } else if (state === "catalog") {
    body = (
      <View style={styles.board} testID="gototrack-guide-catalog">
        <AmberNote body={tc(COPY.soonBody)} testID="gototrack-guide-soon" title={tc(COPY.soonTitle)} />
        <ShopList loading={props.shopsLoading} onOpenShop={props.onOpenShop} shops={props.shops} />
      </View>
    );
    footer = <GuideButton haptic="navigate" label={tc(COPY.goLink)} onPress={props.onGoLink} testID="gototrack-guide-golink" />;
  } else if (state === "on") {
    body = (
      <OnBoard
        nudge={props.nudge}
        onSeeShops={() => setShopsOpen(true)}
        recent={props.recent}
        reminder={props.reminder}
        shopCount={props.shops.length}
      />
    );
    footer = <QuietButton label={tc(COPY.turnOff)} onPress={props.onTurnOff} testID="gototrack-guide-turn-off" />;
  } else {
    body = <OffBoard onSeeShops={() => setShopsOpen(true)} shops={props.shops} />;
    footer = (
      <View style={styles.footerWords}>
        <GuideButton label={tc(COPY.turnOn)} loading={props.turnOn.busy} onPress={props.turnOn.onPress} testID="gototrack-guide-turn-on" />
        <GText color={g.ink3} size={12} style={styles.center}>
          {tc(COPY.turnOnNote)}
        </GText>
      </View>
    );
  }

  return (
    <View style={styles.screen} testID="gototrack-guide-screen">
      <Header onBack={props.onBack} />
      <ScrollView contentContainerStyle={styles.scroll} style={styles.grow}>
        {body}
      </ScrollView>
      {footer ? (
        <View style={[state === "on" ? styles.bottomQuiet : styles.bottomBar, { paddingBottom: insets.bottom + (state === "on" ? 28 : 24) }]}>
          {footer}
        </View>
      ) : null}
      {state === "off" ? <AllowSheet allow={props.allow} /> : null}
      <GuideSheet fromTop={120} onClose={() => setShopsOpen(false)} testID="gototrack-guide-shops" title={tc(COPY.shops)} visible={shopsOpen}>
        <ShopList loading={props.shopsLoading} onOpenShop={openShop} shops={props.shops} />
      </GuideSheet>
    </View>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    amber: { backgroundColor: g.amberBg, borderRadius: 16, gap: 4, paddingHorizontal: 16, paddingVertical: 14 },
    board: { gap: 20 },
    bottomBar: { backgroundColor: g.card, borderTopColor: g.line, borderTopWidth: 1, paddingHorizontal: GUIDE_EDGE, paddingTop: 12 },
    bottomQuiet: { alignItems: "center", paddingHorizontal: GUIDE_EDGE, paddingTop: 12 },
    center: { textAlign: "center" },
    denied: { backgroundColor: g.amberBg, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10 },
    example: { alignItems: "center", backgroundColor: g.tint, borderRadius: 20, height: 168, justifyContent: "center", paddingHorizontal: 16 },
    exampleCard: {
      alignItems: "center",
      backgroundColor: g.card,
      borderRadius: 16,
      flexDirection: "row",
      gap: 12,
      maxWidth: 300,
      paddingHorizontal: 14,
      paddingVertical: 12,
      width: "100%",
      ...GUIDE_SHADOW.button,
    },
    exampleMark: { alignItems: "center", backgroundColor: g.button, borderRadius: 10, height: 36, justifyContent: "center", width: 36 },
    examplePill: { alignItems: "center", backgroundColor: g.button, borderRadius: GUIDE_ROUND, height: 32, justifyContent: "center", paddingHorizontal: 12 },
    footerWords: { gap: 8 },
    grow: { flex: 1, minWidth: 0 },
    header: { alignItems: "center", flexDirection: "row", gap: 8, paddingHorizontal: GUIDE_EDGE },
    loading: { alignItems: "center", paddingVertical: 64 },
    markOverlap: { marginLeft: -8 },
    marks: { alignItems: "center", flexDirection: "row", flexShrink: 1 },
    moreShops: { marginLeft: 8 },
    picture: { backgroundColor: g.surface, borderRadius: 16, gap: 10, padding: 14 },
    pictureMark: { alignItems: "center", backgroundColor: g.button, borderRadius: 9, height: 32, justifyContent: "center", width: 32 },
    pictureRow: { alignItems: "center", backgroundColor: g.card, borderRadius: 12, flexDirection: "row", gap: 12, padding: 12 },
    privacy: { alignItems: "flex-start", backgroundColor: g.surface, borderRadius: 14, flexDirection: "row", gap: 10, paddingHorizontal: 14, paddingVertical: 12 },
    quiet: { alignItems: "center", backgroundColor: g.card, borderColor: g.lineStrong, borderRadius: GUIDE_ROUND, borderWidth: 1, height: 44, justifyContent: "center", paddingHorizontal: 20 },
    recentRow: { alignItems: "center", flexDirection: "row", gap: 12 },
    screen: { backgroundColor: g.page, flex: 1 },
    scroll: { padding: GUIDE_EDGE, paddingBottom: 32 },
    shopList: { gap: 16 },
    shopRow: { alignItems: "center", borderBottomColor: g.line, borderBottomWidth: 1, flexDirection: "row", gap: 12, paddingVertical: 10 },
    shopsRow: { alignItems: "center", flexDirection: "row", gap: 8, justifyContent: "space-between" },
    status: { alignItems: "center", backgroundColor: g.tint, borderColor: g.tintEdge, borderRadius: 20, borderWidth: 1, flexDirection: "row", gap: 14, padding: 18 },
    statusDisc: { alignItems: "center", backgroundColor: g.green, borderRadius: GUIDE_ROUND, height: 48, justifyContent: "center", width: 48 },
    step: { alignItems: "center", flexDirection: "row", gap: 12 },
    stepDisc: { alignItems: "center", backgroundColor: g.solid, borderRadius: GUIDE_ROUND, height: 28, justifyContent: "center", width: 28 },
    steps: { gap: 12 },
    titleBlock: { gap: 6 },
  });
