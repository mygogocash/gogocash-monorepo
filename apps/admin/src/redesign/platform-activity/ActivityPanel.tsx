"use client";

import { useQuery } from "@tanstack/react-query";
import type { AdminV2ActivityEvent } from "@gogocash/contracts";
import Link from "next/link";

import { apiClient } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { safeMediaSrc } from "@/lib/securityPrimitives";
import { pathImage } from "@/utils/helper";

import { formatMoney } from "../format";
import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import IdCopy from "../ui/IdCopy";
import KeyValueList from "../ui/KeyValueList";
import StateBlock from "../ui/StateBlock";
import {
  actionLabel,
  brandGroupingFromEvent,
  changeLine,
  changesStatus,
  isApprovedWithdrawal,
  isBrandGroupingApplied,
  isTopBrandsSaved,
  isWithdrawalEvent,
  memberUserIdFromEvent,
  openedRecordRows,
  topBrandsFromEvent,
  viaLabel,
} from "./activityModel";

type Props = {
  event: AdminV2ActivityEvent | null;
  onClose: () => void;
  /** Whether this admin may load a withdrawal slip (`withdraw:view`). */
  canViewSlip: boolean;
};

function WithdrawalBits({
  event,
  canViewSlip,
}: {
  event: AdminV2ActivityEvent;
  canViewSlip: boolean;
}) {
  const withdrawId = event.entity_id?.trim() ?? "";
  const query = useQuery({
    queryKey: ["admin", "activity", "withdraw", withdrawId],
    queryFn: async () => {
      const res = await apiClient.getWithdraws({
        search: withdrawId,
        limit: 20,
        page: 1,
      });
      return res.data.find((row) => row._id === withdrawId) ?? null;
    },
    enabled: Boolean(withdrawId) && canViewSlip,
    retry: false,
  });

  const row = query.data;
  const memberId = memberUserIdFromEvent(
    event,
    row?.user_id?._id ? String(row.user_id._id) : null,
  );
  const currency = row?.currency?.trim() || "THB";
  const requested = row?.amount_total;
  const net = row?.amount_net;
  const fee =
    requested != null && net != null
      ? Number(requested) - Number(net)
      : row?.percent_fee;

  return (
    <>
      {memberId ? (
        <DetailPanelSection title="Member">
          <div className="flex flex-col gap-1">
            <span className="text-ggc-caption text-ggc-ink-muted">User ID</span>
            <IdCopy
              id={memberId}
              copyLabel={`Copy member User ID ${memberId}`}
              size="id-body"
            />
          </div>
        </DetailPanelSection>
      ) : null}

      {row ? (
        <DetailPanelSection title="Amount">
          <KeyValueList
            labelWidth={140}
            parts={[
              {
                items: [
                  {
                    label: "Requested",
                    value: formatMoney(requested, currency),
                  },
                  {
                    label: "Fee",
                    value: `− ${formatMoney(fee, currency)}`,
                    tone: "muted",
                  },
                  {
                    label: "To send",
                    value: (
                      <span className="font-bold">
                        {formatMoney(net, currency)}
                      </span>
                    ),
                  },
                ],
              },
            ]}
          />
        </DetailPanelSection>
      ) : null}

      {canViewSlip && isApprovedWithdrawal(event) ? (
        <DetailPanelSection title="Payment slip">
          {query.isLoading ? (
            <StateBlock
              variant="loading"
              shape="lines"
              label="Loading payment slip"
            />
          ) : query.isError ? (
            <p role="alert" className="text-ggc-body text-ggc-danger m-0">
              {getApiErrorMessage(query.error, "Could not load the withdrawal")}
            </p>
          ) : (
            (() => {
              const rawSlip = row?.slip_file?.trim()
                ? pathImage(row.slip_file)
                : null;
              const slipSrc = safeMediaSrc(rawSlip);
              const downloadHref = safeMediaSrc(rawSlip, { allowData: false });
              return slipSrc ? (
                <div className="flex flex-col gap-3">
                  {/* eslint-disable-next-line @next/next/no-img-element -- authenticated slip proxy */}
                  <img
                    src={slipSrc}
                    alt="Payment slip"
                    className="border-ggc-line rounded-ggc-md w-full border"
                  />
                  {downloadHref ? (
                    <Button
                      variant="secondary"
                      size="md"
                      onClick={() => {
                        const a = document.createElement("a");
                        a.href = downloadHref;
                        a.download = "payment-slip";
                        a.target = "_blank";
                        a.rel = "noopener noreferrer";
                        a.click();
                      }}
                    >
                      Save slip
                    </Button>
                  ) : null}
                </div>
              ) : (
                <p className="text-ggc-body text-ggc-ink-muted m-0">
                  No payment slip on this withdrawal.
                </p>
              );
            })()
          )}
        </DetailPanelSection>
      ) : null}
    </>
  );
}

