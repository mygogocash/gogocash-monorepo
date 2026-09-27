import {
  SUPPORT_TOPICS,
  type SupportContextType,
  type SupportSelfServeOutcome,
  type SupportTopic,
} from "@gogocash/contracts";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FlatList,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import logoMarkImage from "../../../../../assets/nav/logo.png";
import {
  newestIncomingMessageId,
  useSupportChatThread,
  type SupportChatThread,
} from "@mobile/chat/supportChatResource";
import {
  clearHeldSupportContext,
  heldSupportContext,
} from "@mobile/chat/supportChatContextHandoff";
import {
  parseSupportContextParam,
  shouldAttachLinkedContext,
} from "@mobile/chat/supportChatLinks";
import {
  trackSupportChatOpened,
  trackSupportSelfServeOutcome,
  trackSupportTopicSelected,
} from "@mobile/chat/supportChatTelemetry";
import { openExternalUrl } from "@mobile/components/openExternalUrl";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { announcePolitely } from "@mobile/components/v2/chat/announcePolitely";
import { ChatComposerV2, type ChatComposerInput } from "@mobile/components/v2/chat/ChatComposerV2";
import { ChatSheetV2 } from "@mobile/components/v2/chat/ChatSheetV2";
import { ContextCardV2 } from "@mobile/components/v2/chat/ContextCardV2";
import { DateChipV2 } from "@mobile/components/v2/chat/DateChipV2";
import { MessageBubbleV2, useChatAppear } from "@mobile/components/v2/chat/MessageBubbleV2";
import { ScrollToLatestV2 } from "@mobile/components/v2/chat/ScrollToLatestV2";
import { SupportWelcomeHeaderV2 } from "@mobile/components/v2/chat/SupportWelcomeHeaderV2";
import { SystemLineV2 } from "@mobile/components/v2/chat/SystemLineV2";
import { TopicChipsV2, type TopicChip } from "@mobile/components/v2/chat/TopicChipsV2";
import { chatSurfaces, CHAT_GROUP_GAP, CHAT_ITEM_GAP } from "@mobile/components/v2/chat/chatTokens";
import { ShimmerBlock } from "@mobile/components/v2/ShimmerBlock";
import { V2HeaderCircleButton } from "@mobile/components/v2/shops/SearchPillV2";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import { useQuestRouteRefreshActive } from "@mobile/quest/useQuestRouteRefreshActive";
import { Text } from "@mobile/theme/AppText";
import { AlertCircle, BadgeCheck, ChevronLeft, WifiOff } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2StatusTone, v2Surfaces } from "@mobile/theme/v2Tokens";
import { resolveChatEntryPoint } from "@mobile/screens/v2/activity/messages/activityMessagesModel";
import { SupportContextPickerSheetV2 } from "@mobile/screens/v2/activity/support/SupportContextPickerSheetV2";
import type { SupportContextOption } from "@mobile/screens/v2/activity/support/supportContextOptions";
import {
  buildSupportThreadRows,
  formatSupportDate,
  formatSupportTime,
  pickerForTopic,
  resolveComposerState,
  reuseUnchangedRows,
  supportActiveContext,
  supportContextViewHref,
  supportFailureReason,
  supportHoursCaption,
  supportIncomingSince,
  supportKeyboardLayout,
  supportNewRepliesLabel,
  supportPendingPicker,
  supportSelfServeChips,
  supportSourceStatus,
  supportTopicChipsVisible,
  supportTopicLabel,
  supportOutcomeLabel,
  SUPPORT_THREAD_BACK_HREF,
  unreadDividerMessageId,
  type SupportActiveContext,
  type SupportBubbleText,
  type SupportDelivery,
  type SupportThreadRow,
} from "@mobile/screens/v2/activity/support/supportThreadModel";

/** Within this many dp of the newest message counts as "at the bottom". */
const AT_BOTTOM_DP = 48;

type Translate = ReturnType<typeof useCopy>;

