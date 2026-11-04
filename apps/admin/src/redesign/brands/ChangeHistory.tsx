"use client";

import { useQuery } from "@tanstack/react-query";

import {
  listAdminActivity,
  type AdminActivityEvent,
} from "@/lib/api/activityApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import { formatDateTimeLine } from "../format";
import { ErrorLine, SectionHead } from "./parts";

const LIMIT = 20;

function byLine(event: AdminActivityEvent): string {
  if (event.actor_type === "system") return "The system";
  return `By ${event.actor_label || event.actor_id || "an admin"}`;
}

type BrandHistoryProps = {
  brandId: string;
  description: string;
};

type OfferHistoryProps = {
  entityType: "offer";
  entityId: string;
  description: string;
};

/**
 * Change history: admin activity for one brand across its programmes
 * (`GET /admin/activity?brand_id=…`, #3982) or one programme
 * (`entity_type=offer&entity_id=…`), newest first, with who made each change.
 */
export default function ChangeHistory(
  props: BrandHistoryProps | OfferHistoryProps,
) {
  const isBrand = "brandId" in props;
  const queryKey = isBrand
    ? (["admin-activity", "brand", props.brandId, LIMIT] as const)
    : (["admin-activity", "offer", props.entityId, LIMIT] as const);
  const history = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      listAdminActivity(
        isBrand
          ? { brand_id: props.brandId, limit: LIMIT }
          : {
              entity_type: "offer",
              entity_id: props.entityId,
              limit: LIMIT,
            },
        signal,
      ),
  });
  const events = history.data?.data ?? [];
  const headingId = isBrand
    ? `history-${props.brandId}`
    : `history-${props.entityId}`;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <SectionHead
        id={headingId}
        title="Change history"
        chip="Newest first"
        description={props.description}
      />
      {history.isError ? (
        <ErrorLine>
          {getApiErrorMessage(
            history.error,
            "The history could not be loaded.",
          )}
        </ErrorLine>
      ) : history.isPending ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">Loading history…</p>
      ) : events.length === 0 ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          No changes recorded yet.
        </p>
      ) : (
        <ol className="rounded-ggc-xl border-ggc-line m-0 flex list-none flex-col border px-4 pt-4">
          {events.map((event, index) => {
            const last = index === events.length - 1;
            return (
              <li
                key={event._id}
                className="grid grid-cols-[128px_12px_minmax(0,1fr)] gap-x-3.5"
              >
                <span className="text-ggc-caption text-ggc-ink-faint leading-5 whitespace-nowrap tabular-nums">
                  {formatDateTimeLine(event.occurred_at)}
                </span>
                <span
                  aria-hidden="true"
                  className="flex flex-col items-center self-stretch"
                >
                  <span
                    className={`rounded-ggc-pill mt-[5px] h-2.5 w-2.5 shrink-0 ${
                      event.actor_type === "admin"
                        ? "bg-ggc-accent"
                        : "bg-ggc-line-strong"
                    }`}
                  />
                  {last ? null : (
                    <span className="bg-ggc-line mt-1 w-px flex-auto" />
                  )}
                </span>
                <span className="flex min-w-0 flex-col pb-4">
                  <span className="text-ggc-body text-ggc-ink [overflow-wrap:anywhere]">
                    {event.summary}
                  </span>
                  <span className="text-ggc-caption text-ggc-ink-faint">
                    {byLine(event)}
                  </span>
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
