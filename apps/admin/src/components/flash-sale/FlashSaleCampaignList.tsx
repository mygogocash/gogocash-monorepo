"use client";

import Badge from "@/components/ui/badge/Badge";
import { ControlButton } from "@/components/ui/control/Control";
import type { FlashSaleAdminCampaign } from "@gogocash/contracts";
import {
  flashSaleAdminStatus,
  formatMarketDateTime,
  sortFlashSaleCampaigns,
  type FlashSaleAdminStatus,
  type FlashSaleMarketClock,
} from "./flashSaleEditorModel";

const STATUS_BADGE: Record<
  FlashSaleAdminStatus,
  { label: string; color: "success" | "warning" | "light" | "dark" }
> = {
  live: { label: "Live", color: "success" },
  scheduled: { label: "Scheduled", color: "warning" },
  ended: { label: "Ended", color: "light" },
  disabled: { label: "Disabled", color: "dark" },
};

type Props = {
  campaigns: readonly FlashSaleAdminCampaign[];
  clock: FlashSaleMarketClock;
  nowMs: number;
  canManage: boolean;
  busy?: boolean;
  onEdit: (campaign: FlashSaleAdminCampaign) => void;
  onDelete: (campaign: FlashSaleAdminCampaign) => void;
};

/** One market's campaigns: live first, then scheduled, then the rest. */
export default function FlashSaleCampaignList({
  campaigns,
  clock,
  nowMs,
  canManage,
  busy = false,
  onEdit,
  onDelete,
}: Props) {
  return (
    <ul className="space-y-3">
      {sortFlashSaleCampaigns(campaigns, nowMs).map((campaign) => {
        const status = STATUS_BADGE[flashSaleAdminStatus(campaign, nowMs)];
        const itemCount = campaign.items.length;
        const titleId = `flash-sale-row-${campaign.id}`;
        return (
          <li
            key={campaign.id}
            aria-labelledby={titleId}
            className="flex flex-col gap-3 rounded-xl border border-gray-200 bg-gray-50 p-4 sm:flex-row sm:items-center sm:justify-between dark:border-gray-800 dark:bg-white/[0.02]"
          >
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  id={titleId}
                  className="text-head-sm truncate font-semibold text-gray-900 dark:text-white"
                >
                  {campaign.title}
                </span>
                <Badge size="sm" color={status.color}>
                  {status.label}
                </Badge>
              </div>
              <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
                <time dateTime={campaign.startsAt}>
                  {formatMarketDateTime(campaign.startsAt, clock)}
                </time>
                {" → "}
                <time dateTime={campaign.endsAt}>
                  {formatMarketDateTime(campaign.endsAt, clock)}
                </time>
                {` · ${clock.label}`}
              </p>
              <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
                {itemCount === 1 ? "1 item" : `${itemCount} items`}
                {campaign.subtitle ? ` · “${campaign.subtitle}”` : ""}
              </p>
            </div>
            {canManage ? (
              <div className="flex shrink-0 gap-2">
                <ControlButton
                  size="S"
                  role="secondary"
                  aria-label={`Edit ${campaign.title}`}
                  disabled={busy}
                  onClick={() => onEdit(campaign)}
                >
                  Edit
                </ControlButton>
                <ControlButton
                  size="S"
                  role="ghost"
                  aria-label={`Delete ${campaign.title}`}
                  disabled={busy}
                  onClick={() => onDelete(campaign)}
                >
                  Delete
                </ControlButton>
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
