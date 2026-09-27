import { useRouter } from "expo-router";
import { createContext, useContext, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { resolveSupportChatEntryEnabled } from "@mobile/chat/supportChatLinks";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { isSupportChatEnabled } from "@mobile/config/featureFlags";
import { useSessionAppChrome } from "@mobile/navigation/appChrome";
import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";
import { Text } from "@mobile/theme/AppText";
import { MessageCircle } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2StatusTone, v2Surfaces, v2Type } from "@mobile/theme/v2Tokens";

type EntryCopy = {
  /** Card: the heading ("Need a hand?"). Inline: the prompt beside the button. */
  readonly title: string;
  /** Card only: one supporting line under the heading. */
  readonly body?: string;
  readonly actionLabel: string;
  /** Screen-reader label for the button when it needs more than its text. */
  readonly accessibilityLabel?: string;
  readonly layout?: "card" | "inline";
  readonly testID: string;
};

/*
 * "Need a hand? Chat with us" (in-app support chat plan §10.1, S13): the
 * Gojek helping-hand card (heading, one line, an outline primary pill, a
 * decorative chat plate), or its inline form as the last row of another card.
 * Every string arrives translated. The button is a 44dp target; its green is
 * the success status ink (≥4.5:1 on the card in both themes).
 */
export function SupportChatEntryCardV2({
  accessibilityLabel,
  actionLabel,
  body,
  layout = "card",
  onPress,
  testID,
  title,
}: EntryCopy & { readonly onPress: () => void }) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const action = v2StatusTone(colors, "success").fg;
  const button = (
    <SpringPressable
      accessibilityLabel={accessibilityLabel ?? actionLabel}
      accessibilityRole="button"
      contentStyle={[styles.button, { borderColor: action }]}
      onPress={onPress}
      pressScale={motion.scale.subtlePress}
      testID={`${testID}-action`}
    >
      <Text numberOfLines={1} style={[styles.buttonText, { color: action }]}>
        {actionLabel}
      </Text>
    </SpringPressable>
  );

  if (layout === "inline") {
    return (
      <View style={[styles.inline, { borderTopColor: surfaces.borderSubtle }]} testID={testID}>
        <Text style={[styles.inlineTitle, { color: surfaces.inkStrong }]}>{title}</Text>
        {button}
      </View>
    );
  }

  const hue = getServiceTone(colors, "travel");
  return (
    <SurfaceCard style={styles.card} testID={testID}>
      <View style={styles.copy}>
        <Text accessibilityRole="header" style={[styles.title, { color: surfaces.inkStrong }]}>
          {title}
        </Text>
        {/* Neutral status ink, not `muted` (#7F7F7F is 4.0:1 on the card; this clears 4.5:1). */}
        {body ? <Text style={[styles.body, { color: v2StatusTone(colors, "neutral").fg }]}>{body}</Text> : null}
        <View style={styles.buttonRow}>{button}</View>
      </View>
      <View
        accessibilityElementsHidden
        aria-hidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.plate, { backgroundColor: hue.tint }]}
      >
        <MessageCircle color={hue.fg} size={28} weight="duotone" />
      </View>
    </SurfaceCard>
  );
}

/** `true`/`false` once a scope has resolved the gate; `undefined` outside one. */
const EntryScope = createContext<boolean | undefined>(undefined);

/**
 * One gate for a list of entries (e.g. one per claim), so the market's chrome
 * is read once rather than once per row. Outside the v2 shell or with the
 * flag off it provides `false` without reading anything.
 */
export function SupportChatEntryScopeV2({ children }: { readonly children: ReactNode }) {
  const variant = useCustomerShellVariant();
  if (variant !== "v2" || !isSupportChatEnabled()) {
    return <EntryScope.Provider value={false}>{children}</EntryScope.Provider>;
  }
  return <ChromeEntryScope>{children}</ChromeEntryScope>;
}

function ChromeEntryScope({ children }: { readonly children: ReactNode }) {
  const chrome = useSessionAppChrome();
  const enabled = resolveSupportChatEntryEnabled({
    shellVariant: "v2",
    flagEnabled: true,
    feature: chrome.features.support_chat,
  });
  return <EntryScope.Provider value={enabled}>{children}</EntryScope.Provider>;
}

/**
 * A support chat entry for a screen shared with the legacy shell (FAQs,
 * missing orders): renders nothing unless support chat is on for this member
 * (v2 shell, `EXPO_PUBLIC_ENABLE_SUPPORT_CHAT`, `feature.support_chat` live),
 * so legacy renders exactly what it did before.
 */
export function SupportChatEntryV2({ href, ...copy }: EntryCopy & { readonly href: string }) {
  const scoped = useContext(EntryScope);
  if (scoped === false) return null;
  if (scoped === true) return <LinkedEntry href={href} {...copy} />;
  return <SelfGatedEntry href={href} {...copy} />;
}

function SelfGatedEntry(props: EntryCopy & { readonly href: string }) {
  const variant = useCustomerShellVariant();
  if (variant !== "v2" || !isSupportChatEnabled()) return null;
  return <ChromeGatedEntry {...props} />;
}

function ChromeGatedEntry(props: EntryCopy & { readonly href: string }) {
  const chrome = useSessionAppChrome();
  const enabled = resolveSupportChatEntryEnabled({
    shellVariant: "v2",
    flagEnabled: true,
    feature: chrome.features.support_chat,
  });
  return enabled ? <LinkedEntry {...props} /> : null;
}

function LinkedEntry({ href, ...copy }: EntryCopy & { readonly href: string }) {
  const router = useRouter();
  return <SupportChatEntryCardV2 {...copy} onPress={() => router.push(href as never)} />;
}

const styles = StyleSheet.create({
  card: {
    alignItems: "center",
    flexDirection: "row",
    gap: v2Space.sm,
    padding: v2Space.md,
  },
  copy: {
    flex: 1,
    gap: v2Space.xxs,
  },
  title: {
    ...v2Type.title,
  },
  body: {
    ...v2Type.body,
  },
  buttonRow: {
    alignItems: "flex-start",
    marginTop: v2Space.xs,
  },
  button: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    borderWidth: 1.5,
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: v2Space.md,
  },
  buttonText: {
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 20,
  },
  plate: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    height: 56,
    justifyContent: "center",
    width: 56,
  },
  inline: {
    alignItems: "center",
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: v2Space.sm,
    justifyContent: "space-between",
    marginTop: v2Space.sm,
    paddingTop: v2Space.sm,
  },
  inlineTitle: {
    flexShrink: 1,
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 22,
  },
});
