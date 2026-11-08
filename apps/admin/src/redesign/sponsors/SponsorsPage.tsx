"use client";

/**
 * Quest › Sponsors redesign (#4254 / tab 64): behind
 * `NEXT_PUBLIC_ADMIN_DESIGN_MIX=sponsors`.
 *
 * Boards: 1A Campaigns, 1B Sponsors tab, 1C Missions, 1D Invoices,
 * 1E Add a campaign, 1F Nothing yet. Taps and sign-ups reuses Events columns.
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useCallback, useMemo, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import {
  approveSponsorCampaign,
  approveSponsoredMission,
  createSponsorAccount,
  createSponsorCampaign,
  createSponsoredMission,
  goLiveSponsoredMission,
  listSponsorAccounts,
  listSponsorCampaigns,
  listSponsorEvents,
  listSponsorInvoices,
  listSponsoredMissions,
  markSponsorCampaignSlotPaid,
  pauseSponsoredMission,
  type SponsorAccountRow,
  type SponsorAttributionEventRow,
  type SponsorCampaignRow,
  type SponsorInvoiceRow,
  type SponsoredMissionRow,
} from "@/lib/api/sponsorsApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { fetchAdminQuests } from "@/lib/query/questQueries";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DetailPanelDock from "../ui/DetailPanelDock";
import IdCopy from "../ui/IdCopy";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import Toast, { type ToastMessage } from "../ui/Toast";
import { formatDateTimeLine } from "../format";
import SponsorsPanels, { type SponsorsPanelKind } from "./SponsorsPanels";
import {
  accountStatusWord,
  buildAccountNameMap,
  buildQuestNameMap,
  campaignAction,
  campaignCardTitle,
  campaignDraftProblems,
  campaignStatusPill,
  campaignStatusWord,
  canGoLive,
  emptyCampaignDraft,
  emptyMissionDraft,
  emptySponsorDraft,
  formatSatangMoney,
  idString,
  isCpaInvoiceLocked,
  missionDraftProblems,
  missionStatusWord,
  missionTitle,
  packageUnderMonth,
  parseSponsorsTab,
  questDisplayName,
  resolveCampaignSponsorName,
  sponsorAccountName,
  sponsorDraftProblems,
  SPONSORS_TABS,
  sponsorsTabHref,
  thbToSatang,
  type CampaignDraft,
  type MissionDraft,
  type SponsorDraft,
  type SponsorsTabId,
} from "./sponsorsModel";

const ACCOUNTS_KEY = ["sponsors", "accounts"] as const;
const CAMPAIGNS_KEY = ["sponsors", "campaigns"] as const;
const MISSIONS_KEY = ["sponsors", "missions"] as const;
const EVENTS_KEY = ["sponsors", "events"] as const;
const INVOICES_KEY = ["sponsors", "invoices"] as const;
const QUESTS_KEY = ["quest", "list"] as const;

type PanelState = { kind: "closed" } | { kind: SponsorsPanelKind };

/**
 * Quest › Sponsors ops console (redesign).
 */