function TopBrandsBits({ event }: { event: AdminV2ActivityEvent }) {
  const lists = topBrandsFromEvent(event);
  const rows =
    lists.desktop.length > 0
      ? lists.desktop
      : lists.mobile.length > 0
        ? lists.mobile
        : [];

  if (rows.length === 0) {
    return (
      <StateBlock variant="waiting">
        <p className="text-ggc-body m-0">Saved Top brands list</p>
      </StateBlock>
    );
  }

  return (
    <DetailPanelSection title="Top brands saved">
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {rows.map((brand) => (
          <li key={`${brand.offer_id}-${brand.name}`}>
            <Link
              href={
                brand.brand_id
                  ? `/brands/${encodeURIComponent(brand.brand_id)}`
                  : `/brands?offer=${encodeURIComponent(brand.offer_id)}`
              }
              className="border-ggc-line bg-ggc-subtle hover:bg-ggc-surface-raised focus-visible:outline-ggc-focus rounded-ggc-md flex items-center gap-3 border px-3 py-2.5 no-underline focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              <span
                aria-hidden
                className="bg-ggc-surface-raised text-ggc-ink-muted rounded-ggc-md text-ggc-caption flex size-9 shrink-0 items-center justify-center font-bold"
              >
                {brand.name.slice(0, 1).toUpperCase()}
              </span>
              <span className="text-ggc-body text-ggc-ink font-medium">
                {brand.name}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </DetailPanelSection>
  );
}

function BrandGroupBits({ event }: { event: AdminV2ActivityEvent }) {
  const meta = brandGroupingFromEvent(event);
  return (
    <DetailPanelSection title="Brands linked to a group">
      <KeyValueList
        labelWidth={140}
        parts={[
          {
            items: [
              {
                label: "Brand",
                value: meta.brandName ?? event.summary,
              },
              {
                label: "Country",
                value: meta.country ?? "—",
              },
              {
                label: "Offers linked",
                value: String(meta.offerIds.length),
              },
              ...(meta.groupingId
                ? [
                    {
                      label: "Group ID",
                      value: meta.groupingId,
                      mono: true,
                      copy: {
                        text: meta.groupingId,
                        label: `Copy group ID ${meta.groupingId}`,
                      },
                    },
                  ]
                : []),
            ],
          },
        ]}
      />
      {meta.offerIds.length > 0 ? (
        <ul className="text-ggc-body text-ggc-ink-muted m-0 mt-2 list-disc pl-5">
          {meta.offerIds.map((id) => (
            <li key={id} className="font-ggc-mono text-ggc-id-body">
              {id}
            </li>
          ))}
        </ul>
      ) : null}
    </DetailPanelSection>
  );
}

/**
 * #5536: an opened transaction's personal-data read names the record it
 * opened and, as its subjects, the people that record names. Both are drawn,
 * so a reader sees which conversion or withdrawal was read, and whose data
 * it holds.
 */
function OpenedRecordBits({ event }: { event: AdminV2ActivityEvent }) {
  const rows = openedRecordRows(event);
  if (!rows) return null;
  return (
    <DetailPanelSection title="Record opened">
      <KeyValueList
        labelWidth={140}
        parts={[
          {
            items: rows.map((row) => ({
              label: row.label,
              value: row.id,
              mono: true,
              copy: { text: row.id, label: row.copyLabel },
            })),
          },
        ]}
      />
    </DetailPanelSection>
  );
}

/**
 * Board 1B / 1G / 1H side panel (440px). Esc closes and focus returns via
 * DetailPanel.
 */
export default function ActivityPanel({ event, onClose, canViewSlip }: Props) {
  const open = Boolean(event);
  const title = event ? actionLabel(event.action, event.summary) : "Change";
  // #5706 S17: who did it, and whether the browser agent made the read.
  const byLine = event
    ? [event.actor_label ? `By ${event.actor_label}` : null, viaLabel(event)]
        .filter(Boolean)
        .join(" · ")
    : "";

  return (
    <DetailPanel
      open={open}
      title={title}
      filedAt={event?.occurred_at}
      // The rows and day headers are on the Bangkok clock; so is this stamp.
      filedClock="bangkok"
      density="roomy"
      onClose={onClose}
      closeLabel="Close change"
      recordId={event?._id}
      meta={
        byLine ? (
          <span className="text-ggc-caption text-ggc-ink-muted">{byLine}</span>
        ) : null
      }
    >
      {event ? (
        <>
          <DetailPanelSection title="What changed">
            <p className="text-ggc-body text-ggc-ink m-0">{event.summary}</p>
          </DetailPanelSection>

          {(() => {
            const status = changesStatus(event);
            if (status === "waiting") {
              return (
                <StateBlock variant="waiting">
                  <DetailPanelSection title="Before and after">
                    <p className="text-ggc-body text-ggc-ink-muted m-0">
                      Before → after lines for this change
                    </p>
                  </DetailPanelSection>
                </StateBlock>
              );
            }
            if (status === "empty") {
              return (
                <p className="text-ggc-body text-ggc-ink-muted m-0">
                  This change has no before and after values.
                </p>
              );
            }
            return (
              <DetailPanelSection title="Before and after">
                <ul className="m-0 flex list-none flex-col gap-2 p-0">
                  {event.changes.map((change, index) => (
                    <li
                      key={`${change.field ?? "status"}-${index}`}
                      className="text-ggc-body text-ggc-ink"
                    >
                      {changeLine(change)}
                    </li>
                  ))}
                </ul>
              </DetailPanelSection>
            );
          })()}

          {isTopBrandsSaved(event) ? <TopBrandsBits event={event} /> : null}
          {isBrandGroupingApplied(event) ? (
            <BrandGroupBits event={event} />
          ) : null}
          {isWithdrawalEvent(event) ? (
            <WithdrawalBits event={event} canViewSlip={canViewSlip} />
          ) : null}
          <OpenedRecordBits event={event} />

          {memberUserIdFromEvent(event) && !isWithdrawalEvent(event) ? (
            <DetailPanelSection title="Member">
              <div className="flex flex-col gap-1">
                <span className="text-ggc-caption text-ggc-ink-muted">
                  User ID
                </span>
                <IdCopy
                  id={memberUserIdFromEvent(event)!}
                  copyLabel={`Copy member User ID ${memberUserIdFromEvent(event)}`}
                  size="id-body"
                />
              </div>
            </DetailPanelSection>
          ) : null}
        </>
      ) : null}
    </DetailPanel>
  );
}
