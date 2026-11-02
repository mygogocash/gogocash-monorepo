/**
 * Page 61 · Winners (#4251) view helpers. The boards live on the private
 * canvas (tab "Quest · pages 57–64", page 61, boards 1A to 1E); the copy and
 * the rules are pinned here from the ticket and its 1 Nov ready check.
 *
 * The page reads the quest list and the quest's leaderboard, and decides
 * nothing about money: the quest prize credit (`POST
 * /withdraw/distribute-quest-rank`) checks the round, the holder and the
 * amount again, and every refusal reaches the admin in its own words.
 */
import {
  ADMIN_V2_QUEST_PRIZE_CURRENCIES,
  cutMoney2,
  type AdminV2QuestPrizeCurrency,
  type AdminV2QuestPrizeRequest,
} from "@gogocash/contracts";

import {
  questHasReferralPurchaseTask,
  questWinnerGate,
  type QuestWinnerGateState,
} from "@/components/quest/questWinnerGate";
import type { QuestLeaderboardRow, ResponseQuestDate } from "@/types/quest";

import {
  formatDateTimeLine,
  formatDateTimeParts,
  formatMoney,
} from "../format";

/**
 * Whether the server keeps the reason (#4368, BE-33). Until it ships, today's
 * API answers 400 "property reason should not exist" to a body that carries
 * one, so the reason box is drawn greyed "Waiting on the server" and the
 * request never sends it. Flip this in the PR that follows #4368 onto main.
 */
export const QUEST_PRIZE_REASON_LIVE = false;

/** The section of the leaderboard a page of the table shows, 10 rows first. */
export const WINNERS_PAGE_SIZES = [10, 25, 50] as const;

type GateQuest = Pick<
  ResponseQuestDate,
  | "start_date"
  | "end_date"
  | "reward_distribution_delay_days"
  | "reward_distribution_scheduled_at"
  | "reward_status"
  | "tasks"
>;

/** One line under the picker, in the board's words. */
export type WinnersLine = {
  /** `confirmation`: the green line (1A). `rule`: the amber line (1B). */
  tone: "confirmation" | "rule";
  text: string;
};

export type WinnersGate = {
  state: QuestWinnerGateState;
  /** Emails, their copy buttons and Pay into wallet need this. */
  final: boolean;
  line: WinnersLine;
};

