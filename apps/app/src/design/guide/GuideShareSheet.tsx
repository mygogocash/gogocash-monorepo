import { useState, type ReactNode } from "react";
import { Linking, Platform, Share, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import { useCopy } from "@mobile/i18n/useCopy";
import { copyToClipboard } from "@mobile/lib/clipboard";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { CoinVertical, DotsThree, FacebookLogo, Link, MessengerLogo } from "@mobile/theme/icons";

import { useGuideCopiedFlag } from "./GuideBlocks";
import { GuideSheet, GuideSheetPresence } from "./GuideSheet";
import { GUIDE_SHARE_COPY as COPY } from "./guideShareCopy";
import {
  facebookShareUrl,
  guideShareChannels,
  guideShareText,
  lineShareUrl,
  messengerShareUrl,
  type GuideShareChannel,
} from "./guideShareModel";
import { GText } from "./GuideText";
import { GUIDE_ROUND } from "./guideTokens";
import { useGuide } from "./useGuide";

/** The link as the member reads it: no "https://". */
function readableLink(url: string): string {
  return url.replace(/^https?:\/\//, "");
}

/** One channel: a 56 tile and its 12 name under it; the whole column is the touch. */
export function GuideShareTile({ label, name, onPress, tile }: { label: string; name: string; onPress(): void; tile: ReactNode }) {
  return (
    <MotionPressable accessibilityLabel={label} accessibilityRole="button" hoverLift={false} onPress={onPress} pressScale={motion.scale.tilePress} style={{ alignItems: "center", flex: 1, gap: 8, minWidth: 0 }}>
      {tile}
      <GText numberOfLines={1} size={12} style={{ textAlign: "center" }}>
        {name}
      </GText>
    </MotionPressable>
  );
}

/** The 56 circle a channel's icon sits in. */
export const GUIDE_SHARE_ROUND_TILE = { alignItems: "center", borderRadius: GUIDE_ROUND, height: 56, justifyContent: "center", width: 56 } as const;

/**
 * What a tap on a channel does: LINE, Messenger and Facebook open their own
 * share pages; a channel that cannot open falls back to the phone's sheet, and
 * if even that fails the link is copied. Copy ticks once and calls `onCopied`.
 * `onShared` names the channel for the caller to record.
 */
export function useGuideShareSend({
  message,
  onCopied,
  onShared,
  url,
}: {
  message: string;
  onCopied(): void;
  onShared?: (channel: GuideShareChannel) => void;
  url: string | null;
}): (channel: GuideShareChannel) => void {
  const text = guideShareText(message, url);
  const copy = async () => {
    if (!(await copyToClipboard(url ?? text))) return;
    playHaptic("valueCopied");
    onCopied();
  };
  const shareMore = async () => {
    try {
      await Share.share({ message: text });
    } catch {
      await copy();
    }
  };
  const open = async (link: string) => {
    try {
      await Linking.openURL(link);
    } catch {
      await shareMore();
    }
  };
  return (channel) => {
    onShared?.(channel);
    if (channel === "line") void open(lineShareUrl(text));
    else if (channel === "messenger" && url) void open(messengerShareUrl(url));
    else if (channel === "facebook" && url) void open(facebookShareUrl(url));
    else if (channel === "copy") void copy();
    else void shareMore();
  };
}

/**
 * The channel row, LINE first: 56 tiles in brand colours, the name under each.
 * `children` are the caller's own tiles after the channels (the Invite page's Save QR).
 */
export function GuideShareChannelRow({
  channels,
  children,
  onSend,
}: {
  channels: readonly GuideShareChannel[];
  children?: ReactNode;
  onSend(channel: GuideShareChannel): void;
}) {
  const g = useGuide();
  const tc = useCopy();
  const tiles: Record<GuideShareChannel, { label: string; name: string; tile: ReactNode }> = {
    line: {
      label: tc(COPY.toLine),
      name: "LINE",
      tile: (
        <View style={{ alignItems: "center", backgroundColor: g.lineBrand, borderRadius: 16, height: 56, justifyContent: "center", width: 56 }}>
          <GText bold color={g.white} size={12}>
            LINE
          </GText>
        </View>
      ),
    },
    messenger: {
      label: tc(COPY.toMessenger),
      name: "Messenger",
      tile: (
        <View style={[GUIDE_SHARE_ROUND_TILE, { backgroundColor: g.messengerBrand }]}>
          <MessengerLogo color={g.white} size={28} weight="fill" />
        </View>
      ),
    },
    facebook: {
      label: tc(COPY.toFacebook),
      name: "Facebook",
      tile: (
        <View style={[GUIDE_SHARE_ROUND_TILE, { backgroundColor: g.facebookBrand }]}>
          <FacebookLogo color={g.white} size={30} weight="fill" />
        </View>
      ),
    },
    copy: {
      label: tc(COPY.copyLink),
      name: tc(COPY.copyLink),
      tile: (
        <View style={[GUIDE_SHARE_ROUND_TILE, { backgroundColor: g.tint }]}>
          <Link color={g.green} size={24} />
        </View>
      ),
    },
    more: {
      label: tc(COPY.moreApps),
      name: tc(COPY.more),
      tile: (
        <View style={[GUIDE_SHARE_ROUND_TILE, { backgroundColor: g.tint }]}>
          <DotsThree color={g.green} size={24} weight="bold" />
        </View>
      ),
    },
  };
  return (
    <View style={{ flexDirection: "row", gap: 4 }}>
      {channels.map((channel) => (
        <GuideShareTile key={channel} label={tiles[channel].label} name={tiles[channel].name} onPress={() => onSend(channel)} tile={tiles[channel].tile} />
      ))}
      {children}
    </View>
  );
}

/** "Your friend gets this message": the words, then the readable link in bold green. */
export function GuideSharePreview({ children, message, url }: { children?: ReactNode; message: string; url: string | null }) {
  const g = useGuide();
  const tc = useCopy();
  return (
    <View style={{ gap: 6 }}>
      <GText color={g.ink3} size={12}>
        {tc(COPY.friendSees)}
      </GText>
      <View style={{ backgroundColor: g.surface, borderRadius: 16, gap: 8, padding: 14 }}>
        {children}
        <GText size={14}>{message}</GText>
        {url ? (
          <GText bold color={g.greenText} numberOfLines={1} size={14}>
            {readableLink(url)}
          </GText>
        ) : null}
      </View>
    </View>
  );
}

/** A reward the caller knows is true for this member right now, on a Tint strip with a coin. */
export function GuideShareReward({ line }: { line: string }) {
  const g = useGuide();
  return (
    <View
      style={{ alignItems: "center", backgroundColor: g.tint, borderRadius: 12, flexDirection: "row", gap: 8, paddingHorizontal: 12, paddingVertical: 10 }}
      testID="guide-share-reward"
    >
      <CoinVertical color={g.gold} size={18} weight="fill" />
      <GText bold color={g.greenText} size={14} style={{ flex: 1 }}>
        {line}
      </GText>
    </View>
  );
}

/** "Copied" in an Ink pill at the foot of the sheet. */
export function GuideShareCopiedPill() {
  const g = useGuide();
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{ backgroundColor: g.solid, borderRadius: 12, bottom: 32 + insets.bottom, left: 16, paddingHorizontal: 16, paddingVertical: 14, position: "absolute", right: 16 }}
    >
      <GText color={g.white} size={14}>
        {tc(COPY.copied)}
      </GText>
    </View>
  );
}

