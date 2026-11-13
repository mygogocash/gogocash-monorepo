"use client";

import { useSession } from "next-auth/react";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { parseMarketFilter } from "@/lib/marketFilter";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import DetailPanelDock from "../ui/DetailPanelDock";
import Notice from "../ui/Notice";
import RangeToggle from "../ui/RangeToggle";
import CampaignPanel from "./CampaignPanel";
import CampaignsTable from "./CampaignsTable";
import MemberEmails from "./MemberEmails";
import NewCampaignPanel from "./NewCampaignPanel";
import {
  canSeeMemberEmails,
  canWriteCampaigns,
  type Viewer,
} from "./campaignsModel";
import {
  useCampaignList,
  useCampaignWrites,
  useWriting,
} from "./useCampaignsData";

const SUBTITLE =
  "Write a message to members, pick who gets it, have a second admin approve it, and send it now or on a date.";
const SENDING_OFF =
  "Sending is switched off on this environment. You can still write, count, save, approve and cancel campaigns, but nothing is sent until it is switched on.";
const READ_ONLY =
  "You can read campaigns here. Writing, approving and sending them needs more access.";
const VIEWS = ["Campaigns", "Member emails"] as const;

type View = (typeof VIEWS)[number];

type Panel =
  | { kind: "campaign"; id: string }
  | { kind: "new" }
  | { kind: "edit"; id: string }
  | null;

type Done = { text: string; n: number };

/**
 * Campaigns and email, redesign page 50 (#4239), behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=campaigns on /notifications.
 *
 * Boards: 1A the frames and the list, 1B New campaign (and Edit), 1C one
 * campaign with the second admin (the API's answer per campaign, D5), 1D
 * sending switched off, 1E Member emails (Super Admin only, read only while
 * open), 1F loading, 1G could not load. Same API clients as today's page
 * (lib/notificationCampaignApi.ts, lib/adminEmailsApi.ts); every write
 * re-reads the list.
 */
export default function CampaignsPage() {
  const market = parseMarketFilter(useSearchParams().get("market")) ?? "TH";
  const { data: session } = useSession();
  const { apiRole, can, canMutateGlobal } = usePermissions();
  const sessionId = session?.user?.id;
  const viewer: Viewer = {
    id: typeof sessionId === "string" && sessionId ? sessionId : null,
    apiRole,
    can,
    canMutateGlobal,
  };
  const canWrite = canWriteCampaigns(viewer);
  const seesEmails = canSeeMemberEmails(apiRole);
  const listQ = useCampaignList(market);
  const writes = useCampaignWrites(market);
  const writing = useWriting();
  const [view, setView] = useState<View>("Campaigns");
  const [panel, setPanel] = useState<Panel>(null);
  const [done, setDone] = useState<Done | null>(null);
  const doneRef = useRef<HTMLDivElement>(null);

  // A write closes its panel, so focus goes to the message, which also reads it out.
  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);

  const emailsOpen = seesEmails && view === "Member emails";
  const list = listQ.data;
  const campaigns = list?.campaigns ?? [];
  const busy = listQ.isFetching || writing;
  const inboxEnabled = list?.inboxEnabled === true;
  const opened =
    panel?.kind === "campaign"
      ? (campaigns.find((campaign) => campaign.id === panel.id) ?? null)
      : null;
  const editing =
    panel?.kind === "edit"
      ? (campaigns.find((campaign) => campaign.id === panel.id) ?? null)
      : null;

  function say(text: string) {
    setPanel(null);
    setDone((previous) => ({ text, n: (previous?.n ?? 0) + 1 }));
  }

  return (
    <div className="relative flex min-w-0 flex-col gap-6">
      <PageHeader
        title="Campaigns and email"
        icon="email"
        tile="info"
        subtitle={SUBTITLE}
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
        actions={
          canWrite && !emailsOpen ? (
            <Button
              size="header"
              icon="plus"
              disabled={busy || !list}
              onClick={() => setPanel({ kind: "new" })}
            >
              New campaign
            </Button>
          ) : undefined
        }
      />
      {done ? (
        <Notice ref={doneRef} tabIndex={-1} tone="confirmation">
          {done.text}
        </Notice>
      ) : null}
      {seesEmails ? (
        <RangeToggle
          options={VIEWS}
          value={view}
          onChange={(next) => {
            setPanel(null);
            setView(next);
          }}
          label="Campaigns or member emails"
        />
      ) : null}
      {emailsOpen ? (
        <MemberEmails key={market} market={market} />
      ) : (
        <>
          {list && !list.sendingEnabled ? (
            <Notice tone="rule">{SENDING_OFF}</Notice>
          ) : null}
          {canWrite ? null : (
            <p className="text-ggc-body text-ggc-ink-muted m-0">{READ_ONLY}</p>
          )}
          <CampaignsTable
            market={market}
            campaigns={campaigns}
            pending={listQ.isPending}
            error={listQ.isError ? listQ.error : null}
            selectedId={panel && panel.kind !== "new" ? panel.id : null}
            onOpen={(id) => setPanel({ kind: "campaign", id })}
            onRetry={() => void listQ.refetch()}
          />
        </>
      )}
      <DetailPanelDock>
        <CampaignPanel
          campaign={opened}
          viewer={viewer}
          market={market}
          sendingEnabled={list?.sendingEnabled === true}
          inboxEnabled={inboxEnabled}
          promoUpdatesEnabled={list?.promoUpdatesEnabled === true}
          busy={busy}
          writes={writes}
          onClose={() => setPanel(null)}
          onEdit={(id) => setPanel({ kind: "edit", id })}
          onDone={say}
        />
        {panel?.kind === "new" ? (
          <NewCampaignPanel
            key="new"
            campaign={null}
            market={market}
            inboxEnabled={inboxEnabled}
            busy={busy}
            writing={writing}
            writes={writes}
            onClose={() => setPanel(null)}
            onDone={say}
          />
        ) : editing ? (
          <NewCampaignPanel
            key={`edit-${editing.id}`}
            campaign={editing}
            market={market}
            inboxEnabled={inboxEnabled}
            busy={busy}
            writing={writing}
            writes={writes}
            onClose={() => setPanel({ kind: "campaign", id: editing.id })}
            onDone={say}
          />
        ) : null}
      </DetailPanelDock>
    </div>
  );
}