/** Whether the soft keyboard is up (iOS reports it as it starts to move, Android once it has). */
function useKeyboardVisible(): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const ios = Platform.OS === "ios";
    const show = Keyboard.addListener(ios ? "keyboardWillShow" : "keyboardDidShow", () => setVisible(true));
    const hide = Keyboard.addListener(ios ? "keyboardWillHide" : "keyboardDidHide", () => setVisible(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return visible;
}

function bubbleText(tc: Translate, text: SupportBubbleText): string {
  return text.kind === "raw" ? text.text : tc(text.english);
}

function deliveryLabel(tc: Translate, delivery: SupportDelivery | null): string | null {
  switch (delivery) {
    case "sending":
      return tc("Sending");
    case "waiting":
      return tc("Waiting to send");
    case "sent":
      return tc("Sent");
    case "seen":
      return tc("Seen");
    case "failed":
      return tc("Not sent");
    default:
      return null;
  }
}

/** "GoGoCash Support, 14:14: {text}, Seen" (plan §10.8). */
function rowLabel(
  tc: Translate,
  side: "out" | "in",
  time: string,
  message: string,
  delivery: SupportDelivery | null,
): string {
  const sender = side === "out" ? tc("You") : tc("GoGoCash Support");
  const base = tc("{sender}, {time}: {message}", { sender, time, message });
  const state = deliveryLabel(tc, delivery);
  return state ? `${base}, ${state}` : base;
}

function newRepliesText(tc: Translate, count: number): string {
  const label = supportNewRepliesLabel(count);
  return tc(label.english, label.values);
}

function contextTitle(tc: Translate, type: SupportContextType, shopName: string | null): string {
  if (type === "withdrawal") return tc("Withdrawal");
  return shopName ?? tc("Cashback claim");
}

/*
 * The member's support thread (`/wallet/support`, in-app support chat plan
 * §10.4–§10.10, S12). One thread per member, answered by GoGoCash Support
 * from the admin inbox; free on our own channel (never LINE or Messenger).
 *
 * - Header: back, logo, "GoGoCash Support", the configured hours or nothing.
 * - Newest at the bottom (inverted list); it follows new messages only when
 *   the member is already at the bottom, else a scroll-to-latest circle counts
 *   the replies that arrived.
 * - Topic chips on an empty or closed thread; claim / withdrawal pickers read
 *   the member's own records; "That answers it" / "I still need help" follow
 *   a status answer.
 * - Sending is optimistic; a lost connection queues in order; a failed
 *   message offers Retry (same key) or Delete (local only).
 * - The draft lives in this component's state only (never stored). The route
 *   is outside the session-replay allowlist, so none of this is recorded.
 */
export function SupportThreadScreenV2() {
  const tc = useCopy();
  const locale = useActiveLocale();
  const router = useRouter();
  const params = useLocalSearchParams<{ src?: string | string[]; context?: string | string[] }>();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const insets = useSafeAreaInsets();
  const keyboardVisible = useKeyboardVisible();
  const keyboardLayout = supportKeyboardLayout({
    bottomInset: insets.bottom,
    gap: v2Space.xs,
    keyboardVisible,
    platform: Platform.OS,
  });
  const live = useQuestRouteRefreshActive();
  const thread = useSupportChatThread({ enabled: true, live });
  const inputRef = useRef<ChatComposerInput>(null);
  const listRef = useRef<FlatList<SupportThreadRow>>(null);

  const [draft, setDraft] = useState("");
  const [picker, setPicker] = useState<SupportContextType | null>(null);
  const [failedId, setFailedId] = useState<string | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const atBottomRef = useRef(true);
  const [missed, setMissed] = useState(0);

  const { items, outbox, status } = thread;
  const state = thread.home?.thread?.state ?? null;
  const ready = status === "ready";

  // "Unread messages below": placed once, from the count at open.
  const [unreadBeforeId, setUnreadBeforeId] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (unreadBeforeId !== undefined || thread.unreadAtOpen === null) return;
    setUnreadBeforeId(unreadDividerMessageId(items, thread.unreadAtOpen));
  }, [items, thread.unreadAtOpen, unreadBeforeId]);

  // Rows whose content did not change keep their object, so the memoized
  // ThreadRow skips them: a new reply or a poll re-renders only what changed.
  const committedRowsRef = useRef<readonly SupportThreadRow[]>([]);
  const rows = useMemo(
    () =>
      reuseUnchangedRows(
        committedRowsRef.current,
        buildSupportThreadRows({
          items,
          outbox,
          unreadBeforeId: unreadBeforeId ?? null,
          nowMs: Date.now(),
          locale,
        }),
      ),
    [items, locale, outbox, unreadBeforeId],
  );
  useEffect(() => {
    committedRowsRef.current = rows;
  }, [rows]);
  const listData = useMemo(() => [...rows].reverse(), [rows]);
  const failureCodes = useMemo(() => {
    const codes = new Map<string, string>();
    for (const entry of outbox) if (entry.errorCode) codes.set(entry.clientMessageId, entry.errorCode);
    return codes;
  }, [outbox]);

  // Rows already on screen when the thread opened do not animate; later ones do.
  const shownKeysRef = useRef<Set<string> | null>(null);
  if (ready && shownKeysRef.current === null) {
    shownKeysRef.current = new Set(rows.map((row) => row.key));
  }
  const appears = useCallback(
    (key: string) =>
      shownKeysRef.current !== null && !shownKeysRef.current.has(key) && !thread.sentIds.has(key),
    [thread.sentIds],
  );
  useEffect(() => {
    if (!shownKeysRef.current) return;
    for (const row of rows) shownKeysRef.current.add(row.key);
  }, [rows]);

  // A contextual entry's `?context=missing_order:<id>` (S13), else the one a
  // signed-out landing held through login: validated here, ownership-checked
  // by the API when it is sent.
  const linkedContextParam = params.context;
  const [heldContext] = useState(heldSupportContext);
  const linkedContext = useMemo(
    () => parseSupportContextParam(linkedContextParam) ?? heldContext,
    [heldContext, linkedContextParam],
  );

  // support_chat_opened: once, when the thread first renders. `src` is then
  // cleared from the address: only its mapped entry point is ever reported,
  // and on web the raw string would otherwise ride along in every later URL
  // (the linked `?context=` is cleared below, once it is handled).
  const activeContext = supportActiveContext(items, state);
  const openedRef = useRef(false);
  const src = params.src;
  useEffect(() => {
    if (openedRef.current || !ready) return;
    openedRef.current = true;
    trackSupportChatOpened({
      entryPoint: resolveChatEntryPoint(src, "deep_link"),
      hasContext: activeContext !== null || linkedContext !== null,
    });
    if (src !== undefined) router.setParams({ src: undefined });
  }, [activeContext, linkedContext, ready, router, src]);

  // New replies (one poll can bring several): announced politely, in order,
  // at the bottom; each one counted on the scroll-to-latest circle when the
  // member has scrolled up.
  const newestIncoming = newestIncomingMessageId(items);
  const previousIncomingRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!ready) return;
    const previous = previousIncomingRef.current;
    previousIncomingRef.current = newestIncoming;
    if (previous === undefined || !newestIncoming || previous === newestIncoming) return;
    const arrived = supportIncomingSince(items, previous);
    if (arrived.length === 0) return;
    if (atBottomRef.current) {
      const bodies = arrived.map((message) => message.body?.trim()).filter(Boolean);
      if (bodies.length > 0) announcePolitely(`${tc("GoGoCash Support")}: ${bodies.join("\n")}`);
    } else {
      setMissed((count) => count + arrived.length);
    }
  }, [items, newestIncoming, ready, tc]);

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const bottom = event.nativeEvent.contentOffset.y <= AT_BOTTOM_DP;
    if (bottom === atBottomRef.current) return;
    atBottomRef.current = bottom;
    setAtBottom(bottom);
    if (bottom) setMissed(0);
  }, []);
  const scrollToLatest = useCallback(() => {
    listRef.current?.scrollToOffset({ animated: false, offset: 0 });
    atBottomRef.current = true;
    setAtBottom(true);
    setMissed(0);
  }, []);

  const send = thread.send;
  const composer = resolveComposerState(draft);
  const sendDraft = useCallback(() => {
    if (!resolveComposerState(draft).canSend) return;
    send({ kind: "text", body: draft.trim() });
    setDraft("");
    scrollToLatest();
  }, [draft, scrollToLatest, send]);

  const selectTopic = useCallback(
    (topic: SupportTopic) => {
      trackSupportTopicSelected(topic);
      send({ kind: "topic", topic });
      const next = pickerForTopic(topic);
      if (next) setPicker(next);
      else if (topic === "account" || topic === "other") inputRef.current?.focus();
      scrollToLatest();
    },
    [scrollToLatest, send],
  );
  const pickContext = useCallback(
    (type: SupportContextType, option: SupportContextOption) => {
      setPicker(null);
      send({ kind: "context", context: { type, ref_id: option.id } });
      scrollToLatest();
    },
    [scrollToLatest, send],
  );
  const answer = useCallback(
    (topic: SupportTopic, outcome: SupportSelfServeOutcome) => {
      trackSupportSelfServeOutcome({ topic, outcome });
      send({ kind: "self_serve_outcome", outcome });
      if (outcome === "need_help") inputRef.current?.focus();
      scrollToLatest();
    },
    [scrollToLatest, send],
  );
  const typeInstead = useCallback(() => {
    setPicker(null);
    inputRef.current?.focus();
  }, []);

  // The linked context attaches once the thread has loaded: a structured
  // `context` message (it keeps the thread out of the staff queue), whose card
  // appears when the API has checked the claim or withdrawal is the member's
  // own. The param is then cleared so neither a re-render nor Back resends it,
  // and the same card already on an open thread is not sent twice.
  const linkedHandledRef = useRef(false);
  useEffect(() => {
    if (linkedHandledRef.current || !ready || !linkedContext) return;
    linkedHandledRef.current = true;
    clearHeldSupportContext();
    if (linkedContextParam !== undefined) router.setParams({ context: undefined });
    if (!shouldAttachLinkedContext({ items, outbox, state, target: linkedContext })) return;
    send({ kind: "context", context: linkedContext });
    scrollToLatest();
  }, [items, linkedContext, linkedContextParam, outbox, ready, router, scrollToLatest, send, state]);

  const goBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace(SUPPORT_THREAD_BACK_HREF as never);
  }, [router]);
  // `navigate` returns to a screen already in the stack (e.g. `/wallet`) instead of stacking a copy.
  const openPath = useCallback((path: string) => router.navigate(path as never), [router]);

  // One identity across keystrokes and polls: the list's cells re-render only when a row's own
  // inputs change (its content, its failure code, the locale), never per parent render.
  const renderRow = useCallback(
    ({ item }: { readonly item: SupportThreadRow }) => (
      <ThreadRow
        appear={appears(item.key)}
        failureCode={
          (item.kind === "bubble" || item.kind === "context") && item.clientMessageId
            ? (failureCodes.get(item.clientMessageId) ?? null)
            : null
        }
        locale={locale}
        onFailedPress={setFailedId}
        onOpenPath={openPath}
        row={item}
      />
    ),
    [appears, failureCodes, locale, openPath],
  );

  if (status === "disabled" || status === "off") {
    // Support chat was switched off (flag, market slot or the API's 404).
    return <Redirect href={"/wallet" as never} />;
  }

  const hours = supportHoursCaption(thread.home?.support_hours);
  const topics = thread.home?.topics.length ? thread.home.topics : [...SUPPORT_TOPICS];
  const showTopics = ready && supportTopicChipsVisible(items, state, outbox.length);
  const selfServe = ready ? supportSelfServeChips(items, state, outbox.length) : null;
  const pending = ready && picker === null ? supportPendingPicker(items, outbox.length) : null;
  const failedEntry = failedId ? outbox.find((entry) => entry.clientMessageId === failedId) : undefined;

  return (
    <KeyboardAvoidingView
      behavior={keyboardLayout.behavior}
      style={[styles.root, { backgroundColor: surfaces.page }]}
      testID="support-thread-v2"
    >
      <View
        style={[
          styles.header,
          { borderBottomColor: surfaces.borderSubtle, paddingTop: insets.top + v2Space.xs },
        ]}
      >
        <V2HeaderCircleButton
          accessibilityLabel={tc("Back")}
          icon={ChevronLeft}
          onPress={goBack}
          testID="support-thread-back"
        />
        <View
          accessibilityElementsHidden
          aria-hidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.avatar, { backgroundColor: colors.primarySoft }]}
        >
          <Image alt="" source={logoMarkImage} style={styles.avatarLogo} />
        </View>
        <View style={styles.headerCopy}>
          <View style={styles.titleLine}>
            <Text
              accessibilityRole="header"
              numberOfLines={1}
              style={[styles.headerTitle, { color: surfaces.inkStrong }]}
            >
              {tc("GoGoCash Support")}
            </Text>
            <View accessibilityElementsHidden aria-hidden importantForAccessibility="no-hide-descendants">
              <BadgeCheck color={getServiceTone(colors, "shop").fg} size={16} weight="fill" />
            </View>
          </View>
          {hours ? (
            // Wraps rather than clipping: the configured hours come last, and in Thai
            // "Offline now" alone fills the line (and at 200% text, so does any label).
            <Text
              style={[styles.headerCaption, { color: v2StatusTone(colors, "neutral").fg }]}
              testID="support-thread-hours"
            >
              {hours.openNow
                ? tc("Support hours: {hours}", { hours: hours.label })
                : `${tc("Offline now")} · ${tc("Support hours: {hours}", { hours: hours.label })}`}
            </Text>
          ) : null}
        </View>
      </View>

      {ready && activeContext ? (
        <PinnedContext context={activeContext} locale={locale} onView={openPath} />
      ) : null}

      {ready && thread.offline ? (
        <View
          accessibilityLiveRegion="polite"
          accessibilityRole="alert"
          style={[styles.offline, { backgroundColor: v2StatusTone(colors, "neutral").tint }]}
          testID="support-thread-offline"
        >
          <View accessibilityElementsHidden aria-hidden importantForAccessibility="no-hide-descendants">
            <WifiOff color={v2StatusTone(colors, "neutral").fg} size={16} weight="bold" />
          </View>
          <Text style={[styles.offlineText, { color: colors.ink }]}>
            {tc("You're offline — messages will send when you're back")}
          </Text>
        </View>
      ) : null}

      <View style={styles.body}>
        {ready ? (
          <FlatList
            ListFooterComponent={<OlderFooter onRetry={() => void thread.loadOlder()} thread={thread} />}
            ListHeaderComponent={
              <ThreadBottom
                hoursLabel={hours?.label ?? null}
                onAnswer={answer}
                onOpenPicker={setPicker}
                onTopic={selectTopic}
                pending={pending}
                selfServe={selfServe}
                showTopics={showTopics}
                topics={topics}
                welcome={showTopics && items.length === 0}
              />
            }
            contentContainerStyle={styles.listContent}
            data={listData}
            initialNumToRender={24}
            inverted
            keyExtractor={(row) => row.key}
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="handled"
            maintainVisibleContentPosition={{ autoscrollToTopThreshold: AT_BOTTOM_DP, minIndexForVisible: 0 }}
            onEndReached={() => {
              if (thread.hasOlder && !thread.loadingOlder && !thread.loadOlderFailed) {
                void thread.loadOlder();
              }
            }}
            onEndReachedThreshold={0.3}
            onScroll={onScroll}
            ref={listRef}
            renderItem={renderRow}
            scrollEventThrottle={64}
            testID="support-thread-list"
          />
        ) : (
          <ThreadStatus onRetry={() => void thread.reload()} status={status} />
        )}
        {ready && !atBottom ? (
          <View style={styles.scrollLatest}>
            <ScrollToLatestV2
              accessibilityLabel={
                missed > 0
                  ? `${tc("Scroll to latest messages")}, ${newRepliesText(tc, missed)}`
                  : tc("Scroll to latest messages")
              }
              count={missed}
              onPress={scrollToLatest}
            />
          </View>
        ) : null}
      </View>

      {ready ? (
        <View
          style={[
            styles.composerBar,
            {
              backgroundColor: surfaces.page,
              borderTopColor: surfaces.borderSubtle,
              paddingBottom: keyboardLayout.composerPaddingBottom,
            },
          ]}
        >
          <ChatComposerV2
            accessibilityLabel={tc("Message GoGoCash Support")}
            canSend={composer.canSend}
            counter={composer.showCounter ? `${composer.length}/2000` : null}
            inputRef={inputRef}
            limitMessage={tc("Messages can be up to {count} characters.", { count: "2,000" })}
            onChangeText={setDraft}
            onSend={sendDraft}
            placeholder={tc("Type a message…")}
            testID="support-composer"
            tooLong={composer.tooLong}
            value={draft}
          />
        </View>
      ) : null}

      <SupportContextPickerSheetV2
        onClose={() => setPicker(null)}
        onPick={pickContext}
        onTypeInstead={typeInstead}
        type={picker}
      />
      <ChatSheetV2
        onClose={() => setFailedId(null)}
        testID="support-failed-sheet"
        title={tc("Message not sent")}
        visible={failedEntry !== undefined}
      >
        <SheetAction
          label={tc("Retry")}
          onPress={() => {
            if (failedEntry) thread.retry(failedEntry.clientMessageId);
            setFailedId(null);
          }}
          testID="support-failed-retry"
          tone="primary"
        />
        <SheetAction
          label={tc("Delete")}
          onPress={() => {
            if (failedEntry) thread.discard(failedEntry.clientMessageId);
            setFailedId(null);
          }}
          testID="support-failed-delete"
          tone="danger"
        />
        <SheetAction label={tc("Cancel")} onPress={() => setFailedId(null)} testID="support-failed-cancel" tone="plain" />
      </ChatSheetV2>
    </KeyboardAvoidingView>
  );
}

