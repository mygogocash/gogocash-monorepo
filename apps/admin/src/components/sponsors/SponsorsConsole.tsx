"use client";

import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import NoData from "@/components/common/NoData";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { usePermissions } from "@/hooks/usePermissions";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import {
  approveSponsoredMission,
  approveSponsorCampaign,
  goLiveSponsoredMission,
  listSponsorAccounts,
  listSponsorCampaigns,
  listSponsorEvents,
  listSponsorInvoices,
  listSponsoredMissions,
  markSponsorCampaignSlotPaid,
  pauseSponsoredMission,
} from "@/lib/api/sponsorsApi";

type Tab = "accounts" | "campaigns" | "missions" | "events" | "invoices";

const TABS: { id: Tab; label: string }[] = [
  { id: "accounts", label: "Accounts" },
  { id: "campaigns", label: "Campaigns" },
  { id: "missions", label: "Missions" },
  { id: "events", label: "Events" },
  { id: "invoices", label: "Invoices" },
];

/**
 * Ops console for Sponsor MVP-E (#2464). Lists + high-leverage transitions.
 * Full create forms stay thin — Tee fills via API until UX feedback lands.
 */
export default function SponsorsConsole() {
  const { can } = usePermissions();
  const canManage = can("sponsor:manage");
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>("accounts");
  const [banner, setBanner] = useState<string | null>(null);

  const accounts = useQuery({
    queryKey: ["sponsors", "accounts"],
    queryFn: listSponsorAccounts,
  });
  const campaigns = useQuery({
    queryKey: ["sponsors", "campaigns"],
    queryFn: listSponsorCampaigns,
  });
  const missions = useQuery({
    queryKey: ["sponsors", "missions"],
    queryFn: listSponsoredMissions,
  });
  const events = useQuery({
    queryKey: ["sponsors", "events"],
    queryFn: () => listSponsorEvents(100),
  });
  const invoices = useQuery({
    queryKey: ["sponsors", "invoices"],
    queryFn: listSponsorInvoices,
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["sponsors"] });
  };

  const approveMut = useMutation({
    mutationFn: (id: string) => approveSponsorCampaign(id),
    onSuccess: () => {
      setBanner("Campaign approved → pending_payment.");
      invalidate();
    },
    onError: (e) => setBanner(getApiErrorMessage(e)),
  });
  const paidMut = useMutation({
    mutationFn: (id: string) => markSponsorCampaignSlotPaid(id),
    onSuccess: () => {
      setBanner("Slot marked paid.");
      invalidate();
    },
    onError: (e) => setBanner(getApiErrorMessage(e)),
  });
  const approveMissionMut = useMutation({
    mutationFn: (id: string) => approveSponsoredMission(id),
    onSuccess: () => {
      setBanner("Mission approved.");
      invalidate();
    },
    onError: (e) => setBanner(getApiErrorMessage(e)),
  });
  const liveMut = useMutation({
    mutationFn: (args: { id: string; exception?: boolean }) =>
      goLiveSponsoredMission(args.id, { exception: args.exception }),
    onSuccess: () => {
      setBanner("Mission live.");
      invalidate();
    },
    onError: (e) => setBanner(getApiErrorMessage(e)),
  });
  const pauseMut = useMutation({
    mutationFn: (id: string) => pauseSponsoredMission(id),
    onSuccess: () => {
      setBanner("Mission paused.");
      invalidate();
    },
    onError: (e) => setBanner(getApiErrorMessage(e)),
  });

  const activeQuery = useMemo(() => {
    switch (tab) {
      case "accounts":
        return accounts;
      case "campaigns":
        return campaigns;
      case "missions":
        return missions;
      case "events":
        return events;
      case "invoices":
        return invoices;
    }
  }, [tab, accounts, campaigns, missions, events, invoices]);

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-head-md font-semibold text-gray-900 dark:text-white">
          Sponsor ops
        </h2>
        <p className="text-head-md-desc text-gray-600 dark:text-gray-400">
          MVP-E console (#2464). Public hop is{" "}
          <code className="text-head-sm-desc">
            api.gogocash.co/go/&#123;code&#125;
          </code>
          . CPA invoice issued/paid stays locked until #2466.
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={
              tab === t.id
                ? "bg-brand-500 text-head-sm rounded-md px-3 py-1.5 font-medium text-white"
                : "text-head-sm rounded-md border border-gray-200 bg-white px-3 py-1.5 text-gray-800 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-300"
            }
          >
            {t.label}
          </button>
        ))}
      </div>

      {banner ? (
        <div className="border-brand-200 bg-brand-50 text-brand-900 dark:border-brand-900/40 dark:bg-brand-900/20 dark:text-brand-300 text-head-sm rounded-md border px-4 py-3">
          {banner}
        </div>
      ) : null}

      {activeQuery.isLoading ? (
        <div className="text-head-sm rounded-md border border-dashed border-gray-200 p-6 text-center text-gray-600 dark:border-gray-800 dark:text-gray-400">
          Loading…
        </div>
      ) : activeQuery.isError ? (
        <div className="text-head-sm rounded-md border border-red-200 bg-red-50 px-4 py-3 text-red-800 dark:border-red-900/40 dark:bg-red-900/20 dark:text-red-300">
          {getApiErrorMessage(activeQuery.error)}
        </div>
      ) : tab === "accounts" ? (
        <AccountsTable rows={accounts.data ?? []} />
      ) : tab === "campaigns" ? (
        <CampaignsTable
          rows={campaigns.data ?? []}
          canManage={canManage}
          onApprove={(id) => approveMut.mutate(id)}
          onMarkPaid={(id) => paidMut.mutate(id)}
          busy={approveMut.isPending || paidMut.isPending}
        />
      ) : tab === "missions" ? (
        <MissionsTable
          rows={missions.data ?? []}
          canManage={canManage}
          onApprove={(id) => approveMissionMut.mutate(id)}
          onLive={(id, exception) => liveMut.mutate({ id, exception })}
          onPause={(id) => pauseMut.mutate(id)}
          busy={
            approveMissionMut.isPending ||
            liveMut.isPending ||
            pauseMut.isPending
          }
        />
      ) : tab === "events" ? (
        <EventsTable rows={events.data ?? []} />
      ) : (
        <InvoicesTable rows={invoices.data ?? []} />
      )}
    </div>
  );
}

