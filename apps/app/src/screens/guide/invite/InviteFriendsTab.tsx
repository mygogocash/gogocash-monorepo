import type { ReactNode } from "react";
import { View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import type { ReferralInviteRow } from "@mobile/api/referralMapper";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { ListPagination } from "@mobile/components/ListPagination";
import { GuideSelectedFill } from "@mobile/design/guide/GuideMotion";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_ROUND } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import {
  formatReferralEarned,
  referralInviteProgress,
  referralInviteTakenBack,
} from "@mobile/referral/referralInviteRow";
import { CircleUserRound } from "@mobile/theme/icons";
import { paginateWalletTransactions } from "@mobile/wallet/transactionPagination";
import { useGuide } from "@mobile/design/guide/useGuide";

import { INVITE_FRIEND_CHIPS, inviteFriendRows } from "./inviteGuideModel";
import { useReferralListView, withReferralCategory, type ReferralListViewState } from "./inviteListView";

/** A chip: 36 high inside a 44 touch; picked is Tint with Bold Green text, the rest white with a Line edge. */
function Chip({ label, on, onPress }: { label: string; on: boolean; onPress(): void }) {
  const g = useGuide();
  return (
    <MotionPressable hoverLift={false} accessibilityRole="button" aria-pressed={on} onPress={() => { if (!on) playHaptic("segmentChange"); onPress(); }} style={{ alignItems: "center", flexDirection: "row", flexShrink: 0, height: 44 }}>
      <View
        style={{
          alignItems: "center",
          backgroundColor: g.card,
          borderColor: g.line,
          borderRadius: GUIDE_ROUND,
          borderWidth: 1,
          flexDirection: "row",
          height: 36,
          paddingHorizontal: 14,
        }}
      >
        <GuideSelectedFill borderColor={g.tint} color={g.tint} outset={1} radius={GUIDE_ROUND} selected={on} />
        <GText bold={on} color={on ? g.green : g.ink} size={14}>
          {label}
        </GText>
      </View>
    </MotionPressable>
  );
}

/**
 * One friend, as drawn: a 40 Surface circle, the name, when they joined and
 * how far along they are (today's rule: a quiet pill until they shop, then ten
 * dots for the ten purchases that pay), what you have earned on the right.
 */
function FriendRow({ friendPurchaseLimit, last, row }: { friendPurchaseLimit?: number; last: boolean; row: ReferralInviteRow }) {
  const g = useGuide();
  const tc = useCopy();
  const progress = referralInviteProgress(row, friendPurchaseLimit);
  const label = tc(progress.label.text, progress.label.values);
  return (
    <View
      style={{ alignItems: "center", borderBottomColor: g.line, borderBottomWidth: last ? 0 : 1, flexDirection: "row", gap: 12, paddingHorizontal: 16, paddingVertical: 12 }}
    >
      <View style={{ alignItems: "center", backgroundColor: g.surface, borderRadius: GUIDE_ROUND, flexShrink: 0, height: 40, justifyContent: "center", width: 40 }}>
        <CircleUserRound color={g.ink3} size={24} />
      </View>
      <View style={{ flex: 1, gap: 2, minWidth: 0 }}>
        <GText numberOfLines={1} size={16}>
          {row.user}
        </GText>
        <GText color={g.ink3} size={12}>
          {tc("Joined {date}", { date: row.date })}
        </GText>
        {progress.dots === null ? (
          <View style={{ alignItems: "center", alignSelf: "flex-start", backgroundColor: g.surface, borderRadius: GUIDE_ROUND, flexDirection: "row", height: 22, paddingHorizontal: 8 }}>
            <GText color={g.ink2} size={12}>
              {label}
            </GText>
          </View>
        ) : (
          <View style={{ alignItems: "center", flexDirection: "row", gap: 8 }}>
            <View style={{ flexDirection: "row", gap: 4 }}>
              {Array.from({ length: progress.dots.total }, (_, index) => (
                <View
                  key={index}
                  style={{ backgroundColor: index < (progress.dots?.filled ?? 0) ? g.green : g.lineStrong, borderRadius: 4, height: 8, width: 8 }}
                />
              ))}
            </View>
            <GText color={g.ink2} size={12}>
              {label}
            </GText>
          </View>
        )}
      </View>
      <View style={{ alignItems: "flex-end" }}>
        <GText bold size={16}>
          {formatReferralEarned(row.bonusEarned, row.bonusCurrency)}
        </GText>
        <GText color={g.ink3} size={12}>
          {tc("earned")}
        </GText>
        {referralInviteTakenBack(row) ? (
          <GText color={g.ink3} size={12} testID="invite-friend-taken-back">
            {tc("Taken back")}
          </GText>
        ) : null}
      </View>
    </View>
  );
}

/**
 * "เพื่อนของฉัน" tab (owner kept today's list, 2026-10-14): today's three chips
 * over one Line-edged card of friends. While the list cannot load, its own
 * loading or error card stands in its place.
 */
export function InviteFriendsTab({
  friendPurchaseLimit,
  friends,
  friendsState,
  viewState,
}: {
  /** The live purchase ceiling (#2598); absent keeps the shipped default. */
  friendPurchaseLimit?: number;
  friends: readonly ReferralInviteRow[] | null;
  friendsState: ReactNode | null;
  /** The chip and the page, kept by the screen (useReferralListView); left out, the list keeps its own. */
  viewState?: ReferralListViewState;
}) {
  const g = useGuide();
  const tc = useCopy();
  const ownViewState = useReferralListView();
  const { view, setView } = viewState ?? ownViewState;
  const { category: chip, friendsPage: page } = view;
  if (friends === null) {
    return <View style={{ borderColor: g.line, borderRadius: 16, borderWidth: 1, marginTop: 36, overflow: "hidden" }}>{friendsState}</View>;
  }
  const rows = inviteFriendRows(friends, chip);
  const { pageCount, pageRows, safePage } = paginateWalletTransactions(rows, page);
  return (
    <View style={{ marginTop: 36 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {INVITE_FRIEND_CHIPS.map((item) => (
          <Chip
            key={item.id}
            label={tc(item.label)}
            on={chip === item.id}
            onPress={() => setView((current) => withReferralCategory(current, item.id))}
          />
        ))}
      </View>
      <View style={{ borderColor: g.line, borderRadius: 16, borderWidth: 1, marginTop: 12, overflow: "hidden" }}>
        {rows.length === 0 ? (
          <CustomerRouteState
            body={tc("Share with friends and earn rewards together!")}
            embedded
            reason="zero"
            title={tc("It's been a while since your last invite.")}
            variant="empty"
            wide
          />
        ) : (
          pageRows.map((row, index) => (
            <FriendRow friendPurchaseLimit={friendPurchaseLimit} key={`${row.date}-${row.user}`} last={index === pageRows.length - 1} row={row} />
          ))
        )}
      </View>
      {pageCount > 1 ? (
        <ListPagination
          accessibilityLabel={tc("Invite pages")}
          onChangePage={(next) => setView((current) => ({ ...current, friendsPage: Math.min(Math.max(next, 1), pageCount) }))}
          page={safePage}
          pageCount={pageCount}
          placement="bottom"
          summaryTemplate="Page {page} of {pageCount} · {total} invites"
          testIDPrefix="invite-guide-pagination"
          total={rows.length}
        />
      ) : null}
    </View>
  );
}
