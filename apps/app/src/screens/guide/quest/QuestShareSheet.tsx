import { useState } from "react";
import { Platform, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { trackReferralLinkShared } from "@mobile/analytics/events";
import { isReferralPointList, type ReferralPointRecord } from "@mobile/api/referralTypes";
import { reportReferralShare } from "@mobile/auth/referralShare";
import { getMobileEnv } from "@mobile/config/env";
import { GuideSegmented, useGuideCopiedFlag } from "@mobile/design/guide/GuideBlocks";
import { GuideGradientFill } from "@mobile/design/guide/GuideGradient";
import { GuideFadeIn, GuideSelectedFill } from "@mobile/design/guide/GuideMotion";
import { GuideSheet } from "@mobile/design/guide/GuideSheet";
import { GUIDE_SHARE_COPY } from "@mobile/design/guide/guideShareCopy";
import { guideShareChannels, type GuideShareChannel } from "@mobile/design/guide/guideShareModel";
import { GuideShareChannelRow, GuideShareCopiedPill, GuideSharePreview, GuideShareReward, useGuideShareSend } from "@mobile/design/guide/GuideShareSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_BAND_STOPS, GUIDE_ON_BAND, GUIDE_ROUND } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import { useQuestTaskCatalog } from "@mobile/quest/questTaskResource";
import { Check, Plus, Trophy } from "@mobile/theme/icons";
import { useGuide } from "@mobile/design/guide/useGuide";

import { QUEST_GUIDE_TITLE } from "./QuestGuideParts";
import { QUEST_SHARE_COPY as COPY } from "./questShareCopy";
import type { QuestRound } from "./questGuideModel";
import {
  QUEST_SAMPLE_ROUND_FRIENDS,
  questInvitePoints,
  questInviteShareLink,
  questRankNumber,
  questRoundFriends,
  questShareLink,
  type QuestRoundFriend,
  type QuestShareMode,
} from "./questShareModel";

/** Most friends the tracker lists before it says "+N". */
const ROUND_ROWS = 4;

/** The quest as the friend's preview shows it: the band's green, the round's name, when it ends, my rank if I add it. */
function QuestCard({ endLabel, rank }: { endLabel: string; rank: string | null }) {
  const g = useGuide();
  const tc = useCopy();
  return (
    <View style={{ alignItems: "center", borderRadius: 12, flexDirection: "row", gap: 12, overflow: "hidden", padding: 12 }} testID="quest-share-card">
      <GuideGradientFill stops={GUIDE_BAND_STOPS} />
      <View style={{ alignItems: "center", backgroundColor: g.onBandSoft, borderRadius: GUIDE_ROUND, height: 40, justifyContent: "center", width: 40 }}>
        <Trophy color={g.white} size={22} weight="fill" />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <GText bold color={g.white} numberOfLines={1} size={16}>
          {QUEST_GUIDE_TITLE}
        </GText>
        <GText color={g.onBandWords} size={12}>
          {tc(COPY.roundEnds, { date: endLabel })}
        </GText>
      </View>
      {rank ? (
        <View style={{ backgroundColor: GUIDE_ON_BAND.white, borderRadius: GUIDE_ROUND, paddingHorizontal: 10, paddingVertical: 4 }}>
          <GText bold color={GUIDE_ON_BAND.greenText} size={14}>{`#${rank}`}</GText>
        </View>
      ) : null}
    </View>
  );
}

/** "Add my rank": off until the member turns it on, for this share only (never saved). */
function RankChip({ on, onPress }: { on: boolean; onPress(): void }) {
  const g = useGuide();
  const tc = useCopy();
  const Icon = on ? Check : Plus;
  return (
    <MotionPressable
      hoverLift={false}
      accessibilityLabel={tc(COPY.addRank)}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: on }}
      // RN Web does not turn accessibilityState into aria-checked (as GuideSegmented's aria-selected).
      aria-checked={on}
      hitSlop={{ bottom: 4, top: 4 }}
      onPress={onPress}
      style={{
        alignItems: "center",
        alignSelf: "flex-start",
        backgroundColor: g.card,
        borderColor: g.line,
        borderRadius: GUIDE_ROUND,
        borderWidth: 1,
        flexDirection: "row",
        gap: 6,
        height: 36,
        paddingHorizontal: 14,
      }}
    >
      <GuideSelectedFill borderColor={g.green} color={g.tint} outset={1} radius={GUIDE_ROUND} selected={on} />
      <Icon color={g.greenText} size={16} weight="bold" />
      <GText bold color={g.greenText} size={14}>
        {tc(COPY.addRank)}
      </GText>
    </MotionPressable>
  );
}

