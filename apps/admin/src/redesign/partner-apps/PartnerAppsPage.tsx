"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";

import { listPartners, type PartnerAppSummary } from "@/lib/api/partnersApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import PageHeader from "../PageHeader";
import { ButtonLink } from "../ui/Button";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import PartnerKeysSection, {
  useCanManagePartnerKeys,
} from "./PartnerKeysSection";
import {
  actionsSummary,
  authModeLabel,
  partnerStatusWords,
  settingsVersionLabel,
} from "./partnerModel";
import PageContainer from "../ui/PageContainer";

/**
 * Page 75, Partner apps (#4267): the apps that send actions through the
 * partner API, and their keys. Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=partner-apps.
 *
 * Boards: 1A the MiniPay card with test and live keys; 1E no partners yet.
 * Seed MiniPay is hidden — it is an engineering setup step.
 */
export default function PartnerAppsPage() {
  const partnersQuery = useQuery({
    queryKey: ["partners", "list"],
    queryFn: () => listPartners(),
  });
  const canManageKeys = useCanManagePartnerKeys();

  let body;
  if (partnersQuery.isPending) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={3}
        label="Loading partner apps"
      />
    );
  } else if (partnersQuery.isError) {
    body = (
      <StateBlock
        variant="error"
        what="partner apps"
        reason={getApiErrorMessage(
          partnersQuery.error,
          "the server did not answer.",
        )}
        onRetry={() => void partnersQuery.refetch()}
      />
    );
  } else if ((partnersQuery.data ?? []).length === 0) {
    body = (
      <StateBlock
        variant="empty"
        title="No partners yet"
        text="Partners appear here once engineering registers them. There is nothing to seed from this page."
      />
    );
  } else {
    body = (
      <ul className="m-0 flex list-none flex-col gap-4 p-0">
        {(partnersQuery.data ?? []).map((partner) => (
          <li key={partner.partner_key}>
            <PartnerCard partner={partner} canManageKeys={canManageKeys} />
          </li>
        ))}
      </ul>
    );
  }

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Partner apps"
        icon="link"
        subtitle="Look after the apps that send actions to GoGoCash through the partner API, and their keys."
      />
      {body}
    </PageContainer>
  );
}

function PartnerCard({
  partner,
  canManageKeys,
}: {
  partner: PartnerAppSummary;
  canManageKeys: boolean;
}) {
  const status = partnerStatusWords(partner.status);
  const href = `/partners/${encodeURIComponent(partner.partner_key)}`;

  return (
    <article className="border-ggc-line rounded-ggc-xl flex flex-col gap-4 border p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-ggc-card-title text-ggc-ink m-0 font-bold">
              <Link
                href={href}
                className="text-ggc-ink hover:text-ggc-accent focus-visible:outline-ggc-focus rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2"
              >
                {partner.display_name}
              </Link>
            </h2>
            {status.status ? (
              <StatusPill status={status.status} />
            ) : (
              <StatusPill label={status.label} tone={status.tone} />
            )}
          </div>
          <p className="text-ggc-body text-ggc-ink-muted m-0 mt-1">
            {authModeLabel(partner.auth_mode)}
            {" · "}
            {actionsSummary(partner.actions.length)}
            {" · "}
            {settingsVersionLabel(partner.config_revision)}
          </p>
        </div>
        <ButtonLink href={href} variant="secondary" size="sm">
          See actions
        </ButtonLink>
      </div>
      <PartnerKeysSection
        partnerKey={partner.partner_key}
        displayName={partner.display_name}
        canManageKeys={canManageKeys}
      />
    </article>
  );
}
