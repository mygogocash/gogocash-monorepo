"use client";

import { useQuery } from "@tanstack/react-query";

import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { getUnpaidReferralBonuses } from "@/lib/api/adminV2MoneyHomeApi";
import { canFetchForCountrySet } from "@/lib/rbac";

import PageHeader from "../PageHeader";
import { thbText } from "../contested/contestedModel";
import { useStrandedAccounts } from "../contested/useContestedData";
import { formatDateTimeLine, formatMoney } from "../format";
import { visibleFrameSections } from "../frame/frameNav";
import {
  money,
  QUERY_ROOT,
  THB,
} from "../referral-payouts/referralPayoutsModel";
import PageContainer from "../ui/PageContainer";
import StateBlock from "../ui/StateBlock";
import { useWithdrawSummary } from "../withdraw/useWithdrawData";
import { withdrawHref } from "../withdraw/withdrawView";
import { OverviewGrid, OverviewRead, OverviewTile } from "./OverviewTiles";

const WAITING = "Withdraw requests waiting";
const TRANSFERRED = "Transferred, all time";
const OWED = "Referral bonuses not paid";
const STRANDED = "MyCashback accounts with no owner";

function plural(count: number, one: string, many: string) {
  return count === 1 ? one : many;
}

/** A Withdraw total in THB: a converted crypto leg makes it "≈" (#3509). */
function thbLine(amount: number, approx: boolean) {
  return `${approx ? "≈ " : ""}${formatMoney(amount, THB)}`;
}

/** `GET /admin/withdraw-summary`, the Withdraw page's own totals (#3523). */
function WithdrawTiles() {
  const query = useWithdrawSummary(undefined, true, "always");
  // The classic Withdraw table reads no `view`, and leaves pending requests
  // out unless asked, so only the redesigned page shows these numbers.
  const linked = isAdminDesignMixOn("withdraw");
  return (
    <OverviewRead
      name="Withdraw requests"
      about="the withdrawal totals"
      labels={[WAITING, TRANSFERRED]}
      query={query}
    >
      {({ pending, transferred }) => (
        <>
          <OverviewTile
            label={WAITING}
            href={
              linked
                ? withdrawHref({ view: "pending", tab: "review" })
                : undefined
            }
            value={pending.count}
            unit={plural(pending.count, "request", "requests")}
            lines={
              pending.count === 0
                ? ["Nothing to transfer"]
                : [
                    `${thbLine(pending.totalThb, pending.approx)} to transfer`,
                    ...(pending.oldestAt
                      ? [
                          `Oldest waiting since ${formatDateTimeLine(pending.oldestAt)}`,
                        ]
                      : []),
                  ]
            }
          />
          <OverviewTile
            label={TRANSFERRED}
            href={
              linked
                ? withdrawHref({ view: "transferred", tab: "all" })
                : undefined
            }
            value={transferred.count}
            unit={plural(transferred.count, "request", "requests")}
            lines={[
              `${thbLine(transferred.totalThb, transferred.approx)} sent`,
            ]}
          />
        </>
      )}
    </OverviewRead>
  );
}

/**
 * `GET /admin/referral-unpaid`, one row: its count and THB total across every
 * page. The key and read are the Referral payouts page's Not paid frame's, so
 * the two share one answer.
 */
function OwedTile() {
  const query = useQuery({
    queryKey: [...QUERY_ROOT, "owed-count"],
    queryFn: () => getUnpaidReferralBonuses({ page: 1, limit: 1 }),
    retry: false,
    refetchOnMount: "always",
  });
  return (
    <OverviewRead
      name={OWED}
      about="the unpaid referral bonuses"
      labels={[OWED]}
      query={query}
    >
      {({ meta }) => (
        <OverviewTile
          label={OWED}
          // The classic ledger has no owed list and reads no `view`.
          href={
            isAdminDesignMixOn("referral-payouts")
              ? "/referral-payouts?view=owed"
              : undefined
          }
          value={meta.total}
          unit={plural(meta.total, "bonus", "bonuses")}
          lines={[
            meta.total === 0
              ? "Nothing owed"
              : `${money(meta.owedTotal, THB)} the system could not pay`,
          ]}
        />
      )}
    </OverviewRead>
  );
}

/** The MyCashback contested page's own read: its count and exact THB total. */
function StrandedTile() {
  const query = useStrandedAccounts();
  return (
    <OverviewRead
      name={STRANDED}
      about="the MyCashback accounts with no owner"
      labels={[STRANDED]}
      query={query}
    >
      {({ total, total_thb }) => (
        <OverviewTile
          label={STRANDED}
          // The classic panel lists from another read, not this count's.
          href={
            isAdminDesignMixOn("contested")
              ? "/users/mycashback/contested"
              : undefined
          }
          value={total}
          unit={plural(total, "account", "accounts")}
          lines={[
            total === 0 ? "Nothing to settle" : `${thbText(total_thb)} in them`,
          ]}
        />
      )}
    </OverviewRead>
  );
}

/**
 * Money overview (the founder, 10 Dec 2026: each big section opens on its own
 * dashboard, for a quick management review). A tile shows only when the menu
 * offers the page behind it, so each read is asked only by an admin who can
 * open that page; an admin with no country assigned reads nothing. A tile
 * links to its page only while that page's own piece is on (review C1-M2):
 * `section-overview` does not need the other pieces, and a classic page would
 * not show the tile's number.
 */
export default function MoneyOverviewPage() {
  const { can, apiRole, countrySet } = usePermissions();
  const open = new Set(
    visibleFrameSections(can, apiRole).flatMap((section) =>
      section.groups.flatMap((group) => group.items.map((item) => item.path)),
    ),
  );
  const withdraw = open.has("/withdraw");
  const owed = open.has("/referral-payouts");
  const stranded = open.has("/users/mycashback/contested");

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Money overview"
        icon="chart"
        subtitle="What waits on the money team now. A tile with an arrow opens the page behind its number."
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
        timeZoneNote="viewer"
      />
      {!canFetchForCountrySet(countrySet) ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          You have no countries assigned, so there are no numbers to show.
        </p>
      ) : withdraw || owed || stranded ? (
        <OverviewGrid label="Money numbers">
          {withdraw ? <WithdrawTiles /> : null}
          {owed ? <OwedTile /> : null}
          {stranded ? <StrandedTile /> : null}
        </OverviewGrid>
      ) : (
        <StateBlock
          variant="empty"
          title="No Money numbers to show"
          text="None of the pages behind these numbers is open to your role."
        />
      )}
    </PageContainer>
  );
}
