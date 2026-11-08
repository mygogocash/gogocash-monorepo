"use client";

import type {
  ReferralReceipt,
  ReferralReceiptLine,
} from "@/types/adminModules";

import { EMPTY_VALUE, formatDateTimeParts } from "../format";
import { FrameIcon } from "../frame/frameIcons";
import { bonusWords } from "../referral-payouts/referralPayoutsModel";
import DataTable, { type DataTableColumn } from "../ui/DataTable";
import IdCopy from "../ui/IdCopy";
import StatusPill from "../ui/StatusPill";
import MemberStat from "./MemberStat";
import { referralAmount } from "./memberReferrals";

/**
 * Why one friend earned their inviter what the Referrals table says (board 8A,
 * View), drawn with kit parts inside the kit Dialog (#5468). The classic
 * `ReferralReceiptPanel` stays for its three classic users.
 *
 * THE TOTALS ARE THE LINES. Both come from the same records on the server, so
 * the foot always equals the Earn column that opened it. Money goes through
 * `referralAmount`, the same cut to two decimals the Earn column uses, so the
 * table's "40.00" is the receipt's "40.00", never "40".
 *
 * ROUNDS DOWN, ALWAYS. A bonus of 11.4 pays 11. Without the note at the foot,
 * lines that each lost a fraction read as an arithmetic error.
 */

const CURRENCY = "THB";

function dateOf(iso: string | null): string {
  return iso ? formatDateTimeParts(iso).date : EMPTY_VALUE;
}

/** The amount over its currency, right-aligned, as the Earn column draws it. */
function Money({ value }: { value: number | null }) {
  return (
    <span className="flex flex-col items-end tabular-nums">
      <span className="text-ggc-body text-ggc-ink font-medium">
        {value === null ? EMPTY_VALUE : referralAmount(value)}
      </span>
      <span className="text-ggc-caption text-ggc-ink-faint">{CURRENCY}</span>
    </span>
  );
}

const COLUMNS: readonly DataTableColumn<ReferralReceiptLine>[] = [
  {
    key: "conversion",
    header: "Conversion ID",
    width: "minmax(0, 1.3fr)",
    cell: (line) =>
      line.conversion_id ? (
        <IdCopy id={line.conversion_id} copyLabel="Copy conversion ID" />
      ) : (
        EMPTY_VALUE
      ),
  },
  {
    key: "received",
    header: "Friend received",
    width: "minmax(0, 1fr)",
    type: "money",
    cell: (line) => <Money value={line.friend_received} />,
  },
  {
    key: "percent",
    header: "Bonus %",
    width: "80px",
    align: "end",
    cell: (line) => (
      <span className="text-ggc-body text-ggc-ink-muted tabular-nums">
        {line.percent}%
      </span>
    ),
  },
  {
    key: "bonus",
    header: "Bonus",
    width: "minmax(0, 1fr)",
    type: "money",
    cell: (line) => <Money value={line.bonus} />,
  },
  {
    // 18B (#4812, R119): a paid bonus taken back says so here; its money
    // stays in the totals.
    key: "status",
    header: "Status",
    width: "minmax(0, 1.2fr)",
    align: "end",
    cell: (line) => (
      <span className="text-ggc-body text-ggc-ink">
        {bonusWords(line.state, line.takenBack)}
      </span>
    ),
  },
  {
    // Paid last, by the owner's call on 2026-09-13: the arithmetic first, the
    // date as the stamp on the end of it.
    key: "paid",
    header: "Paid",
    width: "100px",
    align: "end",
    cell: (line) => (
      <span className="text-ggc-body text-ggc-ink tabular-nums">
        {dateOf(line.paid_at)}
      </span>
    ),
  },
];

export default function MemberReferralReceipt({
  receipt,
}: {
  receipt: ReferralReceipt;
}) {
  const { friend, inviter, lines, totals, maxConversions } = receipt;
  /*
   * Did any line lose a fraction? Compare the EXACT product with what was
   * paid, so the note appears only when the arithmetic on screen genuinely
   * comes out short.
   */
  const roundedDown = lines.some(
    (line) =>
      line.friend_received !== null &&
      (line.friend_received * line.percent) / 100 !== line.bonus,
  );

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-ggc-caption text-ggc-ink-faint m-0">Referral</p>
        <div className="flex flex-wrap items-center gap-2">
          {/* The Dialog's title is the h2 ("Referral receipt"), so the names
              under it are the h3. */}
          <h3 className="text-ggc-card-title text-ggc-ink m-0 flex flex-wrap items-center gap-2 font-bold">
            <span>{inviter.name || EMPTY_VALUE}</span>
            <FrameIcon
              name="chevronRight"
              size={16}
              className="text-ggc-ink-faint"
            />
            <span className="sr-only">invited</span>
            <span>{friend.name || EMPTY_VALUE}</span>
          </h3>
          <StatusPill
            tone="positive"
            label={`Joined ${dateOf(friend.createdAt)}`}
          />
        </div>
        <span className="text-ggc-body text-ggc-ink-muted flex min-w-0 items-center gap-1.5">
          <span>Friend ID</span>
          {friend.id ? (
            <IdCopy
              id={friend.id}
              copyLabel="Copy friend user ID"
              size="id-body"
            />
          ) : (
            EMPTY_VALUE
          )}
        </span>
      </div>

      <div className="grid grid-cols-3 gap-3">
        <MemberStat
          icon="users"
          label="Conversions"
          value={String(totals.slots)}
          sub={maxConversions > 0 ? `of ${maxConversions}` : "no limit"}
        />
        <MemberStat
          icon="wallet"
          label="Friend received"
          value={referralAmount(totals.friendReceived)}
          sub={CURRENCY}
        />
        <MemberStat
          icon="gift"
          label="Inviter earned"
          value={referralAmount(totals.earned)}
          sub={CURRENCY}
        />
      </div>

      {lines.length === 0 ? (
        <p className="border-ggc-line text-ggc-body text-ggc-ink-muted rounded-ggc-xl m-0 border border-dashed p-5 text-center">
          This friend has not made a purchase that paid the inviter yet.
        </p>
      ) : (
        <div className="flex min-w-0 flex-col gap-2">
          <p className="text-ggc-caption text-ggc-ink-faint m-0">
            Conversions · newest first · the totals count paid bonuses only
          </p>
          <DataTable
            title="Conversions behind this referral"
            columns={COLUMNS}
            rows={lines}
            rowKey={(line) => line.conversion_id}
            density="compact"
            minWidth={680}
            stacked={{
              title: (line) =>
                `Conversion ${line.conversion_id || "with no ID"}`,
              // Under the receipt's h3 (the inviter and the friend).
              headingLevel: 4,
              status: "status",
              facts: ["received", "percent", "bonus", "paid"],
            }}
          />
          <p className="text-ggc-body text-ggc-ink m-0 flex flex-wrap justify-end gap-x-4 tabular-nums">
            <span className="text-ggc-ink-muted mr-auto">
              {totals.conversions === 1
                ? "1 conversion"
                : `${totals.conversions} conversions`}
            </span>
            <span>
              Friend received {referralAmount(totals.friendReceived)} {CURRENCY}
            </span>
            <span className="font-bold">
              Inviter earned {referralAmount(totals.earned)} {CURRENCY}
            </span>
          </p>
          {roundedDown ? (
            <p className="text-ggc-caption text-ggc-ink-faint m-0">
              Bonuses are rounded down, never up, so the lines can add up to
              slightly less than the percentage alone suggests.
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}