/** This round's invites: how many, then each friend (masked) with Joined or Shopped. */
function RoundTracker({ friends }: { friends: readonly QuestRoundFriend[] }) {
  const g = useGuide();
  const tc = useCopy();
  const more = friends.length - ROUND_ROWS;
  return (
    <View style={{ borderColor: g.line, borderRadius: 16, borderWidth: 1, gap: 12, marginTop: 4, padding: 14 }} testID="quest-share-round">
      <View style={{ alignItems: "center", flexDirection: "row", justifyContent: "space-between" }}>
        <GText bold size={14}>
          {tc(COPY.roundTitle)}
        </GText>
        <GText bold color={g.greenText} size={14} testID="quest-share-round-count">
          {String(friends.length)}
        </GText>
      </View>
      {friends.length === 0 ? (
        <GText color={g.ink2} size={12}>
          {tc(COPY.roundEmpty)}
        </GText>
      ) : null}
      {friends.slice(0, ROUND_ROWS).map((friend) => {
        const shopped = friend.step === "shopped";
        const initial = friend.name.startsWith("*") ? "·" : friend.name.charAt(0);
        return (
          <View key={friend.key} style={{ alignItems: "center", flexDirection: "row", gap: 10 }}>
            <View style={{ alignItems: "center", backgroundColor: g.tint, borderRadius: GUIDE_ROUND, height: 32, justifyContent: "center", width: 32 }}>
              <GText bold color={g.greenText} size={14}>
                {initial}
              </GText>
            </View>
            <GText numberOfLines={1} size={14} style={{ flex: 1, minWidth: 0 }}>
              {friend.name}
            </GText>
            <View style={{ backgroundColor: shopped ? g.tint : g.surface, borderRadius: GUIDE_ROUND, paddingHorizontal: 10, paddingVertical: 4 }}>
              <GText bold={shopped} color={shopped ? g.greenText : g.ink2} size={12}>
                {tc(shopped ? COPY.shopped : COPY.joined)}
              </GText>
            </View>
          </View>
        );
      })}
      {more > 0 ? (
        <GText color={g.ink3} size={12}>
          {`+${more}`}
        </GText>
      ) : null}
    </View>
  );
}

/**
 * GoGoQuest's share sheet (owner picked C and E for GoGoQuest, 2026-10-18;
 * canvas boards C1 and E1). One switch, the sliding pill of the Quest tabs:
 *   - Invite a friend (C): what each side gets, the friend's message with the
 *     short `/i/<CODE>` link, the channels, then this round's invites.
 *   - Share this quest (E): the quest card in the friend's message, the
 *     `/q/<id>` link carrying the member's invite, and an opt-in "Add my rank"
 *     that lives for this share only.
 * Every send carries the member's invite, so each is recorded under its channel.
 */