/**
 * Share option A (owner picked A for every share outside GoGoQuest,
 * 2026-10-18; canvas board A1): our own sheet opens before the phone's. It
 * shows the words the friend gets with the link, an optional reward line, and
 * LINE first, then Messenger, Facebook, Copy link and More (the phone's own
 * sheet). A channel that cannot open falls back to the phone's sheet, so a
 * share never dead-ends. `onShared` names the channel for the caller to record
 * (only an invite link is a referral send).
 */
export function GuideShareSheet({
  message,
  onClose,
  onShared,
  platformOs = Platform.OS,
  rewardLine = null,
  testID = "guide-share-sheet",
  title,
  url,
}: {
  /** The words the friend gets, before the link. */
  message: string;
  onClose(): void;
  onShared?: (channel: GuideShareChannel) => void;
  /** Injected so the web exclusion is testable (render tests run on react-native-web). */
  platformOs?: string;
  /** A reward the caller knows is true for this member right now; none promises nothing. */
  rewardLine?: string | null;
  testID?: string;
  title: string;
  /** Null shares words only (a month summary): Messenger and Facebook then have nothing to carry. */
  url: string | null;
}) {
  const [copied, flagCopied] = useGuideCopiedFlag();
  const send = useGuideShareSend({ message, onCopied: flagCopied, onShared, url });
  const channels = guideShareChannels({ hasUrl: Boolean(url), platformOs });

  return (
    <GuideSheet centerTitle gap={12} onClose={onClose} testID={testID} title={title} visible>
      <GuideSharePreview message={message} url={url} />
      {rewardLine ? <GuideShareReward line={rewardLine} /> : null}
      <View style={{ marginTop: 4 }}>
        <GuideShareChannelRow channels={channels} onSend={send} />
      </View>
      {copied ? <GuideShareCopiedPill /> : null}
    </GuideSheet>
  );
}

export type GuideShareOptions = {
  message: string;
  onShared?: (channel: GuideShareChannel) => void;
  rewardLine?: string | null;
  title: string;
  url: string | null;
};

/**
 * Open the share sheet from any screen: `open` shows it with these words and
 * link, `sheet` is the element to place at the screen's root (always an
 * element: a presence that draws nothing while closed, and keeps the sheet on
 * screen while it slides out). Close puts it away.
 */
export function useGuideShareSheet(): { open(options: GuideShareOptions): void; sheet: ReactNode } {
  const [options, setOptions] = useState<GuideShareOptions | null>(null);
  return {
    open: setOptions,
    // Wrapped so closing slides the sheet out instead of removing it at once.
    sheet: <GuideSheetPresence>{options ? <GuideShareSheet {...options} onClose={() => setOptions(null)} /> : null}</GuideSheetPresence>,
  };
}
