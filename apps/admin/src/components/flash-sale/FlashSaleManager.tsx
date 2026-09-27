"use client";

import { useQuery } from "@tanstack/react-query";
import { usePathname, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import toast from "react-hot-toast";

import ConfirmDialog from "@/components/common/ConfirmDialog";
import CmsMarketScopeBar from "@/components/market/CmsMarketScopeBar";
import { ControlButton } from "@/components/ui/control/Control";
import { usePermissions } from "@/hooks/usePermissions";
import { devApiError } from "@/lib/devConsole";
import { deleteAdminFlashSale, fetchAdminFlashSales } from "@/lib/flashSaleApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { parseMarketFilter } from "@/lib/marketFilter";
import {
  FLASH_SALE_MAX_ITEMS,
  FLASH_SALE_MAX_WINDOW_HOURS,
  type FlashSaleAdminCampaign,
} from "@gogocash/contracts";
import FlashSaleCampaignEditor from "./FlashSaleCampaignEditor";
import FlashSaleCampaignList from "./FlashSaleCampaignList";
import { flashSaleMarketClock } from "./flashSaleEditorModel";
import { useNowMs } from "./useNowMs";

/** Which editor is open, pinned to the market it was opened in. */
type EditorState = {
  market: string;
  campaign: FlashSaleAdminCampaign | null;
};

const flashSaleAdminListQueryKey = (market: string) =>
  ["admin-flash-sales", market] as const;

/**
 * Banner › Flash Sale: the campaign list for one market and the editor.
 *
 * Reads and writes go to `/admin/flash-sales` (S14). In mock mode the mock API
 * has no such route, so the list shows the mock's error instead of an empty
 * list, and a write fails loudly instead of pretending to save.
 */
export default function FlashSaleManager() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const market = parseMarketFilter(searchParams.get("market")) ?? "TH";
  const clock = useMemo(() => flashSaleMarketClock(market), [market]);
  const permissions = usePermissions();
  const canManage = permissions.ready && permissions.can("banner:manage");

  const [editor, setEditor] = useState<EditorState | null>(null);
  const [pendingDelete, setPendingDelete] =
    useState<FlashSaleAdminCampaign | null>(null);
  const [deleting, setDeleting] = useState(false);

  const list = useQuery({
    queryKey: flashSaleAdminListQueryKey(market),
    queryFn: () => fetchAdminFlashSales(market),
    retry: false,
  });
  // Re-read the clock so a row flips from Scheduled to Live to Ended while
  // the page stays open.
  const nowMs = useNowMs(30_000);

  const openEditor = editor && editor.market === market ? editor : null;

  const handleDelete = async () => {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    try {
      await deleteAdminFlashSale(pendingDelete.id);
      toast.success("Flash sale deleted.");
      if (openEditor?.campaign?.id === pendingDelete.id) setEditor(null);
      setPendingDelete(null);
      await list.refetch();
    } catch (err: unknown) {
      devApiError("Flash sale delete failed:", err, "Delete failed");
      toast.error(
        getApiErrorMessage(
          err,
          "Couldn't delete the flash sale. Please try again, or contact an administrator if it continues.",
        ),
      );
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
        <h4 className="text-head-md font-semibold text-gray-900 dark:text-white">
          Flash Sale
        </h4>
        <p className="text-head-md-desc mt-2 text-gray-600 dark:text-gray-400">
          A time-boxed showcase of existing coupons and brands on v2 Home: a bar
          pinned above the tab bar that opens the Flash Sale page. Each market
          runs at most one enabled campaign at a time, for up to{" "}
          {FLASH_SALE_MAX_WINDOW_HOURS} hours with up to {FLASH_SALE_MAX_ITEMS}{" "}
          items. Members see each item&rsquo;s real value and a real countdown —
          no boosted rates or invented prices.
        </p>
        <p className="text-head-sm-desc mt-2 text-gray-600 dark:text-gray-400">
          Times on this page are in {clock.label}.
        </p>
        {!canManage ? (
          <p className="text-head-sm-desc mt-3 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-gray-600 dark:border-gray-800 dark:bg-white/[0.02] dark:text-gray-400">
            View only. Changing flash sales needs the banner:manage permission.
          </p>
        ) : null}
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <CmsMarketScopeBar
            pathname={pathname ?? "/banner/flash-sale"}
            search={searchParams.toString()}
            market={market}
          />
          <ControlButton
            disabled={!canManage || openEditor !== null}
            onClick={() => setEditor({ market, campaign: null })}
          >
            New flash sale
          </ControlButton>
        </div>
      </div>

      {openEditor ? (
        <FlashSaleCampaignEditor
          key={`${market}:${openEditor.campaign?.id ?? "new"}`}
          market={market}
          clock={clock}
          campaign={openEditor.campaign}
          onCancel={() => setEditor(null)}
          onSaved={() => {
            setEditor(null);
            void list.refetch();
          }}
        />
      ) : null}

      <div className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
        <h4 className="text-head-md mb-4 font-semibold text-gray-900 dark:text-white">
          Campaigns in {market}
        </h4>
        {list.isPending ? (
          <p className="text-head-md-desc text-gray-600 dark:text-gray-400">
            Loading flash sales…
          </p>
        ) : list.isError ? (
          <div>
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 dark:border-red-900/50 dark:bg-red-950/30"
            >
              <p className="text-head-sm font-medium text-red-800 dark:text-red-300">
                Couldn&rsquo;t load flash sales
              </p>
              <p className="text-head-sm-desc mt-1 text-red-700 dark:text-red-300">
                {getApiErrorMessage(
                  list.error,
                  "Refresh to try again, or contact an administrator if it continues.",
                )}
              </p>
            </div>
            <ControlButton
              role="secondary"
              size="S"
              className="mt-3"
              onClick={() => void list.refetch()}
            >
              Try again
            </ControlButton>
          </div>
        ) : list.data.length === 0 ? (
          <p className="text-head-md-desc text-gray-600 dark:text-gray-400">
            No flash sales for {market} yet.
          </p>
        ) : (
          <FlashSaleCampaignList
            campaigns={list.data}
            clock={clock}
            nowMs={nowMs}
            canManage={canManage}
            busy={deleting}
            onEdit={(campaign) => setEditor({ market, campaign })}
            onDelete={setPendingDelete}
          />
        )}
      </div>

      <ConfirmDialog
        isOpen={pendingDelete !== null}
        title={`Delete “${pendingDelete?.title ?? ""}”?`}
        description="Members stop seeing it on the next refetch. This cannot be undone."
        confirmLabel="Delete"
        tone="danger"
        busy={deleting}
        onConfirm={() => void handleDelete()}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