export function QuestShareSheet({
  endLabel,
  friends,
  initialMode,
  invitePoints,
  inviteUrl,
  onClose,
  platformOs = Platform.OS,
  questId,
  rank,
}: {
  /** The round's last day, as the page writes it ("Oct 31"). */
  endLabel: string;
  /** This round's invites; null while they cannot show (loading, failed), which hides the tracker. */
  friends: readonly QuestRoundFriend[] | null;
  initialMode: QuestShareMode;
  /** What the live quest pays per friend; null promises no points. */
  invitePoints: number | null;
  inviteUrl: string;
  onClose(): void;
  /** Injected so the web exclusion is testable (render tests run on react-native-web). */
  platformOs?: string;
  questId: string | null;
  /** The member's rank as a number ("8"); null offers no rank chip. */
  rank: string | null;
}) {
  const tc = useCopy();
  const [mode, setMode] = useState<QuestShareMode>(initialMode);
  const [switched, setSwitched] = useState(false);
  const [withRank, setWithRank] = useState(false);
  const [copied, flagCopied] = useGuideCopiedFlag();
  const base = getMobileEnv().frontendUrl;
  const inviting = mode === "invite";
  const url = inviting ? questInviteShareLink({ base, inviteUrl }) : questShareLink({ base, inviteUrl, questId });
  const shownRank = withRank ? rank : null;
  const message = inviting
    ? tc(GUIDE_SHARE_COPY.inviteMessage)
    : [tc(COPY.questMessage, { date: endLabel }), shownRank ? tc(COPY.rankLine, { rank: shownRank }) : null].filter(Boolean).join(" ");
  const carriesInvite = /\/i\/|[?&](ref|referral_id)=/.test(url);
  const send = useGuideShareSend({
    message,
    onCopied: flagCopied,
    onShared: (channel: GuideShareChannel) => {
      trackReferralLinkShared(null, { shareChannel: channel, sourceSection: inviting ? "quest_invite" : "quest_share" });
      if (carriesInvite) void reportReferralShare({ channel });
    },
    url,
  });
  const pick = (next: QuestShareMode) => {
    if (next !== mode) setSwitched(true);
    setMode(next);
  };

  return (
    <GuideSheet centerTitle gap={12} onClose={onClose} testID="quest-share-sheet" title={tc(COPY.title)} visible>
      <GuideSegmented
        onChange={pick}
        options={[
          { label: tc(COPY.inviteTab), value: "invite" as const },
          { label: tc(COPY.questTab), value: "quest" as const },
        ]}
        value={mode}
      />
      <GuideFadeIn animate={switched} gap={12} key={mode} testID="quest-share-body">
        {inviting ? (
          <>
            <GuideShareReward line={invitePoints ? tc(COPY.rewardPoints, { points: invitePoints }) : tc(COPY.rewardFriend)} />
            <GuideSharePreview message={message} url={url} />
          </>
        ) : (
          <>
            <GuideSharePreview message={message} url={url}>
              <QuestCard endLabel={endLabel} rank={shownRank} />
            </GuideSharePreview>
            {rank ? <RankChip on={withRank} onPress={() => setWithRank((on) => !on)} /> : null}
          </>
        )}
      </GuideFadeIn>
      <View style={{ marginTop: 4 }}>
        <GuideShareChannelRow channels={guideShareChannels({ hasUrl: true, platformOs })} onSend={send} />
      </View>
      {inviting && friends ? <RoundTracker friends={friends} /> : null}
      {copied ? <GuideShareCopiedPill /> : null}
    </GuideSheet>
  );
}

/**
 * The sheet with its live figures, mounted only while it is open: this round's
 * invites from the member's referral list, what the quest pays per friend, and
 * the member's rank. The preview build (fixtures) shows the drawing's figures.
 */
export function QuestShareSheetLive({
  endLabel,
  initialMode,
  inviteUrl,
  onClose,
  questId,
  rankValue,
  round,
  sample,
}: {
  endLabel: string;
  initialMode: QuestShareMode;
  inviteUrl: string;
  onClose(): void;
  questId: string | null;
  /** The rank as the page shows it ("12th"); null while it is not the member's own. */
  rankValue: string | null;
  round: QuestRound;
  sample: boolean;
}) {
  const referral = useCustomerAccountResource({ fixtureData: [] as ReferralPointRecord[], resourceId: "referral" });
  const catalog = useQuestTaskCatalog(questId ?? undefined);
  const friends = sample
    ? QUEST_SAMPLE_ROUND_FRIENDS
    : referral.status === "ready" && isReferralPointList(referral.data)
      ? questRoundFriends(referral.data, round)
      : referral.status === "empty"
        ? []
        : null;
  return (
    <QuestShareSheet
      endLabel={endLabel}
      friends={friends}
      initialMode={initialMode}
      invitePoints={sample ? 50 : questInvitePoints(catalog.rows)}
      inviteUrl={inviteUrl}
      onClose={onClose}
      questId={questId}
      rank={questRankNumber(rankValue)}
    />
  );
}