/** Memoized: rows keep their object while unchanged (`reuseUnchangedRows`), so a row renders only when it changed. */
const ThreadRow = memo(function ThreadRow({
  appear,
  failureCode,
  locale,
  onFailedPress,
  onOpenPath,
  row,
}: {
  readonly appear: boolean;
  readonly failureCode: string | null;
  readonly locale: string;
  readonly onFailedPress: (clientMessageId: string) => void;
  readonly onOpenPath: (path: string) => void;
  readonly row: SupportThreadRow;
}) {
  const tc = useCopy();
  const { colors } = useTheme();
  if (row.kind === "date") {
    const label =
      row.day.kind === "today" ? tc("Today") : row.day.kind === "yesterday" ? tc("Yesterday") : row.day.text;
    return <DateChipV2 label={label} />;
  }
  if (row.kind === "unread") {
    return <SystemLineV2 rule testID="support-thread-unread" text={tc("Unread messages below")} />;
  }
  if (row.kind === "system") {
    return <SystemLineV2 testID={`support-system-${row.key}`} text={bubbleText(tc, row.text)} />;
  }
  const time = formatSupportTime(row.timeMs, locale);
  const reason = supportFailureReason(failureCode);
  const failureReason = reason ? tc(reason, { count: "2,000" }) : null;
  const onPressFailed = row.clientMessageId
    ? () => onFailedPress(row.clientMessageId as string)
    : undefined;
  if (row.kind === "context") {
    const title = contextTitle(tc, row.contextType, row.shopName);
    return (
      <ContextRow
        appear={appear}
        failureReason={failureReason}
        onPressFailed={onPressFailed}
        row={row}
        time={time}
        title={title}
        viewHref={supportContextViewHref(row.contextType)}
        onOpenPath={onOpenPath}
      />
    );
  }
  const text = bubbleText(tc, row.text);
  const action = v2StatusTone(colors, "success").fg;
  return (
    <MessageBubbleV2
      accessibilityLabel={rowLabel(tc, row.side, time, text, row.delivery)}
      appear={appear}
      delivery={row.delivery}
      failureReason={failureReason}
      groupStart={row.groupStart}
      links={row.links.map((link) => ({ url: link.url, domain: link.domain }))}
      onOpenLink={(link) => {
        const match = row.links.find((candidate) => candidate.url === link.url);
        if (match?.inAppPath) onOpenPath(match.inAppPath);
        else openExternalUrl(link.url);
      }}
      onPressFailed={onPressFailed}
      showSeen={row.showSeen}
      side={row.side}
      testID={`support-bubble-${row.key}`}
      text={text}
      time={time}
    >
      {row.systemCode === "coupon_help" ? (
        <View style={styles.inlineActions}>
          {[
            { key: "faqs", label: tc("Coupon FAQs"), path: "/faqs" },
            { key: "coupons", label: tc("My coupons"), path: "/coupons" },
          ].map((link) => (
            <SpringPressable
              accessibilityLabel={link.label}
              accessibilityRole="link"
              contentStyle={[styles.inlineAction, { borderColor: v2Surfaces(colors).borderSubtle }]}
              key={link.key}
              onPress={() => onOpenPath(link.path)}
              pressScale={motion.scale.subtlePress}
              testID={`support-coupon-${link.key}`}
            >
              <Text style={[styles.inlineActionText, { color: action }]}>{link.label}</Text>
            </SpringPressable>
          ))}
        </View>
      ) : null}
    </MessageBubbleV2>
  );
});

