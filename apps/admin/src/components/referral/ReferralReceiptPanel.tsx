"use client";

import CopyButton from "@/components/ui/CopyButton";
import type { ReferralReceipt } from "@/types/adminModules";
import { bonusStateLabelOf } from "./referralBonusState";

/**
 * Why one friend earned their inviter what the Referrals table says.
 *
 * The table gives a total; this gives the lines behind it. That is the whole
 * job — someone looking at "131 THB" and asking where it came from, and the
 * answer being on screen rather than in a database.
 *
 * THE TOTALS ARE THE LINES. Both come from the same records on the server, so
 * the foot of this panel always equals the Earn column that opened it. They
 * cannot drift, and if they ever disagree the fault is real.
 *
 * ROUNDS DOWN, ALWAYS. A bonus of 11.4 pays 11. Without the note at the foot,
 * five lines that each lost a fraction read as an arithmetic error.
 */

const CURRENCY = "THB";

function dateOf(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function amount(value: number | null): string {
  return value === null ? "—" : value.toLocaleString();
}

/** Amount over its currency — the pattern the offers table uses. */
function Money({ value }: { value: number | null }) {
  return (
    <>
      <div className="text-head-sm font-medium text-gray-900 dark:text-white">
        {amount(value)}
      </div>
      <div className="text-head-sm-desc text-gray-600 dark:text-gray-400">
        {CURRENCY}
      </div>
    </>
  );
}

const HEAD =
  "px-2 py-2 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400";

export default function ReferralReceiptPanel({
  receipt,
}: {
  receipt: ReferralReceipt;
}) {
  const { friend, inviter, lines, totals, maxConversions } = receipt;
  /*
   * Did any line lose a fraction? Compare the EXACT product with what was
   * paid — not the floored product, which is what was paid and would never
   * differ. The note only appears when the arithmetic on screen genuinely
   * comes out short.
   */
  const roundedDown = lines.some(
    (line) =>
      line.friend_received !== null &&
      (line.friend_received * line.percent) / 100 !== line.bonus,
  );

  return (
    <div className="min-w-0">
      <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
        Referral
      </p>
      <div className="mt-0.5 flex flex-wrap items-center gap-2">
        <h4 className="text-head-md font-semibold text-gray-900 dark:text-white">
          {inviter.name || "—"}
        </h4>
        <span className="text-head-sm-desc text-gray-600 dark:text-gray-400">
          →
        </span>
        <h4 className="text-head-md font-semibold text-gray-900 dark:text-white">
          {friend.name || "—"}
        </h4>
        {/* design-ok: the same pill, class for class, as the Create Ac. column
            in the table this opens from. Two greens a shade apart on one
            screen read as two different meanings. */}
        <span className="inline-flex rounded-full bg-green-100 px-2 py-1 text-xs font-semibold text-green-800 dark:bg-green-900 dark:text-green-200">
          {`Joined ${dateOf(friend.createdAt)}`}
        </span>
      </div>
      <div className="text-head-sm-desc flex items-center text-gray-600 dark:text-gray-400">
        <span>Friend ID: {friend.id || "-"}</span>
        <CopyButton value={friend.id} title="Copy friend user ID" />
      </div>

      <div className="mt-4 grid grid-cols-3 gap-3">
        <div className="rounded-xl border border-gray-200 p-3 dark:border-gray-800">
          <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
            Conversions
          </p>
          <p className="text-head-lg mt-0.5 font-semibold text-gray-900 tabular-nums dark:text-white">
            {totals.slots}
          </p>
          <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
            {maxConversions > 0 ? `of ${maxConversions}` : "no limit"}
          </p>
        </div>
        <div className="rounded-xl border border-gray-200 p-3 dark:border-gray-800">
          <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
            Friend received
          </p>
          <p className="text-head-lg mt-0.5 font-semibold text-gray-900 tabular-nums dark:text-white">
            {totals.friendReceived.toLocaleString()}
          </p>
          <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
            {CURRENCY}
          </p>
        </div>
        <div className="rounded-xl border border-gray-200 p-3 dark:border-gray-800">
          <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
            Inviter earned
          </p>
          <p className="text-head-lg mt-0.5 font-semibold text-gray-900 tabular-nums dark:text-white">
            {totals.earned.toLocaleString()}
          </p>
          <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
            {CURRENCY}
          </p>
        </div>
      </div>

      {lines.length === 0 ? (
        <p className="text-head-sm-desc mt-5 rounded-xl border border-dashed border-gray-200 p-5 text-center text-gray-600 dark:border-gray-800 dark:text-gray-400">
          This friend has not made a purchase that paid the inviter yet.
        </p>
      ) : (
        <>
          <p className="text-head-sm-desc mt-5 mb-1 text-gray-600 dark:text-gray-400">
            Conversions · newest first · the totals count paid bonuses only
          </p>
          <div className="max-w-full min-w-0 overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="bg-gray-50 dark:bg-white/[0.02]">
                <tr>
                  {/*
                   * Paid last, by the owner's call on 2026-09-13. The lines are
                   * read left to right as "this purchase, this much cashback,
                   * this share, this bonus" — the arithmetic first, and the
                   * date as the stamp on the end of it.
                   */}
                  <th className={HEAD}>Conversion ID</th>
                  <th className={`${HEAD} text-right`}>Friend received</th>
                  <th className={`${HEAD} text-right`}>Bonus %</th>
                  <th className={`${HEAD} text-right`}>Bonus</th>
                  <th className={`${HEAD} text-right`}>Status</th>
                  <th className={`${HEAD} text-right`}>Paid</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                {lines.map((line) => (
                  <tr
                    key={line.conversion_id}
                    className="text-gray-800 dark:text-gray-200"
                  >
                    <td className="px-2 py-2 whitespace-nowrap">
                      <span className="text-head-sm-desc flex items-center text-gray-600 dark:text-gray-400">
                        <span className="tabular-nums">
                          {line.conversion_id || "—"}
                        </span>
                        <CopyButton
                          value={line.conversion_id}
                          title="Copy conversion ID"
                        />
                      </span>
                    </td>
                    <td className="px-2 py-2 text-right whitespace-nowrap">
                      <Money value={line.friend_received} />
                    </td>
                    <td className="text-head-sm px-2 py-2 text-right whitespace-nowrap text-gray-600 tabular-nums dark:text-gray-400">
                      {line.percent}%
                    </td>
                    <td className="px-2 py-2 text-right whitespace-nowrap">
                      <Money value={line.bonus} />
                    </td>
                    {/* 18B (#4812, R119): a paid bonus taken back says so
                        here; its money stays in the totals. */}
                    <td className="text-head-sm px-2 py-2 text-right whitespace-nowrap">
                      {bonusStateLabelOf(line.state, line.takenBack)}
                    </td>
                    <td className="text-head-sm px-2 py-2 text-right whitespace-nowrap tabular-nums">
                      {dateOf(line.paid_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-gray-200 dark:border-gray-800">
                  <td className="text-head-sm-desc px-2 py-3 text-gray-600 dark:text-gray-400">
                    {totals.conversions === 1
                      ? "1 conversion"
                      : `${totals.conversions} conversions`}
                  </td>
                  <td className="px-2 py-3 text-right whitespace-nowrap">
                    <Money value={totals.friendReceived} />
                  </td>
                  <td />
                  <td className="px-2 py-3 text-right whitespace-nowrap">
                    <Money value={totals.earned} />
                  </td>
                  {/* Under Status: a total of states would mean nothing. */}
                  <td />
                  {/* Under Paid: a total of dates would mean nothing. */}
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
          {roundedDown ? (
            <p className="text-head-sm-desc mt-3 text-gray-600 dark:text-gray-400">
              Bonuses are rounded down, never up — so the lines can add up to
              slightly less than the percentage alone suggests.
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
