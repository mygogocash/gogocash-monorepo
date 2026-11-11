"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import {
  getMembershipTiers,
  getMembershipUsers,
  getSubscriptionPlans,
  getSubscriptions,
  putMembershipUserAction,
  putSubscriptionAction,
} from "@/lib/api/adminModulesApi";
import { memberSubscriptionOf } from "@/lib/memberSubscription";
import type { UserMembership } from "@/types/adminModules";

import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import ErrorLine from "../ui/ErrorLine";
import StatusPill from "../ui/StatusPill";

import MemberBenefitCard from "./MemberBenefitCard";
import {
  BILLING_EMPTY_STATE,
  billingHistoryLines,
  filterBillingLines,
  membershipCard,
  subscriptionCard,
  type BillingFilter,
  type BillingLine,
} from "./memberBenefits";
import { memberBillingQuery, memberDetailQuery } from "./memberQueries";
import { DrillBlock, DrillHeader } from "./MemberDrill";
import MemberFilters from "./MemberFilters";
import type { MemberLinks } from "./memberLinks";
import type { MemberChip } from "./memberModel";
import MemberScoring from "./MemberScoring";
import StateBlock from "../ui/StateBlock";
import PageContainer from "../ui/PageContainer";

const BILLING_COLUMNS: readonly DataTableColumn<BillingLine>[] = [
  {
    key: "date",
    header: "Date",
    width: "110px",
    cell: (row) => <TextCell>{row.date}</TextCell>,
  },
  {
    key: "benefit",
    header: "Benefits",
    width: "minmax(0, 1.2fr)",
    cell: (row) => <StatusPill label={row.benefit} tone={row.benefitTone} />,
  },
  {
    key: "amount",
    header: "Amount",
    width: "110px",
    type: "money",
    cell: (row) => <TextCell>{row.amount}</TextCell>,
  },
  {
    key: "method",
    header: "Payment method",
    width: "130px",
    cell: (row) => <TextCell>{row.method}</TextCell>,
  },
  {
    key: "status",
    header: "Status",
    width: "110px",
    cell: (row) => <StatusPill label={row.status} tone={row.statusTone} />,
  },
];

const NO_FILTER: BillingFilter = {
  benefit: "",
  status: "",
  method: "",
  search: "",
};

const unique = (values: readonly string[]) => [...new Set(values)];