function ContextRow({
  appear,
  failureReason,
  onOpenPath,
  onPressFailed,
  row,
  time,
  title,
  viewHref,
}: {
  readonly appear: boolean;
  readonly failureReason: string | null;
  readonly onOpenPath: (path: string) => void;
  readonly onPressFailed?: () => void;
  readonly row: Extract<SupportThreadRow, { kind: "context" }>;
  readonly time: string;
  readonly title: string;
  readonly viewHref: string;
}) {
  const tc = useCopy();
  const locale = useActiveLocale();
  const { colors } = useTheme();
  const chat = chatSurfaces(colors);
  const danger = v2StatusTone(colors, "danger").fg;
  const appearStyle = useChatAppear(appear, true);
  const status = supportSourceStatus(row.contextType, row.sourceStatus);
  const caption = formatSupportDate(row.occurredAt, locale);
  const pendingSend = row.clientMessageId !== null;
  return (
    <View
      style={[
        styles.contextRow,
        { marginTop: row.groupStart ? CHAT_GROUP_GAP : CHAT_ITEM_GAP },
      ]}
      testID={`support-context-${row.key}`}
    >
      <Animated.View style={[styles.contextCardWrap, appearStyle]}>
          <ContextCardV2
            caption={caption}
            kind={row.contextType === "missing_order" ? "claim" : "withdrawal"}
            onView={pendingSend ? undefined : () => onOpenPath(viewHref)}
            status={
              row.delivery === "failed"
                ? { label: tc("Not sent"), tone: "danger" }
                : row.delivery === "waiting"
                  ? { label: tc("Waiting to send"), tone: "neutral" }
                  : pendingSend
                    ? { label: tc("Sending"), tone: "neutral" }
                    : { label: tc(status.label), tone: status.tone }
            }
            title={title}
            viewLabel={tc("View")}
          />
      </Animated.View>
      <Text style={[styles.contextTime, { color: chat.timestamp }]}>{time}</Text>
      {row.delivery === "failed" ? (
        <SpringPressable
          accessibilityHint={failureReason ?? undefined}
          accessibilityLabel={tc("Not sent · Tap to retry")}
          accessibilityRole="button"
          contentStyle={styles.failed}
          onPress={onPressFailed}
          pressScale={motion.scale.subtlePress}
          testID={`support-context-${row.key}-failed`}
        >
          <View style={styles.failedLine}>
            <View accessibilityElementsHidden aria-hidden importantForAccessibility="no-hide-descendants">
              <AlertCircle color={danger} size={16} weight="fill" />
            </View>
            <Text style={[styles.failedText, { color: danger }]}>{tc("Not sent · Tap to retry")}</Text>
          </View>
          {/* Why it failed (e.g. a stale link's claim is not found) is on screen too, as under a
              failed bubble, so a retry is not a blind guess. */}
          {failureReason ? (
            <Text style={[styles.failedReason, { color: chat.timestamp }]}>{failureReason}</Text>
          ) : null}
        </SpringPressable>
      ) : null}
    </View>
  );
}

