"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";

import { getPartner } from "@/lib/api/partnersApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import { FrameIcon } from "../frame/frameIcons";
import PageHeader from "../PageHeader";
import DataTable, { type DataTableColumn } from "../ui/DataTable";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import PartnerKeysSection, {
  useCanManagePartnerKeys,
} from "./PartnerKeysSection";
import {
  authModeLabel,
  capLabel,
  identityPrimaryLabel,
  partnerStatusWords,
  rankLabel,
  settingsVersionLabel,
  valueKindLabel,
  verificationLabel,
} from "./partnerModel";

type ActionRow = {
  action_key: string;
  verification: string;
  rank: string;
  value: string;
  cap: string;
};

const ACTION_COLUMNS: readonly DataTableColumn<ActionRow>[] = [
  {
    key: "action",
    header: "Action",
    width: "minmax(140px, 1.1fr)",
    cell: (row) => (
      <span className="text-ggc-body text-ggc-ink font-medium">
        {row.action_key}
      </span>
    ),
  },
  {
    key: "verification",
    header: "How we check",
    width: "minmax(120px, 1fr)",
    cell: (row) => (
      <span className="text-ggc-body text-ggc-ink">{row.verification}</span>
    ),
  },
  {
    key: "rank",
    header: "Rank",
    width: "88px",
    cell: (row) => (
      <span className="text-ggc-body text-ggc-ink">{row.rank}</span>
    ),
  },
  {
    key: "value",
    header: "What members get",
    width: "minmax(120px, 0.9fr)",
    cell: (row) => (
      <span className="text-ggc-body text-ggc-ink">{row.value}</span>
    ),
  },
  {
    key: "cap",
    header: "The most",
    width: "96px",
    cell: (row) => (
      <span className="text-ggc-body text-ggc-ink">{row.cap}</span>
    ),
  },
];

/**
 * Back to the list, drawn as every redesign back link is: the kit's arrow
 * icon, hidden, and the words, never a typed "←" (#5739 I1).
 */
function BackToPartners() {
  return (
    <Link
      href="/partners"
      className="text-ggc-body text-ggc-accent focus-visible:outline-ggc-focus inline-flex w-fit items-center gap-1.5 font-medium focus-visible:outline-2 focus-visible:outline-offset-2"
    >
      <FrameIcon name="arrowLeft" size={16} strokeWidth={2} />
      Partner apps
    </Link>
  );
}

/**
 * Page 75 · 1B, a partner opened (#4267): actions, how we check them, and the
 * partner's test and live keys. Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=partner-apps on `/partners/[key]`.
 */
export default function PartnerAppPage({ partnerKey }: { partnerKey: string }) {
  const partnerQuery = useQuery({
    queryKey: ["partners", "detail", partnerKey],
    queryFn: () => getPartner(partnerKey),
  });
  const canManageKeys = useCanManagePartnerKeys();

  if (partnerQuery.isPending) {
    return (
      <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-6">
        <StateBlock
          variant="loading"
          shape="lines"
          count={4}
          label="Loading partner"
        />
      </div>
    );
  }

  if (partnerQuery.isError || !partnerQuery.data) {
    return (
      <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-6">
        <BackToPartners />
        <StateBlock
          variant="error"
          what="this partner"
          reason={
            partnerQuery.error
              ? getApiErrorMessage(
                  partnerQuery.error,
                  "the server did not answer.",
                )
              : "Partner not found."
          }
          onRetry={() => void partnerQuery.refetch()}
        />
      </div>
    );
  }

  const partner = partnerQuery.data;
  const status = partnerStatusWords(partner.status);
  const actionRows: ActionRow[] = partner.actions.map((action) => ({
    action_key: action.action_key,
    verification: verificationLabel(action.verification_mode),
    rank: rankLabel(action.rank_bearing),
    value: valueKindLabel(action.value_kind),
    cap: capLabel(action.per_user_cap),
  }));

  return (
    <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-6">
      <BackToPartners />
      <PageHeader
        title={partner.display_name}
        icon="link"
        pills={
          status.status ? (
            <StatusPill status={status.status} />
          ) : (
            <StatusPill label={status.label} tone={status.tone} />
          )
        }
        subtitle={`${partner.partner_key} · ${settingsVersionLabel(partner.config_revision)}`}
      />

      <section
        aria-labelledby="partner-about"
        className="border-ggc-line rounded-ggc-xl flex flex-col gap-3 border p-4 sm:p-5"
      >
        <h2
          id="partner-about"
          className="text-ggc-card-title text-ggc-ink m-0 font-bold"
        >
          About
        </h2>
        <dl className="m-0 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <dt className="text-ggc-caption text-ggc-ink-muted m-0">
              How it signs in
            </dt>
            <dd className="text-ggc-body text-ggc-ink m-0 mt-0.5">
              {authModeLabel(partner.auth_mode)}
            </dd>
          </div>
          <div>
            <dt className="text-ggc-caption text-ggc-ink-muted m-0">
              Identity
            </dt>
            <dd className="text-ggc-body text-ggc-ink m-0 mt-0.5">
              {identityPrimaryLabel(partner.identity.primary)}
            </dd>
          </div>
        </dl>
      </section>

      <section
        aria-labelledby="partner-actions"
        className="flex flex-col gap-3"
      >
        <h2
          id="partner-actions"
          className="text-ggc-card-title text-ggc-ink m-0 font-bold"
        >
          Actions
        </h2>
        {actionRows.length === 0 ? (
          <StateBlock
            variant="empty"
            title="No actions yet"
            text="This partner has no actions configured."
          />
        ) : (
          <DataTable
            title="Actions"
            columns={ACTION_COLUMNS}
            rows={actionRows}
            rowKey={(row) => row.action_key}
            minWidth={720}
            density="list"
            stacked={{
              title: (row) => `Action ${row.action_key}`,
              // The action cell is the key alone, already in the title.
              titleColumn: "action",
              facts: ["verification", "rank", "value", "cap"],
            }}
          />
        )}
      </section>

      <PartnerKeysSection
        partnerKey={partner.partner_key}
        displayName={partner.display_name}
        canManageKeys={canManageKeys}
      />
    </div>
  );
}
