"use client";

import { useSession } from "next-auth/react";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { parseMarketFilter } from "@/lib/marketFilter";
import { isSuperadminApiRole } from "@/lib/rbac/roles";

import PageHeader from "../PageHeader";
import Button, { ButtonLink } from "../ui/Button";
import DetailPanelDock from "../ui/DetailPanelDock";
import Notice from "../ui/Notice";
import CampaignPanel from "./CampaignPanel";
import CampaignsTable from "./CampaignsTable";
import NewCampaignPanel from "./NewCampaignPanel";
import { canWriteCampaigns, type Viewer } from "./campaignsModel";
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
 * Slice 1 builds the Campaigns tab: 1A the frames and the list, 1B New
 * campaign (and Edit), 1C one campaign with the second admin (the API's
 * answer per campaign, D5), 1D sending switched off, 1F loading, 1G could
 * not load. Member emails (1E) stays today's tab (?tab=members) until
 * slice 2; a Super Admin gets a link to it. Same API client as today's
 * composer (lib/notificationCampaignApi.ts); every write re-reads the list.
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
  const listQ = useCampaignList(market);
  const writes = useCampaignWrites(market);
  const writing = useWriting();
  const [panel, setPanel] = useState<Panel>(null);
  const [done, setDone] = useState<Done | null>(null);
  const doneRef = useRef<HTMLDivElement>(null);

  // A write closes its panel, so focus goes to the message, which also reads it out.
  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);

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

  // Slice 1: Member emails is still today's tab; slice 2 draws board 1E on this page.
  const membersHref =
    market === "TH"
      ? "/notifications?tab=members"
      : `/notifications?tab=members&market=${market}`;

  return (
    <div className="relative flex min-w-0 flex-col gap-6">
      <PageHeader
        title="Campaigns and email"
        icon="chat"
        tile="info"
        subtitle={SUBTITLE}
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
        actions={
          <>
            {isSuperadminApiRole(apiRole) ? (
              <ButtonLink href={membersHref} size="header">
                Member emails
              </ButtonLink>
            ) : null}
            {canWrite ? (
              <Button
                size="header"
                icon="plus"
                disabled={busy || !list}
                onClick={() => setPanel({ kind: "new" })}
              >
                New campaign
              </Button>
            ) : null}
          </>
        }
      />
      {done ? (
        <Notice ref={doneRef} tabIndex={-1} tone="confirmation">
          {done.text}
        </Notice>
      ) : null}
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
      <DetailPanelDock>
        <CampaignPanel
          campaign={opened}
          viewer={viewer}
          market={market}
          sendingEnabled={list?.sendingEnabled === true}
          busy={busy}
          writing={writing}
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