function instant(value: Date | string | null | undefined): number | null {
  if (value == null) return null;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

/**
 * When the order stops moving: the classic gate's own settle instant, read at
 * the moment just after the round ended (so a settled round still has one).
 * A delay of 0 settles at the end itself. Null when the end cannot be read.
 */
export function winnersOrderFixedAt(quest: GateQuest): Date | null {
  const end = instant(quest.end_date);
  if (end === null) return null;
  const atEnd = questWinnerGate({
    startDate: quest.start_date,
    endDate: quest.end_date,
    rewardDistributionDelayDays: quest.reward_distribution_delay_days,
    rewardDistributionScheduledAt: quest.reward_distribution_scheduled_at,
    rewardStatus: false,
    now: new Date(end + 1),
  });
  return atEnd.opensAt ?? new Date(end);
}

/**
 * Where the round stands, from the classic winner gate (`questWinnerGate`):
 * the same dates, the same 09:00 Bangkok settle and the same fail-closed
 * answer for unreadable dates. Emails open only on `final` and `paid`.
 */
export function winnersGate(quest: GateQuest, nowMs: number): WinnersGate {
  const referral = questHasReferralPurchaseTask(quest);
  const gate = questWinnerGate({
    startDate: quest.start_date,
    endDate: quest.end_date,
    rewardDistributionDelayDays: quest.reward_distribution_delay_days,
    rewardDistributionScheduledAt: quest.reward_distribution_scheduled_at,
    rewardStatus: quest.reward_status,
    hasReferralPurchaseTask: referral,
    now: new Date(nowMs),
  });
  const fixedAt = winnersOrderFixedAt(quest);
  const fixedWords = fixedAt ? formatDateTimeLine(fixedAt) : null;
  const referralCaveat = referral
    ? " A referral second half can still land and move the order."
    : "";
  switch (gate.state) {
    case "paid":
      return {
        state: gate.state,
        final: true,
        line: {
          tone: "confirmation",
          text: `Prizes sent: this is the record of who was paid.${
            fixedWords ? ` The order was fixed on ${fixedWords}.` : ""
          }`,
        },
      };
    case "final":
      return {
        state: gate.state,
        final: true,
        line: {
          tone: "confirmation",
          text: `Final: safe to announce. The order was fixed on ${
            fixedWords ?? formatDateTimeLine(quest.end_date)
          }.${referralCaveat}`,
        },
      };
    case "settling":
      return {
        state: gate.state,
        final: false,
        line: {
          tone: "rule",
          text: `Not final yet: the order locks on ${formatDateTimeLine(
            gate.opensAt ?? fixedAt ?? quest.end_date,
          )}. Emails stay hidden until then.`,
        },
      };
    case "running":
      return {
        state: gate.state,
        final: false,
        line: {
          tone: "rule",
          text: `Not final yet: the round runs until ${formatDateTimeLine(
            quest.end_date,
          )} and the order locks on ${fixedWords ?? formatDateTimeLine(quest.end_date)}. Emails stay hidden until then.`,
        },
      };
    case "not_started":
      return {
        state: gate.state,
        final: false,
        line: {
          tone: "rule",
          text:
            instant(quest.end_date) === null
              ? "This round's dates can't be read, so emails stay hidden."
              : `Not started: the round starts on ${formatDateTimeLine(
                  quest.start_date,
                )}, so nobody has points yet.`,
        },
      };
    default: {
      const unreachable: never = gate.state;
      return unreachable;
    }
  }
}

/**
 * Whether the list on screen was read once the order was fixed, so its emails,
 * Copy all and Pay into wallet may show. A list read before the lock and still
 * on screen is the old order: the page left open across 09:00 while the 30 s
 * clock turns the round final, or a list cached before the lock and served
 * again when the admin comes back (the admin client does not refetch on
 * mount).
 *
 * `readAtMs` is when the list was read (`dataUpdatedAt`; 0 when nothing was).
 * A lock still ahead of `nowMs` (a round paid before it) or one that cannot be
 * read (a paid round with unreadable dates) puts no bound on the read: the
 * list is then the record of who was paid.
 */
export function listReadAfterLock(
  quest: GateQuest,
  readAtMs: number,
  nowMs: number,
): boolean {
  if (!(readAtMs > 0)) return false;
  const fixedMs = winnersOrderFixedAt(quest)?.getTime() ?? null;
  if (fixedMs === null || fixedMs > nowMs) return true;
  return readAtMs >= fixedMs;
}

/** The amber line while a final round's list on screen predates its lock. */
export function staleListLine(quest: GateQuest): WinnersLine {
  const fixedAt = winnersOrderFixedAt(quest) ?? quest.end_date;
  return {
    tone: "rule",
    text: `The order was fixed on ${formatDateTimeLine(
      fixedAt,
    )}, after this list was read. Emails stay hidden until the list is read again.`,
  };
}

/** The quest's name, else its dates: "Quest 01/06/2026 to 30/06/2026". */
export function questOptionLabel(quest: ResponseQuestDate): string {
  const name = quest.name?.trim();
  if (name) return name;
  const start = formatDateTimeParts(quest.start_date).date;
  const end = formatDateTimeParts(quest.end_date).date;
  return `Quest ${start} to ${end}`;
}

/**
 * The picker's order: the latest end first. Opens on the newest round that
 * has started, since a round that has not started has nobody on its board.
 *
 * Draft revisions stay out, as on Quest home: a draft carries the published
 * round's name, and a prize paid from it would be keyed to the draft's id,
 * which the server's duplicate check does not link to the published round.
 */
export function orderedQuests(
  quests: readonly ResponseQuestDate[],
): ResponseQuestDate[] {
  return quests
    .filter((quest) => quest.publication_status !== "draft")
    .sort((a, b) => (instant(b.end_date) ?? 0) - (instant(a.end_date) ?? 0));
}

export function defaultQuestId(
  quests: readonly ResponseQuestDate[],
  nowMs: number,
): string {
  const ordered = orderedQuests(quests);
  const started = ordered.find((quest) => {
    const start = instant(quest.start_date);
    return start !== null && start <= nowMs;
  });
  return (started ?? ordered[0])?._id ?? "";
}

export type PaidWords = "Paid" | "Unpaid" | "No prize";

/** The Paid column, as the classic payout cell reads `payout_status`. */
export function paidWords(row: QuestLeaderboardRow): PaidWords {
  if (row.payout_status === "paid") return "Paid";
  if (row.payout_status === "not_funded" || !(row.reward > 0)) {
    return "No prize";
  }
  return "Unpaid";
}

/** The small line under the points (decision 2): "Quest 150 · Referral 50 · Social 25". */
export function bonusLine(row: QuestLeaderboardRow): string {
  const count = (value: number | undefined) =>
    Number(value || 0).toLocaleString("en-US");
  return `Quest ${count(row.extra_point_received)} · Referral ${count(
    row.extra_point_referral,
  )} · Social ${count(row.point_social_reward)}`;
}

/**
 * "Copy all winner emails": the members who hold a prize, in rank order, each
 * address once. Only offered once the round is final (decision 1).
 */
export function winnerEmails(rows: readonly QuestLeaderboardRow[]): string[] {
  const seen = new Set<string>();
  const emails: string[] = [];
  for (const row of [...rows].sort((a, b) => a.rank - b.rank)) {
    const email = row.email?.trim();
    if (!(row.reward > 0) || !email || seen.has(email)) continue;
    seen.add(email);
    emails.push(email);
  }
  return emails;
}

/**
 * Who may press Pay into wallet: the API's `@Roles('superadmin')` with
 * `@MoneyApproval()`, which admits a Super Admin and the built-in Accountant
 * (ready check, 1 Nov). Every other role sees the Unpaid pill only. The page
 * also needs head office (`isHq`): the credit refuses a country-scoped admin
 * with "Minting stays HQ-only." whatever the role.
 *
 * With WITHDRAW_APPROVAL_ACCOUNTANT_ONLY=1 the API narrows the route to
 * `withdraw:approve` holders, so a Super Admin without the Accountant role is
 * refused. The browser cannot see that flag; as on the Withdraw page
 * (`withdrawActions.ts`), the API's 403 reaches the admin in its own words.
 */
export function canPayQuestPrize(
  role: string | null | undefined,
  apiRole: string | null | undefined,
): boolean {
  return (
    role === "super_admin" ||
    role === "accountant" ||
    apiRole === "superadmin" ||
    apiRole === "accountant"
  );
}

/** The classic page's payout key, so a retry answers the first credit. */
export function questPrizeKey(
  questId: string,
  rank: number,
  userId: string,
): string {
  return `legacy:quest:${questId}:rank:${rank}:user:${userId}`;
}

/**
 * The prize's currency as the server reads it on the credit
 * (`String(row.currency || 'THB').toUpperCase()`): a rank prize's currency is
 * free text, so a stored `thb` is THB and is paid like it.
 */
export function prizeCurrency(
  row: Pick<QuestLeaderboardRow, "currency">,
): string {
  return String(row.currency || "THB").toUpperCase();
}

/**
 * The prize on screen: cut to 2 decimals, never rounded (#3106), so a
 * `1234.567` THB prize reads `1,234.56 THB` in the cell, the tick, the button
 * and the confirmation. The credit still sends `row.reward` exactly, since the
 * server compares it with the stored prize.
 */
export function prizeWords(
  row: Pick<QuestLeaderboardRow, "reward" | "currency">,
): string {
  return formatMoney(cutMoney2(row.reward).toFixed(2), prizeCurrency(row));
}

export function isQuestPrizeCurrency(
  value: string,
): value is AdminV2QuestPrizeCurrency {
  return ADMIN_V2_QUEST_PRIZE_CURRENCIES.some((code) => code === value);
}

/**
 * The credit's body: the rank, the member and the prize the admin saw. The
 * reason joins only once the server keeps it (`QUEST_PRIZE_REASON_LIVE`).
 */
export function questPrizeRequest(
  questId: string,
  row: QuestLeaderboardRow,
  currency: AdminV2QuestPrizeCurrency,
  reason: string,
): AdminV2QuestPrizeRequest {
  const body: AdminV2QuestPrizeRequest = {
    quest_id: questId,
    rank: row.rank,
    user: row.user_id,
    expected_amount: row.reward,
    expected_currency: currency,
  };
  const trimmed = reason.trim();
  if (QUEST_PRIZE_REASON_LIVE && trimmed) body.reason = trimmed;
  return body;
}