export default function SponsorsPage() {
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const { can, canMutateGlobal } = usePermissions();
  const mayWrite = Boolean(can("sponsor:manage") && (canMutateGlobal ?? true));

  const tab = parseSponsorsTab(searchParams.get("tab"));

  const [panel, setPanel] = useState<PanelState>({ kind: "closed" });
  const [sponsorDraft, setSponsorDraft] =
    useState<SponsorDraft>(emptySponsorDraft());
  const [campaignDraft, setCampaignDraft] =
    useState<CampaignDraft>(emptyCampaignDraft());
  const [missionDraft, setMissionDraft] =
    useState<MissionDraft>(emptyMissionDraft());
  const [saveError, setSaveError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [liveExceptionId, setLiveExceptionId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const accountsQ = useQuery({
    queryKey: ACCOUNTS_KEY,
    queryFn: listSponsorAccounts,
    retry: false,
  });
  const campaignsQ = useQuery({
    queryKey: CAMPAIGNS_KEY,
    queryFn: listSponsorCampaigns,
    retry: false,
  });
  const missionsQ = useQuery({
    queryKey: MISSIONS_KEY,
    queryFn: listSponsoredMissions,
    retry: false,
  });
  const eventsQ = useQuery({
    queryKey: EVENTS_KEY,
    queryFn: () => listSponsorEvents(100),
    retry: false,
  });
  const invoicesQ = useQuery({
    queryKey: INVOICES_KEY,
    queryFn: listSponsorInvoices,
    retry: false,
  });
  const questsQ = useQuery({
    queryKey: QUESTS_KEY,
    queryFn: fetchAdminQuests,
    retry: false,
  });

  const accounts = accountsQ.data ?? [];
  const campaigns = campaignsQ.data ?? [];
  const missions = missionsQ.data ?? [];
  const events = eventsQ.data ?? [];
  const invoices = invoicesQ.data ?? [];

  const accountNames = useMemo(() => buildAccountNameMap(accounts), [accounts]);
  const questNames = useMemo(
    () => buildQuestNameMap(questsQ.data ?? []),
    [questsQ.data],
  );

  const accountOptions = useMemo(
    () =>
      accounts.map((row) => ({
        value: idString(row._id),
        label: sponsorAccountName(row),
      })),
    [accounts],
  );
  const questOptions = useMemo(
    () =>
      (questsQ.data ?? []).map((quest) => ({
        value: quest._id,
        label: quest.name?.trim() || quest._id,
      })),
    [questsQ.data],
  );
  const campaignOptions = useMemo(
    () =>
      campaigns.map((row) => {
        const sponsor = resolveCampaignSponsorName(row, accountNames);
        const pkg = packageUnderMonth(row.month, row.sku);
        return {
          value: idString(row._id),
          label: `${sponsor} · ${pkg.month} · ${pkg.packageLabel}`,
        };
      }),
    [campaigns, accountNames],
  );

  const invalidate = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: ["sponsors"] });
  }, [queryClient]);

  const openPanel = useCallback((kind: SponsorsPanelKind) => {
    setSaveError(null);
    setActionError(null);
    if (kind === "sponsor") setSponsorDraft(emptySponsorDraft());
    if (kind === "campaign") setCampaignDraft(emptyCampaignDraft());
    if (kind === "mission") setMissionDraft(emptyMissionDraft());
    setPanel({ kind });
  }, []);

  const closePanel = useCallback(() => {
    setPanel({ kind: "closed" });
    setSaveError(null);
  }, []);

  const createMut = useMutation({
    mutationFn: async () => {
      if (panel.kind === "sponsor") {
        const problem = sponsorDraftProblems(sponsorDraft);
        if (problem) throw new Error(problem);
        return createSponsorAccount({
          legal_name: sponsorDraft.legal_name.trim(),
          tax_id: sponsorDraft.tax_id.trim(),
          billing_email: sponsorDraft.billing_email.trim(),
          partner_type: sponsorDraft.partner_type,
        });
      }
      if (panel.kind === "campaign") {
        const problem = campaignDraftProblems(campaignDraft);
        if (problem) throw new Error(problem);
        const fee = thbToSatang(campaignDraft.slot_fee_thb);
        if (fee === null) throw new Error("Slot fee must be a THB amount.");
        const body = {
          account_id: campaignDraft.account_id.trim(),
          quest_id: campaignDraft.quest_id.trim(),
          month: campaignDraft.month.trim(),
          sku: campaignDraft.sku,
          slot_fee_satang: fee,
          cpa_type: campaignDraft.cpa_type,
          multiplier_cap: Number(campaignDraft.multiplier_cap),
          margin_worksheet_url: campaignDraft.margin_worksheet_url.trim(),
          ...(campaignDraft.cpa_type === "fixed_thb"
            ? {
                cpa_value_satang: thbToSatang(campaignDraft.cpa_value_thb) ?? 0,
              }
            : {
                cpa_percent_bps: Number(campaignDraft.cpa_percent_bps),
              }),
        };
        return createSponsorCampaign(body);
      }
      if (panel.kind === "mission") {
        const problem = missionDraftProblems(missionDraft);
        if (problem) throw new Error(problem);
        return createSponsoredMission({
          campaign_id: missionDraft.campaign_id.trim(),
          title_th: missionDraft.title_th.trim(),
          title_en: missionDraft.title_en.trim() || undefined,
          cta_label_th: missionDraft.cta_label_th.trim(),
          creative_url: missionDraft.creative_url.trim(),
          destination_url: missionDraft.destination_url.trim(),
          multiplier: Number(missionDraft.multiplier),
          sponsored_badge_required: missionDraft.sponsored_badge_required,
        });
      }
      throw new Error("Nothing to save.");
    },
    onSuccess: async () => {
      setSaveError(null);
      setPanel({ kind: "closed" });
      setToast({ title: "Saved" });
      await invalidate();
    },
    onError: (error) => {
      setSaveError(getApiErrorMessage(error, "Could not save"));
    },
  });

  const approveCampMut = useMutation({
    mutationFn: (id: string) => approveSponsorCampaign(id),
    onSuccess: async () => {
      setActionError(null);
      setToast({ title: "Campaign approved" });
      await invalidate();
    },
    onError: (error) => {
      setActionError(getApiErrorMessage(error));
    },
  });

  const paidMut = useMutation({
    mutationFn: (id: string) => markSponsorCampaignSlotPaid(id),
    onSuccess: async () => {
      setActionError(null);
      setToast({ title: "Slot marked paid" });
      await invalidate();
    },
    onError: (error) => {
      setActionError(getApiErrorMessage(error));
    },
  });

  const approveMissionMut = useMutation({
    mutationFn: (id: string) => approveSponsoredMission(id),
    onSuccess: async () => {
      setActionError(null);
      setToast({ title: "Mission approved" });
      await invalidate();
    },
    onError: (error) => {
      setActionError(getApiErrorMessage(error));
    },
  });

  const liveMut = useMutation({
    mutationFn: (args: { id: string; exception?: boolean }) =>
      goLiveSponsoredMission(args.id, { exception: args.exception }),
    onSuccess: async () => {
      setActionError(null);
      setLiveExceptionId(null);
      setToast({ title: "Mission live" });
      await invalidate();
    },
    onError: (error) => {
      setActionError(getApiErrorMessage(error));
    },
  });

  const pauseMut = useMutation({
    mutationFn: (id: string) => pauseSponsoredMission(id),
    onSuccess: async () => {
      setActionError(null);
      setToast({ title: "Mission paused" });
      await invalidate();
    },
    onError: (error) => {
      setActionError(getApiErrorMessage(error));
    },
  });

  const actionBusy =
    approveCampMut.isPending ||
    paidMut.isPending ||
    approveMissionMut.isPending ||
    liveMut.isPending ||
    pauseMut.isPending;

  const headerTabs = SPONSORS_TABS.map((row) => ({
    label: row.label,
    href: sponsorsTabHref(row.id),
    current: tab === row.id,
  }));

  const headerActions = mayWrite ? (
    <div className="flex flex-wrap gap-2">
      {tab === "sponsors" ? (
        <Button
          type="button"
          variant="primary"
          size="header"
          onClick={() => openPanel("sponsor")}
        >
          Add a sponsor
        </Button>
      ) : null}
      {tab === "campaigns" ? (
        <Button
          type="button"
          variant="primary"
          size="header"
          onClick={() => openPanel("campaign")}
        >
          Add a campaign
        </Button>
      ) : null}
      {tab === "missions" ? (
        <Button
          type="button"
          variant="primary"
          size="header"
          onClick={() => openPanel("mission")}
        >
          Add a mission
        </Button>
      ) : null}
    </div>
  ) : null;

  const activeQuery =
    tab === "sponsors"
      ? accountsQ
      : tab === "campaigns"
        ? campaignsQ
        : tab === "missions"
          ? missionsQ
          : tab === "taps"
            ? eventsQ
            : invoicesQ;

  return (
    <div className="font-ggc text-ggc-body text-ggc-ink relative flex w-full flex-col gap-6">
      <PageHeader
        title="Sponsors"
        icon="users"
        tile="gold"
        subtitle="Approve the campaign, mark the slot paid, then put missions live."
        tabs={headerTabs}
        tabsLabel="Sponsors views"
        actions={headerActions}
      />

      {actionError ? (
        <p className="text-ggc-body text-ggc-danger m-0" role="alert">
          {actionError}
        </p>
      ) : null}

      {activeQuery.isLoading ? (
        <StateBlock variant="loading" shape="rows" label="Loading sponsors" />
      ) : activeQuery.isError ? (
        <StateBlock
          variant="error"
          what={tabLabel(tab)}
          reason={getApiErrorMessage(activeQuery.error)}
          onRetry={() => {
            void activeQuery.refetch();
          }}
        />
      ) : tab === "sponsors" ? (
        <SponsorsAccountsTable rows={accounts} />
      ) : tab === "campaigns" ? (
        <SponsorsCampaignsTable
          rows={campaigns}
          accountNames={accountNames}
          questNames={questNames}
          mayWrite={mayWrite}
          busy={actionBusy}
          onApprove={(id) => approveCampMut.mutate(id)}
          onMarkPaid={(id) => paidMut.mutate(id)}
          onAdd={() => openPanel("campaign")}
        />
      ) : tab === "missions" ? (
        <SponsorsMissionsTable
          rows={missions}
          mayWrite={mayWrite}
          busy={actionBusy}
          onApprove={(id) => approveMissionMut.mutate(id)}
          onLive={(id) => liveMut.mutate({ id })}
          onLiveBeforePayment={(id) => setLiveExceptionId(id)}
          onPause={(id) => pauseMut.mutate(id)}
          onAdd={() => openPanel("mission")}
        />
      ) : tab === "taps" ? (
        <SponsorsEventsTable rows={events} />
      ) : (
        <SponsorsInvoicesTable rows={invoices} />
      )}

      <DetailPanelDock>
        {panel.kind === "sponsor" ? (
          <SponsorsPanels
            kind="sponsor"
            open
            draft={sponsorDraft}
            onChange={setSponsorDraft}
            canWrite={mayWrite}
            saving={createMut.isPending}
            saveError={saveError}
            onClose={closePanel}
            onSave={() => createMut.mutate()}
          />
        ) : null}
        {panel.kind === "campaign" ? (
          <SponsorsPanels
            kind="campaign"
            open
            draft={campaignDraft}
            onChange={setCampaignDraft}
            accounts={accountOptions}
            quests={questOptions}
            canWrite={mayWrite}
            saving={createMut.isPending}
            saveError={saveError}
            onClose={closePanel}
            onSave={() => createMut.mutate()}
          />
        ) : null}
        {panel.kind === "mission" ? (
          <SponsorsPanels
            kind="mission"
            open
            draft={missionDraft}
            onChange={setMissionDraft}
            campaigns={campaignOptions}
            canWrite={mayWrite}
            saving={createMut.isPending}
            saveError={saveError}
            onClose={closePanel}
            onSave={() => createMut.mutate()}
          />
        ) : null}
      </DetailPanelDock>

      {liveExceptionId ? (
        <ConfirmDialog
          open
          title="Go live before payment?"
          consequence="This mission goes live while the slot is still unpaid. Superadmin only; the server audits it as an unpaid-live exception."
          confirmLabel="Go live before payment"
          busy={liveMut.isPending}
          onCancel={() => setLiveExceptionId(null)}
          onConfirm={() => {
            liveMut.mutate({ id: liveExceptionId, exception: true });
          }}
        />
      ) : null}

      {toast ? <Toast message={toast} onClose={() => setToast(null)} /> : null}
    </div>
  );
}