function AccountsTable({
  rows,
}: {
  rows: Awaited<ReturnType<typeof listSponsorAccounts>>;
}) {
  if (rows.length === 0) {
    return (
      <NoData title="No sponsor accounts">
        Create via API POST /admin/sponsors/accounts.
      </NoData>
    );
  }
  return (
    <div className={ADMIN_TABLE_SCROLL_CLASS}>
      <table className="text-head-sm min-w-full text-left">
        <thead>
          <tr className="border-b border-gray-200 text-gray-600 dark:border-gray-800">
            <th className="px-3 py-2 font-medium">Name</th>
            <th className="px-3 py-2 font-medium">Status</th>
            <th className="px-3 py-2 font-medium">Tax ID</th>
            <th className="px-3 py-2 font-medium">Id</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr
              key={r._id}
              className="border-b border-gray-100 dark:border-gray-800"
            >
              <td className="px-3 py-2 text-gray-900 dark:text-white">
                {r.display_name || r.legal_name || "—"}
              </td>
              <td className="px-3 py-2">{r.status}</td>
              <td className="px-3 py-2">{r.tax_id || "—"}</td>
              <td className="text-head-sm-desc px-3 py-2 font-mono">{r._id}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CampaignsTable({
  rows,
  canManage,
  onApprove,
  onMarkPaid,
  busy,
}: {
  rows: Awaited<ReturnType<typeof listSponsorCampaigns>>;
  canManage: boolean;
  onApprove: (id: string) => void;
  onMarkPaid: (id: string) => void;
  busy: boolean;
}) {
  if (rows.length === 0) {
    return (
      <NoData title="No campaigns">
        Create via API POST /admin/sponsors/campaigns.
      </NoData>
    );
  }
  return (
    <div className={ADMIN_TABLE_SCROLL_CLASS}>
      <table className="text-head-sm min-w-full text-left">
        <thead>
          <tr className="border-b border-gray-200 text-gray-600 dark:border-gray-800">
            <th className="px-3 py-2 font-medium">Month / SKU</th>
            <th className="px-3 py-2 font-medium">Status</th>
            <th className="px-3 py-2 font-medium">Quest</th>
            <th className="px-3 py-2 font-medium">Actions</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr
              key={r._id}
              className="border-b border-gray-100 dark:border-gray-800"
            >
              <td className="px-3 py-2">
                {r.month} · {r.sku}
                {r.slot_exception_unpaid_live ? (
                  <span className="text-head-sm-desc ml-2 text-amber-700 dark:text-amber-600">
                    unpaid-live exception
                  </span>
                ) : null}
              </td>
              <td className="px-3 py-2">{r.status}</td>
              <td className="text-head-sm-desc px-3 py-2 font-mono">
                {r.quest_id}
              </td>
              <td className="space-x-2 px-3 py-2">
                {canManage && r.status === "draft" ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onApprove(r._id)}
                    className="text-brand-700 text-head-sm-desc dark:text-brand-400 font-medium hover:underline disabled:opacity-50"
                  >
                    Approve
                  </button>
                ) : null}
                {canManage && r.status === "pending_payment" ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onMarkPaid(r._id)}
                    className="text-brand-700 text-head-sm-desc dark:text-brand-400 font-medium hover:underline disabled:opacity-50"
                  >
                    Mark slot paid
                  </button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MissionsTable({
  rows,
  canManage,
  onApprove,
  onLive,
  onPause,
  busy,
}: {
  rows: Awaited<ReturnType<typeof listSponsoredMissions>>;
  canManage: boolean;
  onApprove: (id: string) => void;
  onLive: (id: string, exception?: boolean) => void;
  onPause: (id: string) => void;
  busy: boolean;
}) {
  if (rows.length === 0) {
    return (
      <NoData title="No missions">
        Create via API POST /admin/sponsors/missions.
      </NoData>
    );
  }
  return (
    <div className={ADMIN_TABLE_SCROLL_CLASS}>
      <table className="text-head-sm min-w-full text-left">
        <thead>
          <tr className="border-b border-gray-200 text-gray-600 dark:border-gray-800">
            <th className="px-3 py-2 font-medium">Title</th>
            <th className="px-3 py-2 font-medium">Status</th>
            <th className="px-3 py-2 font-medium">Badge</th>
            <th className="px-3 py-2 font-medium">Actions</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr
              key={r._id}
              className="border-b border-gray-100 dark:border-gray-800"
            >
              <td className="px-3 py-2">{r.title_th || r.title_en || r._id}</td>
              <td className="px-3 py-2">{r.status}</td>
              <td className="px-3 py-2">
                {r.sponsored_badge_required === false ? (
                  <span className="text-amber-700 dark:text-amber-600">
                    required=false (blocks live)
                  </span>
                ) : (
                  "required"
                )}
              </td>
              <td className="space-x-2 px-3 py-2">
                {canManage && r.status === "draft" ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onApprove(r._id)}
                    className="text-brand-700 text-head-sm-desc dark:text-brand-400 font-medium hover:underline disabled:opacity-50"
                  >
                    Approve
                  </button>
                ) : null}
                {canManage &&
                (r.status === "approved" || r.status === "paused") ? (
                  <>
                    <button
                      type="button"
                      disabled={busy || r.sponsored_badge_required === false}
                      title={
                        r.sponsored_badge_required === false
                          ? "Sponsored badge requirement must be true before go-live (#2465)"
                          : undefined
                      }
                      onClick={() => onLive(r._id)}
                      className="text-brand-700 text-head-sm-desc dark:text-brand-400 font-medium hover:underline disabled:opacity-50"
                    >
                      Go live
                    </button>
                    <button
                      type="button"
                      disabled={busy || r.sponsored_badge_required === false}
                      onClick={() => {
                        if (
                          window.confirm(
                            "Unpaid-slot live exception? Superadmin only; audited as slot_exception_unpaid_live.",
                          )
                        ) {
                          onLive(r._id, true);
                        }
                      }}
                      className="text-head-sm-desc font-medium text-amber-700 hover:underline disabled:opacity-50 dark:text-amber-600"
                    >
                      Live w/ exception
                    </button>
                  </>
                ) : null}
                {canManage && r.status === "live" ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onPause(r._id)}
                    className="text-head-sm-desc font-medium text-gray-800 hover:underline disabled:opacity-50 dark:text-gray-300"
                  >
                    Pause
                  </button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function EventsTable({
  rows,
}: {
  rows: Awaited<ReturnType<typeof listSponsorEvents>>;
}) {
  if (rows.length === 0) {
    return (
      <NoData title="No attribution events">
        Clicks and CPA confirms appear after /go + network confirm.
      </NoData>
    );
  }
  return (
    <div className={ADMIN_TABLE_SCROLL_CLASS}>
      <table className="text-head-sm min-w-full text-left">
        <thead>
          <tr className="border-b border-gray-200 text-gray-600 dark:border-gray-800">
            <th className="px-3 py-2 font-medium">Type</th>
            <th className="px-3 py-2 font-medium">Billable</th>
            <th className="px-3 py-2 font-medium">Click</th>
            <th className="px-3 py-2 font-medium">When</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr
              key={r._id}
              className="border-b border-gray-100 dark:border-gray-800"
            >
              <td className="px-3 py-2">{r.type}</td>
              <td className="px-3 py-2">
                {r.billable ? "yes" : "no"}
                {r.billable_reason ? (
                  <span className="text-head-sm-desc ml-1 text-gray-600">
                    ({r.billable_reason})
                  </span>
                ) : null}
              </td>
              <td className="text-head-sm-desc px-3 py-2 font-mono">
                {r.click_id || "—"}
              </td>
              <td className="text-head-sm-desc px-3 py-2">
                {r.occurred_at || "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function InvoicesTable({
  rows,
}: {
  rows: Awaited<ReturnType<typeof listSponsorInvoices>>;
}) {
  if (rows.length === 0) {
    return (
      <NoData title="No invoices">
        Slot invoice drafts appear after create.
      </NoData>
    );
  }
  return (
    <div className={ADMIN_TABLE_SCROLL_CLASS}>
      <table className="text-head-sm min-w-full text-left">
        <thead>
          <tr className="border-b border-gray-200 text-gray-600 dark:border-gray-800">
            <th className="px-3 py-2 font-medium">Kind</th>
            <th className="px-3 py-2 font-medium">Status</th>
            <th className="px-3 py-2 font-medium">Amount (satang)</th>
            <th className="px-3 py-2 font-medium">Id</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr
              key={r._id}
              className="border-b border-gray-100 dark:border-gray-800"
            >
              <td className="px-3 py-2">{r.kind}</td>
              <td className="px-3 py-2">{r.status}</td>
              <td className="px-3 py-2">{r.amount_satang ?? "—"}</td>
              <td className="text-head-sm-desc px-3 py-2 font-mono">{r._id}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
