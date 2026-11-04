import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import { useGuideCopiedFlag } from "@mobile/design/guide/GuideBlocks";
import { GuideSheet } from "@mobile/design/guide/GuideSheet";
import { guideShareChannels, type GuideShareChannel } from "@mobile/design/guide/guideShareModel";
import { GUIDE_SHARE_ROUND_TILE, GuideShareChannelRow, GuideShareTile, useGuideShareSend } from "@mobile/design/guide/GuideShareSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_ROUND } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import { Copy, DotsThree, DownloadSimple, type IconComponent } from "@mobile/theme/icons";
import { useGuide } from "@mobile/design/guide/useGuide";

import { INVITE_GUIDE_COPY as COPY } from "./inviteGuideCopy";
import type { InviteShareOutcome } from "./inviteGuideModel";
import { InviteQr } from "./InviteQr";

/** The link as the member reads it: no "https://" (the field cuts it to one line). */
function readableLink(url: string): string {
  return url.replace(/^https?:\/\//, "");
}

/** Label, then a Surface box with the value and a 44 Copy button (drawn 12 corners, 48 high). */
function CopyField({ code = false, copyLabel, label, onCopy, value }: { code?: boolean; copyLabel: string; label: string; onCopy(): void; value: string }) {
  const g = useGuide();
  return (
    <View style={{ gap: 6 }}>
      <GText color={g.ink3} size={12}>
        {label}
      </GText>
      <View
        style={{ alignItems: "center", backgroundColor: g.surface, borderRadius: 12, flexDirection: "row", gap: 8, minHeight: 48, paddingBottom: 2, paddingLeft: 16, paddingRight: 4, paddingTop: 2 }}
      >
        <GText bold={code} numberOfLines={1} size={code ? 16 : 14} style={[{ flex: 1, minWidth: 0 }, code ? { letterSpacing: 2 } : null]}>
          {value}
        </GText>
        <MotionPressable
          hoverLift={false}
          accessibilityLabel={copyLabel}
          accessibilityRole="button"
          onPress={onCopy}
          style={{ alignItems: "center", height: 44, justifyContent: "center", marginRight: -8, width: 44 }}
        >
          <Copy color={g.greenText} size={20} />
        </MotionPressable>
      </View>
    </View>
  );
}

/** 56 Tint circle with a 24 Green icon (the Home menu's icon green), 14 words under it. */
function RoundAction({ icon: Icon, label, onPress }: { icon: IconComponent; label: string; onPress(): void }) {
  const g = useGuide();
  return (
    <MotionPressable hoverLift={false} pressScale={motion.scale.tilePress} accessibilityLabel={label} accessibilityRole="button" onPress={onPress} style={{ alignItems: "center", gap: 8 }}>
      <View style={{ alignItems: "center", backgroundColor: g.tint, borderRadius: GUIDE_ROUND, height: 56, justifyContent: "center", width: 56 }}>
        <Icon color={g.green} size={24} />
      </View>
      <GText size={14} style={{ textAlign: "center" }}>
        {label}
      </GText>
    </MotionPressable>
  );
}

/** What the sheet sends through LINE, Messenger, Facebook and More (design mix `guideShare`). */
export type InviteShareChannels = {
  /** The words the friend gets before the link. */
  message: string;
  onShared(channel: GuideShareChannel): void;
};

/**
 * Share option A on the Invite sheet: LINE · Messenger · Facebook · More in
 * place of the lone "Share to", Save QR after them. The sheet's own fields
 * already copy the code and the link, so there is no Copy tile.
 */
function InviteChannelRow({
  channels,
  inviteUrl,
  onCopied,
  onSaveQr,
}: {
  channels: InviteShareChannels;
  inviteUrl: string;
  onCopied(): void;
  onSaveQr?: () => void;
}) {
  const g = useGuide();
  const tc = useCopy();
  const send = useGuideShareSend({ message: channels.message, onCopied, onShared: channels.onShared, url: inviteUrl });
  const list = guideShareChannels({ hasUrl: true, platformOs: Platform.OS }).filter((channel) => channel !== "copy");
  return (
    <GuideShareChannelRow channels={list} onSend={send}>
      {onSaveQr ? (
        <GuideShareTile
          label={tc(COPY.saveQr)}
          name={tc(COPY.saveQr)}
          onPress={onSaveQr}
          tile={
            <View style={[GUIDE_SHARE_ROUND_TILE, { backgroundColor: g.tint }]}>
              <DownloadSimple color={g.green} size={24} />
            </View>
          }
        />
      ) : null}
    </GuideShareChannelRow>
  );
}

/**
 * "ชวนเพื่อน" pop-up (owner picked Crypto.com's, 2026-10-14): the QR, the code
 * and the link with copy buttons, then Save QR and Share to. A copy says
 * "คัดลอกแล้ว" in an Ink pill at the foot of the sheet. With `channels` (share
 * option A) the foot is the channel row instead.
 */
export function InviteShareSheet({
  channels = null,
  code,
  inviteUrl,
  onClose,
  onCopyCode,
  onCopyLink,
  onSaveQr,
  onShare,
}: {
  channels?: InviteShareChannels | null;
  code: string;
  inviteUrl: string;
  onClose(): void;
  onCopyCode(): Promise<boolean>;
  onCopyLink(): Promise<boolean>;
  onSaveQr?: () => void;
  onShare(): Promise<InviteShareOutcome>;
}) {
  const g = useGuide();
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const [copied, flagCopied] = useGuideCopiedFlag();
  const copyThen = (copy: () => Promise<boolean>) => () => {
    void copy().then((ok) => {
      if (ok) flagCopied();
    });
  };
  return (
    <GuideSheet centerTitle gap={0} headGap={8} onClose={onClose} testID="invite-guide-share" title={tc(COPY.shareTitle)} visible>
      <View style={{ paddingTop: 16 }}>
        <InviteQr label={tc(COPY.qrLabel)} url={inviteUrl} />
        <View style={{ gap: 12, marginTop: 20 }}>
          <CopyField code copyLabel={tc(COPY.copyCode)} label={tc(COPY.codeLabel)} onCopy={copyThen(onCopyCode)} value={code} />
          <CopyField copyLabel={tc(COPY.copyLink)} label={tc(COPY.linkLabel)} onCopy={copyThen(onCopyLink)} value={readableLink(inviteUrl)} />
        </View>
        {channels ? (
          <View style={{ marginTop: 24 }}>
            <InviteChannelRow channels={channels} inviteUrl={inviteUrl} onCopied={flagCopied} onSaveQr={onSaveQr} />
          </View>
        ) : (
          <View style={{ flexDirection: "row", gap: 64, justifyContent: "center", marginTop: 24 }}>
            {onSaveQr ? <RoundAction icon={DownloadSimple} label={tc(COPY.saveQr)} onPress={onSaveQr} /> : null}
            <RoundAction
              icon={DotsThree}
              label={tc(COPY.shareTo)}
              onPress={() => {
                void onShare().then((outcome) => {
                  if (outcome === "copied") flagCopied();
                });
              }}
            />
          </View>
        )}
      </View>
      {copied ? (
        <View
          accessibilityLiveRegion="polite"
          style={{ backgroundColor: g.solid, borderRadius: 12, bottom: 40 + insets.bottom, left: 16, paddingHorizontal: 16, paddingVertical: 14, position: "absolute", right: 16 }}
        >
          <GText color={g.white} size={14}>
            {tc(COPY.copied)}
          </GText>
        </View>
      ) : null}
    </GuideSheet>
  );
}