function tabLabel(tab: SponsorsTabId): string {
  switch (tab) {
    case "sponsors":
      return "sponsors";
    case "campaigns":
      return "campaigns";
    case "missions":
      return "missions";
    case "taps":
      return "taps and sign-ups";
    case "invoices":
      return "invoices";
    default: {
      const _exhaustive: never = tab;
      return _exhaustive;
    }
  }
}

function SponsorsAccountsTable({ rows }: { rows: SponsorAccountRow[] }) {
  if (rows.length === 0) {
    return (
      <StateBlock
        variant="empty"
        title="Nothing yet"
        text="Add a sponsor when a brand is ready to buy a quest slot."
      />
    );
  }

  const columns: DataTableColumn<SponsorAccountRow>[] = [
    {
      key: "name",
      header: "Sponsor",
      width: "minmax(0, 1.4fr)",
      cell: (row) => <TextCell strong>{sponsorAccountName(row)}</TextCell>,
    },
    {
      key: "status",
      header: "Status",
      width: "140px",
      cell: (row) => {
        const word = accountStatusWord(row.status);
        if (word === "Active") return <StatusPill status="Active" />;
        if (word === "Suspended")
          return <StatusPill label={word} tone="warning" />;
        if (word === "Closed")
          return <StatusPill label={word} tone="neutral" />;
        return <StatusPill label={word} tone="info" />;
      },
    },
    {
      key: "tax",
      header: "Tax ID",
      width: "160px",
      cell: (row) =>
        row.tax_id ? (
          <IdCopy id={row.tax_id} copyLabel={`Copy tax ID ${row.tax_id}`} />
        ) : (
          <TextCell>—</TextCell>
        ),
    },
  ];

  return (
    <DataTable
      title="Sponsors"
      columns={columns}
      rows={rows}
      rowKey={(row) => idString(row._id)}
      stacked={{
        title: (row) => sponsorAccountName(row),
        // Without a tax ID, the record ID: never labelled as a tax ID.
        tieBreak: (row) =>
          row.tax_id ? `tax ID ${row.tax_id}` : `ID ${idString(row._id)}`,
        titleColumn: "name",
        facts: ["status", "tax"],
        // The page's h1 is the only heading above the list.
        headingLevel: 2,
      }}
    />
  );
}

