"use client";

import { useState, type ReactNode } from "react";

import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type {
  ReferralFunnel,
  ReferralFunnelDeadLink,
  ReferralFunnelDevice,
} from "@/types/adminModules";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DetailPanelDock from "../ui/DetailPanelDock";
import IdCopy from "../ui/IdCopy";
import RangeToggle from "../ui/RangeToggle";
import { isRefusal } from "../ui/refusal";
import RefusalLine, { useRefusalFocus } from "../ui/RefusalLine";
import StateBlock from "../ui/StateBlock";
import JourneyPanel from "./JourneyPanel";
import {
  FUNNEL_RANGE_PARAM,
  FUNNEL_RANGES,
  deviceLabel,
  formatCount,
  formatPercent,
  funnelBars,
  isQuietPeriod,
  keepWords,
  type FunnelBar,
  type FunnelRange,
} from "./inviteFunnelModel";
import { useInviteFunnel } from "./useInviteFunnel";

const SUBTITLE =
  "See where invited friends give up between opening an invite link and creating an account, and find invite codes that go nowhere.";

/** A count or a percent in a table cell; its column puts it on the right. */
function CountCell({ children }: { children: ReactNode }) {
  return (
    <span className="text-ggc-body text-ggc-ink tabular-nums">{children}</span>
  );
}

const DEVICE_COLUMNS: DataTableColumn<ReferralFunnelDevice>[] = [
  {
    key: "device",
    header: "Device",
    width: "minmax(0, 1fr)",
    cell: (row) => <TextCell strong>{deviceLabel(row.device)}</TextCell>,
  },
  {
    key: "opened",
    header: "Opened",
    width: "72px",
    align: "end",
    cell: (row) => <CountCell>{formatCount(row.opened)}</CountCell>,
  },
  {
    key: "joined",
    header: "Joined",
    width: "72px",
    align: "end",
    cell: (row) => <CountCell>{formatCount(row.joined)}</CountCell>,
  },
  {
    key: "rate",
    header: "Joined out of opened",
    width: "112px",
    align: "end",
    cell: (row) => <CountCell>{formatPercent(row.joinPercent)}</CountCell>,
  },
];

const DEAD_LINK_COLUMNS: DataTableColumn<ReferralFunnelDeadLink>[] = [
  {
    key: "code",
    header: "Invite code",
    width: "minmax(0, 1fr)",
    cell: (row) => (
      <IdCopy
        id={row.referralCode}
        copyLabel={`Copy invite code ${row.referralCode}`}
        size="id-body"
      />
    ),
  },
  {
    key: "opened",
    header: "Opened",
    width: "64px",
    align: "end",
    cell: (row) => <CountCell>{formatCount(row.opened)}</CountCell>,
  },
  {
    key: "worked",
    header: "Worked",
    width: "64px",
    align: "end",
    cell: (row) => <CountCell>{formatCount(row.shown)}</CountCell>,
  },
  {
    key: "problem",
    header: "Problem",
    width: "minmax(0, 1fr)",
    cell: (row) => (
      <span className="text-ggc-body text-ggc-warning font-bold tabular-nums">
        {`${formatPercent(row.deadPercent)} went nowhere`}
      </span>
    ),
  },
];

