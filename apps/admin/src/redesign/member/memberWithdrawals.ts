import { parseBilingualAccountName, sumMoneyLines } from "@gogocash/contracts";

import {
  addWithdrawAmounts,
  formatWithdrawAmount,
} from "@/components/withdraw/withdrawAmountBreakdown";
import { withdrawWalletLabel } from "@/lib/withdrawRowDisplay";
import type { DataWithdrawsList } from "@/types/api";
import type { WithdrawList, WithdrawMethod } from "@/types/withdraw";

import { EMPTY_VALUE, formatDateTimeParts } from "../format";
import type { StatusTone } from "../ui/statusTones";
import {
  canonicalStatus,
  isOpenRequest,
  payToLines,
  payoutKind,
  withdrawBoardPill,
  withdrawDisplayStatus,
  type PayToLine,
} from "../withdraw/withdrawModel";

/**
 * Board 5A, "Withdrawals" (MemberC, withdrawals view): the four figures, the
 * saved payout methods and the member's requests, from the list-check read.
 * A request opens the Withdraw page's own review panel.
 */

/**
 * A baht figure is cut to satang and a token figure keeps its six decimals,
 * both cut, never rounded (#3106 owner call 3).
 */
const money = (amount: number, currency = "THB") => {
  const code = currency || "THB";
  return `${formatWithdrawAmount(amount, code)} ${code}`;
};

const requests = (count: number) =>
  `${count} ${count === 1 ? "request" : "requests"}`;

/** Bank transfers in baht: the figures never add a crypto amount to baht. */
const inBaht = (row: WithdrawList) => {
  const code = String(row.currency ?? "")
    .trim()
    .toUpperCase();
  return code ? code === "THB" : row.method === "bank_transfer";
};

const finite = (amount: unknown) =>
  typeof amount === "number" && Number.isFinite(amount) ? amount : 0;

const net = (row: WithdrawList) => finite(row.amount_net);

/**
 * The MCB leg of a GGC + MCB request is its own row pointing at its GoGoCash
 * parent. One request is one row here, as on the Withdraw page, with both
 * legs added up.
 */
function pairLegs(rows: readonly WithdrawList[]) {
  const ids = new Set(rows.map((row) => String(row._id)));
  const isLeg = (row: WithdrawList) =>
    Boolean(row.parent_withdraw_id) && ids.has(String(row.parent_withdraw_id));
  const legs = new Map(
    rows.filter(isLeg).map((row) => [String(row.parent_withdraw_id), row]),
  );
  return rows
    .filter((row) => !isLeg(row))
    .map((source) => {
      const mcb = legs.get(String(source._id)) ?? null;
      return {
        source,
        mcb,
        // Both legs share the request's currency, so a token pair adds at six decimals.
        asked: addWithdrawAmounts(
          [finite(source.amount_total), finite(mcb?.amount_total)],
          source.currency,
        ),
        received: addWithdrawAmounts(
          [net(source), mcb ? net(mcb) : 0],
          source.currency,
        ),
      };
    });
}

const SETTLED = new Set(["approved", "paid", "completed"]);

/** "1 in USDT · 2 in USDC": requests the baht figure leaves out. */
function otherCurrencies(rows: readonly WithdrawList[]): string {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const code =
      String(row.currency ?? "")
        .trim()
        .toUpperCase() || "crypto";
    counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  return [...counts].map(([code, count]) => `${count} in ${code}`).join(" · ");
}

function figure(
  rows: readonly WithdrawList[],
  test: (status: string) => boolean,
  detail: (baht: readonly WithdrawList[]) => string = (baht) =>
    requests(baht.length),
) {
  const picked = rows.filter((row) => test(canonicalStatus(row.status)));
  const baht = picked.filter(inBaht);
  const others = otherCurrencies(picked.filter((row) => !inBaht(row)));
  const none = others ? "No THB requests" : "No requests";
  return {
    value: money(baht.reduce((total, row) => total + net(row), 0)),
    sub: [baht.length ? detail(baht) : none, others]
      .filter(Boolean)
      .join(" · "),
  };
}

export function withdrawStats(legs: readonly WithdrawList[]) {
  // A GGC + MCB request counts once.
  const rows = pairLegs(legs).map(({ source, mcb, asked, received }) =>
    mcb ? { ...source, amount_total: asked, amount_net: received } : source,
  );
  return {
    requested: figure(rows, isOpenRequest, (open) => {
      const asked = sumMoneyLines(open.map((row) => finite(row.amount_total)));
      return `${requests(open.length)} · asked ${money(asked)}`;
    }),
    rejected: figure(rows, (status) => status === "rejected"),
    returned: figure(
      rows,
      (status) => status === "returned",
      (returned) => `${requests(returned.length)} · back to the wallet`,
    ),
    withdrawn: figure(rows, (status) => SETTLED.has(status)),
  };
}