function SponsorsCampaignsTable({
  rows,
  accountNames,
  questNames,
  mayWrite,
  busy,
  onApprove,
  onMarkPaid,
  onAdd,
}: {
  rows: SponsorCampaignRow[];
  accountNames: ReadonlyMap<string, string>;
  questNames: ReadonlyMap<string, string>;
  mayWrite: boolean;
  busy: boolean;
  onApprove: (id: string) => void;
  onMarkPaid: (id: string) => void;
  onAdd: () => void;
}) {
  if (rows.length === 0) {
    return (
      <StateBlock
        variant="empty"
        title="Nothing yet"
        text="Add a campaign when a sponsor books a quest month."
        action={
          mayWrite ? (
            <Button
              type="button"
              variant="primary"
              size="header"
              onClick={onAdd}
            >
              Add a campaign
            </Button>
          ) : undefined
        }
      />
    );
  }

  const columns: DataTableColumn<SponsorCampaignRow>[] = [
    {
      key: "sponsor",
      header: "Sponsor",
      width: "minmax(0, 1.2fr)",
      cell: (row) => (
        <TextCell strong>
          {resolveCampaignSponsorName(row, accountNames)}
        </TextCell>
      ),
    },
    {
      key: "month",
      header: "Month",
      width: "140px",
      cell: (row) => {
        const pkg = packageUnderMonth(row.month, row.sku);
        return (
          <TextCell strong sub={pkg.packageLabel}>
            {pkg.month}
          </TextCell>
        );
      },
    },
    {
      key: "quest",
      header: "Quest",
      width: "minmax(0, 1.2fr)",
      cell: (row) => (
        <TextCell>{questDisplayName(row.quest_id, questNames)}</TextCell>
      ),
    },
    {
      key: "status",
      header: "Status",
      width: "180px",
      cell: (row) => {
        const pill = campaignStatusPill(row.status);
        if (typeof pill === "string") {
          return (
            <StatusPill
              status={pill}
              sub={
                row.slot_exception_unpaid_live
                  ? "Unpaid-live exception"
                  : undefined
              }
            />
          );
        }
        return <StatusPill label={pill.label} tone={pill.tone} />;
      },
    },
    {
      key: "action",
      header: "Action",
      hideHeader: true,
      width: "140px",
      align: "end",
      cell: (row) => {
        if (!mayWrite) return null;
        const action = campaignAction(row.status);
        if (action === "approve") {
          return (
            <Button
              type="button"
              variant="textStrong"
              size="sm"
              disabled={busy}
              onClick={() => onApprove(idString(row._id))}
            >
              Approve
            </Button>
          );
        }
        if (action === "mark_paid") {
          return (
            <Button
              type="button"
              variant="textStrong"
              size="sm"
              disabled={busy}
              onClick={() => onMarkPaid(idString(row._id))}
            >
              Mark slot paid
            </Button>
          );
        }
        return null;
      },
    },
  ];

  return (
    <DataTable
      title="Campaigns"
      columns={columns}
      rows={rows}
      rowKey={(row) => idString(row._id)}
      stacked={{
        title: (row) => campaignCardTitle(row, accountNames),
        // One sponsor can book one month and package twice (a draft beside a
        // paid booking): its status tells the two apart.
        tieBreak: (row) => campaignStatusWord(row.status),
        titleColumn: "sponsor",
        status: "status",
        facts: ["month", "quest"],
        action: "action",
        headingLevel: 2,
      }}
    />
  );
}