/** Where they stop: the six drawn bars, each loss in amber above its bar, Said no apart in grey. */
function WhereTheyStop({ bars }: { bars: FunnelBar[] }) {
  return (
    <section
      aria-labelledby="invite-funnel-steps"
      className="rounded-ggc-xl border-ggc-line bg-ggc-surface flex min-w-0 flex-col gap-3 border px-5 py-4"
    >
      <h2
        id="invite-funnel-steps"
        className="text-ggc-card-title text-ggc-ink m-0 font-bold"
      >
        Where they stop
      </h2>
      <ol
        aria-labelledby="invite-funnel-steps"
        className="m-0 flex list-none flex-col gap-2 p-0"
      >
        {bars.map((bar) => (
          <li key={bar.step} className="flex flex-col gap-1">
            {bar.lost === null ? null : (
              <p className="text-ggc-caption text-ggc-warning m-0 pl-3 font-bold tabular-nums">
                {`${formatCount(bar.lost)} lost · ${formatPercent(bar.lostPercent)}`}
              </p>
            )}
            {bar.saidNo ? (
              <p className="text-ggc-caption text-ggc-ink-muted m-0 pl-3 tabular-nums">
                {`${formatCount(bar.saidNo.count)} said no to cookies · ${formatPercent(bar.saidNo.percent)}`}
              </p>
            ) : null}
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1">
              <span className="text-ggc-body text-ggc-ink font-bold">
                {bar.label}
              </span>
              <span className="text-ggc-body text-ggc-ink tabular-nums">
                {`${formatCount(bar.reached)} · ${formatPercent(bar.sharePercent)}`}
              </span>
              <span
                aria-hidden="true"
                className="rounded-ggc-pill bg-ggc-subtle col-span-2 h-2 overflow-hidden"
              >
                <span
                  className="rounded-ggc-pill bg-ggc-chart-green block h-full"
                  style={{ width: `${bar.width}%` }}
                />
              </span>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Boards 1A and 1C from one read; What we keep shows in both. */
function FunnelReport({
  funnel,
  days,
}: {
  funnel: ReferralFunnel;
  days: string;
}) {
  return (
    <>
      {isQuietPeriod(funnel) ? (
        <StateBlock
          variant="empty"
          title="No visits in this period"
          text={`Nobody opened an invite link in the last ${days} days.`}
        />
      ) : (
        <>
          <WhereTheyStop bars={funnelBars(funnel)} />
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(380px,100%),1fr))] items-start gap-4">
            <section
              aria-labelledby="invite-funnel-devices"
              className="flex min-w-0 flex-col gap-2.5"
            >
              <h2
                id="invite-funnel-devices"
                className="text-ggc-card-title text-ggc-ink m-0 font-bold"
              >
                By device
              </h2>
              {funnel.devices.length === 0 ? (
                <p className="text-ggc-body text-ggc-ink-muted m-0">
                  No device was recorded in this period.
                </p>
              ) : (
                <DataTable
                  title="By device"
                  columns={DEVICE_COLUMNS}
                  rows={funnel.devices}
                  rowKey={(row) => row.device}
                  minWidth={360}
                  stacked={{
                    title: (row) => `Device ${deviceLabel(row.device)}`,
                    // Device too, so no More details holds only the heading.
                    facts: ["device", "opened", "joined", "rate"],
                  }}
                  density="compact"
                />
              )}
            </section>
            <section
              aria-labelledby="invite-funnel-dead-links"
              className="flex min-w-0 flex-col gap-2.5"
            >
              <h2
                id="invite-funnel-dead-links"
                className="text-ggc-card-title text-ggc-ink m-0 font-bold"
              >
                Links that go nowhere
              </h2>
              {funnel.deadLinks.length === 0 ? (
                <p className="text-ggc-body text-ggc-ink-muted m-0">
                  No invite code lost anyone in this period.
                </p>
              ) : (
                <DataTable
                  title="Links that go nowhere"
                  columns={DEAD_LINK_COLUMNS}
                  rows={funnel.deadLinks}
                  rowKey={(row) => row.referralCode}
                  minWidth={380}
                  stacked={{
                    title: (row) => `Invite code ${row.referralCode}`,
                    facts: ["code", "opened", "worked", "problem"],
                  }}
                  density="compact"
                />
              )}
            </section>
          </div>
        </>
      )}
      <p className="text-ggc-body text-ggc-ink-muted m-0">
        <span className="text-ggc-ink font-bold">What we keep</span>
        {` ${keepWords(funnel.holding)}`}
      </p>
    </>
  );
}

/**
 * Invite funnel, admin redesign v2 page 46 (#4235), behind the design-mix
 * piece `invite-funnel`. One read, GET /admin/referral-funnel (every admin
 * role, Thailand only), through the classic page's client: where invited
 * friends stop (1A), no visits in the period (1C), loading (1D) and could not
 * load with the server's words and Try again (1E). A refusal (403, an admin
 * whose markets leave out Thailand) shows the server's words with no Try
 * again (#5363); when it answers a Try again, focus moves to those words
 * rather than drop to the page body with the button. It writes nothing and
 * messages nobody. One friend's journey (1B, #5402) opens in the side panel
 * from Search an invite code: one code's friends and their steps through
 * GET /admin/referral-funnel/journeys (BE-19, #4971), a member read the
 * server logs (JourneyPanel.tsx).
 */
export default function InviteFunnelPage() {
  const [range, setRange] = useState<FunnelRange>("30D");
  const [journeyOpen, setJourneyOpen] = useState(false);
  const funnelQ = useInviteFunnel(FUNNEL_RANGE_PARAM[range]);
  const days = range.replace("D", "");
  const refused = funnelQ.isError && isRefusal(funnelQ.error);
  // A Try again that comes back refused takes the button away with it, so
  // focus goes to the refusal's words, never the page body (rule 8). Focus
  // the admin has moved since stays where it is, and a refusal on the first
  // read takes none: nothing was pressed (#5363).
  const { ref: refusalRef, retried } = useRefusalFocus(refused);

  let content: ReactNode;
  if (refused) {
    // A 403: the server's words, announced as Could not load was, and no Try
    // again, since trying again cannot change a refusal. Drawn as page 47
    // draws its refused list (#5363).
    content = <RefusalLine ref={refusalRef} error={funnelQ.error} />;
  } else if (funnelQ.isError) {
    content = (
      <StateBlock
        variant="error"
        what="the invite funnel"
        reason={getApiErrorMessage(funnelQ.error)}
        onRetry={() => {
          retried();
          void funnelQ.refetch();
        }}
      />
    );
  } else if (!funnelQ.data) {
    content = (
      <div aria-busy="true">
        <StateBlock
          variant="loading"
          shape="rows"
          count={6}
          label="Loading the invite funnel"
        />
      </div>
    );
  } else {
    content = <FunnelReport funnel={funnelQ.data} days={days} />;
  }

  return (
    <div className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5">
      <PageHeader
        title="Invite funnel"
        icon="chart"
        subtitle={SUBTITLE}
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
        actions={
          <Button
            variant="secondary"
            size="header"
            icon="search"
            onClick={() => setJourneyOpen(true)}
          >
            Search an invite code
          </Button>
        }
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          {`Last ${days} days · Thailand`}
        </p>
        <div className="ml-auto">
          <RangeToggle
            label="Period"
            options={FUNNEL_RANGES}
            value={range}
            onChange={setRange}
          />
        </div>
      </div>
      {content}
      <DetailPanelDock>
        <JourneyPanel
          open={journeyOpen}
          onClose={() => setJourneyOpen(false)}
        />
      </DetailPanelDock>
    </div>
  );
}