function PinnedContext({
  context,
  locale,
  onView,
}: {
  readonly context: SupportActiveContext;
  readonly locale: string;
  readonly onView: (path: string) => void;
}) {
  const tc = useCopy();
  const { colors } = useTheme();
  const status = supportSourceStatus(context.type, context.sourceStatus);
  return (
    <View
      style={[styles.pinned, { borderBottomColor: v2Surfaces(colors).borderSubtle }]}
      testID="support-thread-pinned-context"
    >
      <ContextCardV2
        caption={formatSupportDate(context.occurredAt, locale)}
        kind={context.type === "missing_order" ? "claim" : "withdrawal"}
        onView={() => onView(supportContextViewHref(context.type))}
        status={{ label: tc(status.label), tone: status.tone }}
        title={contextTitle(tc, context.type, context.shopName)}
        viewLabel={tc("View")}
      />
    </View>
  );
}

function ThreadBottom({
  hoursLabel,
  onAnswer,
  onOpenPicker,
  onTopic,
  pending,
  selfServe,
  showTopics,
  topics,
  welcome,
}: {
  readonly hoursLabel: string | null;
  readonly onAnswer: (topic: SupportTopic, outcome: SupportSelfServeOutcome) => void;
  readonly onOpenPicker: (type: SupportContextType) => void;
  readonly onTopic: (topic: SupportTopic) => void;
  readonly pending: SupportContextType | null;
  readonly selfServe: { readonly topic: SupportTopic } | null;
  readonly showTopics: boolean;
  readonly topics: readonly SupportTopic[];
  /** A new conversation (no messages yet): the "How can we help?" welcome leads the chips. */
  readonly welcome: boolean;
}) {
  const tc = useCopy();
  let chips: TopicChip[] = [];
  let testID = "support-chips";
  if (showTopics) {
    testID = "support-topics";
    chips = topics.map((topic) => ({
      key: topic,
      label: tc(supportTopicLabel(topic)),
      onPress: () => onTopic(topic),
    }));
  } else if (selfServe) {
    testID = "support-self-serve";
    chips = (["helped", "need_help"] as const).map((outcome) => ({
      key: outcome,
      label: tc(supportOutcomeLabel(outcome)),
      onPress: () => onAnswer(selfServe.topic, outcome),
    }));
  } else if (pending) {
    testID = "support-pending-picker";
    chips = [
      {
        key: pending,
        label: pending === "missing_order" ? tc("Choose a claim") : tc("Choose a withdrawal"),
        onPress: () => onOpenPicker(pending),
      },
    ];
  }
  if (chips.length === 0) return <View style={styles.bottomSpacer} />;
  return (
    <View style={styles.bottom}>
      {welcome ? <SupportWelcomeHeaderV2 hoursLabel={hoursLabel} /> : null}
      {showTopics ? (
        <SystemLineV2 testID="support-topics-prompt" text={tc("Ask about missing cashback, withdrawals or coupons")} />
      ) : null}
      <TopicChipsV2 chips={chips} testID={testID} />
    </View>
  );
}