function SponsorsMissionsTable({
  rows,
  mayWrite,
  busy,
  onApprove,
  onLive,
  onLiveBeforePayment,
  onPause,
  onAdd,
}: {
  rows: SponsoredMissionRow[];
  mayWrite: boolean;
  busy: boolean;
  onApprove: (id: string) => void;
  onLive: (id: string) => void;
  onLiveBeforePayment: (id: string) => void;
  onPause: (id: string) => void;
  onAdd: () => void;
}) {
  if (rows.length === 0) {
    return (
      <StateBlock
        variant="empty"
        title="Nothing yet"
        text="Add a mission after the campaign is approved."
        action={
          mayWrite ? (
            <Button
              type="button"
              variant="primary"
              size="header"
              onClick={onAdd}
            >
              Add a mission
            </Button>
          ) : undefined
        }
      />
    );
  }

  const columns: DataTableColumn<SponsoredMissionRow>[] = [
    {
      key: "title",
      header: "Mission",
      width: "minmax(0, 1.4fr)",
      cell: (row) => <TextCell strong>{missionTitle(row)}</TextCell>,
    },
    {
      key: "badge",
      header: "Sponsored badge",
      width: "160px",
      cell: (row) => (
        <TextCell>
          {row.sponsored_badge_required === false ? "Off" : "Required"}
        </TextCell>
      ),
    },
    {
      key: "status",
      header: "Status",
      width: "120px",
      cell: (row) => {
        const word = missionStatusWord(row.status);
        if (
          word === "Draft" ||
          word === "Approved" ||
          word === "Live" ||
          word === "Paused"
        ) {
          return <StatusPill status={word} />;
        }
        return <StatusPill label={word} tone="neutral" />;
      },
    },
    {
      key: "action",
      header: "Action",
      hideHeader: true,
      width: "220px",
      align: "end",
      cell: (row) => {
        if (!mayWrite) return null;
        const id = idString(row._id);
        if (row.status === "draft") {
          return (
            <Button
              type="button"
              variant="textStrong"
              size="sm"
              disabled={busy}
              onClick={() => onApprove(id)}
            >
              Approve
            </Button>
          );
        }
        if (row.status === "approved" || row.status === "paused") {
          const badgeOn = canGoLive(row);
          return (
            <div className="flex flex-col items-end gap-1">
              <Button
                type="button"
                variant="textStrong"
                size="sm"
                disabled={busy || !badgeOn}
                title={
                  badgeOn
                    ? undefined
                    : "Turn the sponsored badge on before Go live"
                }
                onClick={() => onLive(id)}
              >
                Go live
              </Button>
              <Button
                type="button"
                variant="text"
                size="sm"
                disabled={busy || !badgeOn}
                onClick={() => onLiveBeforePayment(id)}
              >
                Go live before payment
              </Button>
            </div>
          );
        }
        if (row.status === "live") {
          return (
            <Button
              type="button"
              variant="text"
              size="sm"
              disabled={busy}
              onClick={() => onPause(id)}
            >
              Pause
            </Button>
          );
        }
        return null;
      },
    },
  ];

  return (
    <DataTable
      title="Missions"
      columns={columns}
      rows={rows}
      rowKey={(row) => idString(row._id)}
      stacked={{
        title: (row) => missionTitle(row),
        // A sponsor's mission title can repeat month to month.
        tieBreak: (row) => missionStatusWord(row.status),
        titleColumn: "title",
        facts: ["badge", "status"],
        action: "action",
        headingLevel: 2,
      }}
    />
  );
}