/** Board 3A, "Benefits and scoring" (MemberC, benefits view). */
export default function MemberBenefitsPage({
  userId,
  username,
  heading,
  chip,
  links,
}: {
  userId: string;
  username: string;
  heading: string;
  chip: MemberChip;
  links: MemberLinks;
}) {
  const [filter, setFilter] = useState<BillingFilter>(NO_FILTER);
  const subscriptionKey = ["admin", "subscription", "withdraw-detail", userId];
  const membershipKey = ["admin", "membership", "withdraw-detail", userId];

  const subscriptionsQ = useQuery({
    queryKey: subscriptionKey,
    queryFn: () => getSubscriptions({ page: 1, limit: 20, userId }),
    enabled: Boolean(userId),
  });
  const membershipsQ = useQuery({
    queryKey: membershipKey,
    queryFn: () => getMembershipUsers({ page: 1, limit: 20, search: username }),
    enabled: Boolean(username),
  });
  const tiersQ = useQuery({
    queryKey: ["admin", "membership", "tiers"],
    queryFn: getMembershipTiers,
  });
  const plansQ = useQuery({
    queryKey: ["admin", "subscription", "plans"],
    queryFn: getSubscriptionPlans,
  });
  const billingQ = useQuery(memberBillingQuery(userId));
  // The route already loaded this member. Read the cached record for the
  // erasure flag; don't force another list-check refetch from this section.
  const memberQ = useQuery({
    ...memberDetailQuery(userId),
    refetchOnMount: false,
  });

  const membership =
    (membershipsQ.data?.data ?? []).find(
      (row: UserMembership) => row.userId === userId,
    ) ?? null;
  const tier = (tiersQ.data ?? []).find((row) => row.id === membership?.tierId);
  const subscription = memberSubscriptionOf(subscriptionsQ.data?.data, userId);
  const plan = (plansQ.data ?? []).find(
    (row) => row.id === subscription?.planId,
  );

  const anonymized = Boolean(memberQ.data?.user?.anonymizedAt);
  const erasurePending = memberQ.isPending && memberQ.data === undefined;
  const billingSettled = billingQ.isSuccess && !erasurePending;
  // An erased account gets no ledger facts: no rows, and the trial line stays
  // unknown until the member record says the account is still intact.
  const trialStatus =
    erasurePending || anonymized ? "unknown" : billingQ.data?.trialStatus;
  const lines = billingSettled
    ? billingHistoryLines(billingQ.data.rows, { userId, anonymized })
    : [];
  const shown = filterBillingLines(lines, filter);
  const set = (key: keyof BillingFilter) => (value: string) =>
    setFilter((current) => ({ ...current, [key]: value }));

  return (
    <PageContainer width="wide" gap="tight">
      <DrillHeader
        backHref={links.hub}
        backLabel={heading}
        title="Benefits and scoring"
        chip={chip}
      />
      <div className="flex flex-col gap-6">
        <DrillBlock title="Benefits" big>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(320px,100%),1fr))] items-start gap-4">
            <MemberBenefitCard
              card={membershipCard(membership, tier)}
              actionId={membership?.userId ?? null}
              act={putMembershipUserAction}
              refreshKey={membershipKey}
              // #5469: the membership routes serve Cancel alone, with a reason.
              actions={["cancel"]}
              cancelReason
              noun="Membership"
              listHref={links.hub}
            />
            <MemberBenefitCard
              card={subscriptionCard(subscription, plan, trialStatus)}
              actionId={subscription?.id ?? null}
              act={putSubscriptionAction}
              refreshKey={subscriptionKey}
              noun="Subscription"
              listHref={links.hub}
            />
          </div>
        </DrillBlock>
        <DrillBlock title="Billing history">
          {lines.length > 0 && (
            <MemberFilters
              searchLabel="Search billing history"
              placeholder="Benefit, amount…"
              search={filter.search}
              onSearch={set("search")}
              selects={[
                {
                  label: "Benefit",
                  all: "All benefits",
                  value: filter.benefit,
                  options: unique(lines.map((line) => line.benefit)),
                  onChange: set("benefit"),
                },
                {
                  label: "Status",
                  all: "All statuses",
                  value: filter.status,
                  options: unique(lines.map((line) => line.status)),
                  onChange: set("status"),
                },
                {
                  label: "Payment method",
                  all: "All methods",
                  value: filter.method,
                  options: unique(lines.map((line) => line.method)),
                  onChange: set("method"),
                },
              ]}
            />
          )}
          {!billingSettled || billingQ.isError ? (
            <>
              {!billingQ.isError ? (
                <p className="text-ggc-body text-ggc-ink-muted m-0">
                  Loading billing history…
                </p>
              ) : null}
              <ErrorLine
                error={billingQ.isError ? billingQ.error : null}
                op="read"
                about="Could not load billing history."
                onRetry={() => void billingQ.refetch()}
                onReload={() => void billingQ.refetch()}
                listHref={links.hub}
              />
            </>
          ) : lines.length === 0 ? (
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              {BILLING_EMPTY_STATE}
            </p>
          ) : shown.length === 0 ? (
            <StateBlock
              variant="empty"
              title="No rows match these filters."
              onClearFilters={() => setFilter(NO_FILTER)}
            />
          ) : (
            <DataTable
              title="Billing history"
              columns={BILLING_COLUMNS}
              rows={shown}
              rowKey={(row) => row.id}
              minWidth={640}
              stacked={{
                // A purchase and its refund on one day differ by amount and
                // status (#5707 S12).
                title: (row) =>
                  [
                    "Billing",
                    row.date,
                    row.benefit,
                    row.amount,
                    row.status,
                  ].join(" "),
                status: "status",
                facts: ["date", "benefit", "amount", "method"],
              }}
            />
          )}
        </DrillBlock>
        <hr className="border-ggc-line my-2 w-full border-0 border-t" />
        <MemberScoring userId={userId} listHref={links.hub} />
      </div>
    </PageContainer>
  );
}
