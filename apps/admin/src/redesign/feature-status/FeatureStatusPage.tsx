"use client";

import { useFeatureStatus } from "@/lib/api/featureStatusApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import PageHeader from "../PageHeader";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import PageContainer from "../ui/PageContainer";

/**
 * Page 74, Feature status (#4266): which admin features are on today, and
 * what an off switch means for an admin's work. Read only for every role.
 * Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=feature-status.
 *
 * Boards: 1A the four core switches; 1B with the other server switches; 1C
 * could not load. The page draws whatever the server sends, in that order.
 */
export default function FeatureStatusPage() {
  const status = useFeatureStatus();
  const features = status.data ?? [];
  const onCount = features.filter((feature) => feature.enabled).length;

  let body;
  if (status.isLoading) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={4}
        label="Loading feature status"
      />
    );
  } else if (status.isError) {
    body = (
      <StateBlock
        variant="error"
        what="feature status"
        reason={getApiErrorMessage(status.error, "the server did not answer.")}
        onRetry={() => void status.refetch()}
      />
    );
  } else {
    body = (
      <div className="flex flex-col gap-3">
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          {onCount === 1 ? "1 on" : `${onCount} on`}
        </p>
        <ul
          className="rounded-ggc-xl border-ggc-line m-0 list-none border p-0"
          aria-busy={false}
        >
          {features.map((feature, index) => (
            <li
              key={feature.key}
              className={`flex flex-col gap-1 px-4 py-3.5 sm:flex-row sm:items-start sm:justify-between sm:gap-4 ${
                index > 0 ? "border-ggc-line border-t" : ""
              }`}
            >
              <div className="min-w-0">
                <p className="text-ggc-body text-ggc-ink m-0 font-medium">
                  {feature.label}
                </p>
                {feature.whenOff ? (
                  <p className="text-ggc-body text-ggc-ink-muted m-0 mt-0.5">
                    {feature.whenOff}
                  </p>
                ) : null}
              </div>
              <StatusPill
                label={feature.enabled ? "On" : "Off"}
                tone={feature.enabled ? "positive" : "neutral"}
              />
            </li>
          ))}
        </ul>
      </div>
    );
  }

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Feature status"
        icon="flag"
        subtitle="Which admin features are switched on today, and what an off switch means for your work. Nothing to change here — engineering sets each switch."
      />
      {body}
    </PageContainer>
  );
}