function SponsorsEventsTable({ rows }: { rows: SponsorAttributionEventRow[] }) {
  if (rows.length === 0) {
    return (
      <StateBlock
        variant="empty"
        title="Nothing yet"
        text="Taps and sign-ups appear after a /go link and a network confirm."
      />
    );
  }

  const columns: DataTableColumn<SponsorAttributionEventRow>[] = [
    {
      key: "type",
      header: "Type",
      width: "120px",
      cell: (row) => <TextCell>{row.type}</TextCell>,
    },
    {
      key: "billable",
      header: "Billable",
      width: "minmax(0, 1.2fr)",
      cell: (row) => (
        <TextCell sub={row.billable_reason || undefined}>
          {row.billable ? "Yes" : "No"}
        </TextCell>
      ),
    },
    {
      key: "click",
      header: "Click",
      width: "160px",
      cell: (row) =>
        row.click_id ? (
          <IdCopy
            id={row.click_id}
            copyLabel={`Copy click ID ${row.click_id}`}
          />
        ) : (
          <TextCell>—</TextCell>
        ),
    },
    {
      key: "when",
      header: "When",
      width: "160px",
      cell: (row) => (
        <TextCell>
          {row.occurred_at ? formatDateTimeLine(row.occurred_at) : "—"}
        </TextCell>
      ),
    },
  ];

  return (
    <DataTable
      title="Taps and sign-ups"
      columns={columns}
      rows={rows}
      rowKey={(row) => idString(row._id)}
      stacked={{
        title: (row) => `${row.type} event ${idString(row._id)}`,
        titleColumn: "type",
        facts: ["billable", "click", "when"],
        headingLevel: 2,
      }}
    />
  );
}