function names(accountName: string | null | undefined) {
  const { englishName, thaiName } = parseBilingualAccountName(
    accountName?.trim() ?? "",
  );
  return { name: englishName.trim(), thai: thaiName.trim() };
}

export type PayoutMethodLine = {
  id: string;
  n: string;
  bank: string;
  name: string;
  thai: string;
  number: string;
  method: string;
  isDefault: boolean;
};

const methodWord = (row: { method?: string; bank_name: string }) => {
  if ((row.method ?? "bank_transfer") !== "bank_transfer") return "Crypto";
  return payoutKind({ method: "bank_transfer", bank_name: row.bank_name }) ===
    "promptpay"
    ? "PromptPay"
    : "Bank transfer";
};

export function payoutMethodLines(
  methods: readonly WithdrawMethod[],
): PayoutMethodLine[] {
  return methods.map((method, index) => {
    const { name, thai } = names(method.account_name);
    return {
      id: method._id,
      n: String(index + 1),
      bank: method.bank_name?.trim() || EMPTY_VALUE,
      name: name || thai || EMPTY_VALUE,
      thai: name ? thai : "",
      number: String(method.account_no ?? "").trim() || EMPTY_VALUE,
      method: methodWord(method),
      isDefault: method.is_default === true,
    };
  });
}

export type RequestLine = {
  id: string;
  n: string;
  wallet: "GGC" | "MCB" | "GGC + MCB";
  requested: string;
  net: string;
  pill: { label: string; tone: StatusTone; toneClass?: string };
  method: string;
  /** Bank, ac. no., TH name, EN name (crypto: network, token, wallet). */
  details: PayToLine[];
  slip: string;
  date: string;
  time: string;
  /** Why it is Awaiting details; empty for every other state. */
  statusNote: string;
  /** Update on a request still waiting on the admin, View on the rest. */
  action: "Update" | "View";
  /** The row the Withdraw page's review panel reads. */
  row: DataWithdrawsList;
};

/**
 * Awaiting details means the bank check failed and the member re-checks their
 * withdrawal method; no reason is shown (owner, 25 Oct 2026).
 */
const awaitingNote = (source: WithdrawList) =>
  canonicalStatus(source.status) === "awaiting_payout_details"
    ? "Member to re-check their withdrawal method"
    : "";

export function requestLines(
  rows: readonly WithdrawList[],
  user: { _id?: string; username?: string; email?: string; wallet?: string },
): RequestLine[] {
  return pairLegs(rows)
    .sort(
      (a, b) =>
        new Date(b.source.createdAt).getTime() -
        new Date(a.source.createdAt).getTime(),
    )
    .map(({ source, mcb, asked, received }, index) => {
      const row = {
        ...source,
        user_id: {
          _id: user._id ?? String(source.user_id ?? ""),
          address: user.wallet ?? "",
          email: user.email ?? "",
          username: user.username ?? "",
        },
        // The review panel reads both legs from this one row.
        ...(mcb ? { mycashback_companion: mcb } : {}),
      } as unknown as DataWithdrawsList;
      const currency = String(source.currency ?? "").trim() || "THB";
      const when = formatDateTimeParts(source.createdAt);
      return {
        id: source._id,
        n: String(index + 1),
        wallet: mcb ? "GGC + MCB" : withdrawWalletLabel(source.mycashback_id),
        requested: money(asked, currency),
        net: money(received, currency),
        pill: withdrawBoardPill(withdrawDisplayStatus(source)),
        statusNote: awaitingNote(source),
        method: methodWord(source),
        details: payToLines(row),
        slip: String(source.slip_file ?? "").trim() ? "Attached" : "N/A",
        date: when.date,
        time: when.time,
        action: isOpenRequest(source.status) ? "Update" : "View",
        row,
      };
    });
}

export type RequestFilter = {
  status: string;
  wallet: string;
  method: string;
  search: string;
};

export function filterRequests(
  lines: readonly RequestLine[],
  filter: RequestFilter,
): RequestLine[] {
  const search = filter.search.trim().toLowerCase();
  return lines.filter(
    (line) =>
      (!filter.status || line.pill.label === filter.status) &&
      // A GGC + MCB request shows under GGC and under MCB.
      (!filter.wallet || line.wallet.split(" + ").includes(filter.wallet)) &&
      (!filter.method || line.method === filter.method) &&
      (!search ||
        [
          ...line.details.map((detail) => detail.value),
          line.requested,
          line.net,
        ].some((part) => part.toLowerCase().includes(search))),
  );
}