function OlderFooter({
  onRetry,
  thread,
}: {
  readonly onRetry: () => void;
  readonly thread: SupportChatThread;
}) {
  const tc = useCopy();
  const { colors } = useTheme();
  if (thread.loadingOlder) {
    return (
      <View
        accessibilityLabel={tc("Loading messages")}
        accessibilityRole="progressbar"
        style={styles.older}
        testID="support-thread-loading-older"
      >
        <ShimmerBlock height={44} radius={v2Shape.card} width="60%" />
      </View>
    );
  }
  if (!thread.loadOlderFailed) return null;
  return (
    <View accessibilityRole="alert" style={styles.older} testID="support-thread-older-failed">
      <Text style={[styles.olderText, { color: colors.ink }]}>{tc("Couldn't load messages")}</Text>
      <SpringPressable
        accessibilityLabel={tc("Try again")}
        accessibilityRole="button"
        contentStyle={styles.textButton}
        onPress={onRetry}
        pressScale={motion.scale.subtlePress}
      >
        <Text style={[styles.textButtonLabel, { color: v2StatusTone(colors, "success").fg }]}>
          {tc("Try again")}
        </Text>
      </SpringPressable>
    </View>
  );
}

function ThreadStatus({
  onRetry,
  status,
}: {
  readonly onRetry: () => void;
  readonly status: SupportChatThread["status"];
}) {
  const tc = useCopy();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  if (status === "loading") {
    return (
      <View
        accessibilityLabel={tc("Loading chat")}
        accessibilityRole="progressbar"
        style={styles.skeleton}
        testID="support-thread-loading"
      >
        {[
          { side: "in", width: "62%" },
          { side: "out", width: "48%" },
          { side: "in", width: "70%" },
          { side: "out", width: "40%" },
        ].map((bubble, index) => (
          <View
            key={index}
            style={{ alignItems: bubble.side === "out" ? "flex-end" : "flex-start" }}
          >
            <ShimmerBlock height={48} radius={v2Shape.card} width={bubble.width as `${number}%`} />
          </View>
        ))}
      </View>
    );
  }
  const offline = status === "offline";
  return (
    <View
      accessibilityRole="alert"
      style={styles.status}
      testID={offline ? "support-thread-offline-full" : "support-thread-error"}
    >
      <Text style={[styles.statusTitle, { color: surfaces.inkStrong }]}>
        {offline ? tc("You're offline") : tc("Can't load chat")}
      </Text>
      <Text style={[styles.statusBody, { color: v2StatusTone(colors, "neutral").fg }]}>
        {tc("Check your connection and try again.")}
      </Text>
      <SpringPressable
        accessibilityLabel={tc("Try again")}
        accessibilityRole="button"
        contentStyle={[styles.primaryPill, { backgroundColor: colors.primary }]}
        haptic="primaryPress"
        onPress={onRetry}
        pressScale={motion.scale.press}
        testID="support-thread-retry"
      >
        <Text style={[styles.primaryPillText, { color: colors.onPrimaryDark }]}>{tc("Try again")}</Text>
      </SpringPressable>
    </View>
  );
}