function SponsorsInvoicesTable({ rows }: { rows: SponsorInvoiceRow[] }) {
  if (rows.length === 0) {
    return (
      <StateBlock
        variant="empty"
        title="Nothing yet"
        text="Slot invoice drafts appear after a campaign is created."
      />
    );
  }

  const columns: DataTableColumn<SponsorInvoiceRow>[] = [
    {
      key: "kind",
      header: "Kind",
      width: "100px",
      cell: (row) => <TextCell>{row.kind === "cpa" ? "CPA" : "Slot"}</TextCell>,
    },
    {
      key: "amount",
      header: "Amount",
      width: "140px",
      type: "money",
      cell: (row) => (
        <TextCell strong>
          {typeof row.amount_satang === "number"
            ? formatSatangMoney(row.amount_satang)
            : "—"}
        </TextCell>
      ),
    },
    {
      key: "status",
      header: "Status",
      width: "140px",
      cell: (row) => (
        <StatusPill label={invoiceStatusLabel(row.status)} tone="neutral" />
      ),
    },
    {
      key: "lock",
      header: "Paid sign-ups",
      width: "minmax(0, 1.2fr)",
      cell: (row) => {
        if (!isCpaInvoiceLocked(row)) {
          return <TextCell>—</TextCell>;
        }
        return (
          <StateBlock variant="waiting">
            <Button type="button" variant="textStrong" size="sm" disabled>
              Mark paid sign-ups
            </Button>
          </StateBlock>
        );
      },
    },
    {
      key: "id",
      header: "Id",
      width: "140px",
      cell: (row) => (
        <IdCopy
          id={idString(row._id)}
          copyLabel={`Copy invoice ID ${idString(row._id)}`}
        />
      ),
    },
  ];

  return (
    <DataTable
      title="Invoices"
      columns={columns}
      rows={rows}
      rowKey={(row) => idString(row._id)}
      stacked={{
        title: (row) =>
          `${row.kind === "cpa" ? "CPA" : "Slot"} invoice ${idString(row._id)}`,
        titleColumn: "kind",
        facts: ["amount", "status", "lock", "id"],
        headingLevel: 2,
      }}
    />
  );
}

function invoiceStatusLabel(status: string): string {
  switch (status) {
    case "draft":
      return "Draft";
    case "pending_signoff":
      return "Waiting for sign-off";
    case "issued":
      return "Issued";
    case "paid":
      return "Paid";
    case "void":
      return "Void";
    default:
      return status;
  }
}