function SheetAction({
  label,
  onPress,
  testID,
  tone,
}: {
  readonly label: string;
  readonly onPress: () => void;
  readonly testID: string;
  readonly tone: "primary" | "danger" | "plain";
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const color =
    tone === "primary"
      ? colors.onPrimaryDark
      : tone === "danger"
        ? v2StatusTone(colors, "danger").fg
        : surfaces.inkStrong;
  return (
    <SpringPressable
      accessibilityLabel={label}
      accessibilityRole="button"
      contentStyle={[
        styles.sheetAction,
        tone === "primary" ? { backgroundColor: colors.primary } : null,
      ]}
      onPress={onPress}
      pressScale={motion.scale.subtlePress}
      testID={testID}
    >
      <Text style={[styles.sheetActionText, { color }]}>{label}</Text>
    </SpringPressable>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  header: {
    alignItems: "center",
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: v2Space.sm,
    paddingBottom: v2Space.xs,
    paddingHorizontal: v2Space.gutter,
  },
  avatar: {
    alignItems: "center",
    borderRadius: 16,
    height: 32,
    justifyContent: "center",
    overflow: "hidden",
    width: 32,
  },
  avatarLogo: {
    height: 22,
    width: 22,
  },
  headerCopy: {
    flex: 1,
    justifyContent: "center",
    minHeight: 44,
  },
  titleLine: {
    alignItems: "center",
    flexDirection: "row",
    gap: v2Space.xxs,
  },
  headerTitle: {
    flexShrink: 1,
    fontSize: 17,
    fontWeight: "700",
    lineHeight: 24,
  },
  headerCaption: {
    fontSize: 13,
    lineHeight: 18,
  },
  pinned: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: v2Space.gutter,
    paddingVertical: v2Space.xs,
  },
  offline: {
    alignItems: "center",
    flexDirection: "row",
    gap: v2Space.xs,
    minHeight: 36,
    paddingHorizontal: v2Space.gutter,
  },
  offlineText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  body: {
    flex: 1,
  },
  listContent: {
    paddingBottom: v2Space.sm,
    paddingTop: v2Space.sm,
  },
  contextRow: {
    alignItems: "flex-end",
    gap: v2Space.xxs,
    paddingHorizontal: v2Space.gutter,
  },
  contextCardWrap: {
    maxWidth: "85%",
    width: 320,
  },
  contextTime: {
    fontSize: 13,
    lineHeight: 18,
  },
  failed: {
    alignItems: "flex-end",
    justifyContent: "center",
    minHeight: 44,
  },
  failedLine: {
    alignItems: "center",
    flexDirection: "row",
    gap: v2Space.xxs,
  },
  failedText: {
    fontSize: 13,
    fontWeight: "600",
    lineHeight: 18,
  },
  failedReason: {
    fontSize: 13,
    lineHeight: 18,
    maxWidth: 280,
    textAlign: "right",
  },
  inlineActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: v2Space.xs,
  },
  inlineAction: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: v2Space.md,
  },
  inlineActionText: {
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 22,
  },
  bottom: {
    paddingBottom: v2Space.xs,
  },
  bottomSpacer: {
    height: v2Space.xs,
  },
  older: {
    alignItems: "center",
    gap: v2Space.xxs,
    paddingVertical: v2Space.sm,
  },
  olderText: {
    fontSize: 15,
    lineHeight: 22,
  },
  textButton: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: v2Space.sm,
  },
  textButtonLabel: {
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 22,
  },
  scrollLatest: {
    bottom: v2Space.sm,
    position: "absolute",
    right: v2Space.gutter,
  },
  composerBar: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: v2Space.gutter,
    paddingTop: v2Space.xs,
  },
  skeleton: {
    gap: v2Space.sm,
    paddingHorizontal: v2Space.gutter,
    paddingTop: v2Space.md,
  },
  status: {
    alignItems: "center",
    flex: 1,
    gap: v2Space.sm,
    justifyContent: "center",
    paddingHorizontal: v2Space.gutter,
    paddingVertical: v2Space.xl,
  },
  statusTitle: {
    fontSize: 17,
    fontWeight: "700",
    lineHeight: 24,
    textAlign: "center",
  },
  statusBody: {
    fontSize: 15,
    lineHeight: 22,
    maxWidth: 320,
    textAlign: "center",
  },
  primaryPill: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    justifyContent: "center",
    marginTop: v2Space.xs,
    minHeight: 44,
    paddingHorizontal: v2Space.lg,
  },
  primaryPillText: {
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 20,
  },
  sheetAction: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    justifyContent: "center",
    minHeight: 48,
  },
  sheetActionText: {
    fontSize: 17,
    fontWeight: "700",
    lineHeight: 24,
  },
});
