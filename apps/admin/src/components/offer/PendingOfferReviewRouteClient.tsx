"use client";

import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import Label from "@/components/form/Label";
import TextArea from "@/components/form/input/TextArea";
import { ControlButton } from "@/components/ui/control/Control";
import { Modal } from "@/components/ui/modal";
import { usePermissions } from "@/hooks/usePermissions";
import { apiClient } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { brandsListHref } from "@/lib/offerStatusFilter";
import { canFetchForCountrySet } from "@/lib/rbac/geoScope";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";
import { toPendingOfferRow, type PendingOfferRow } from "@/types/pendingOffer";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useCallback, useState } from "react";
import toast from "react-hot-toast";
import { PendingOfferReviewPage } from "./PendingOfferReviewContent";
import {
  CASHBACK_ALLOWED_APPROVE_REASON,
  cashbackAllowedAnswer,
} from "@/lib/cashbackAllowed";

/**
 * Review screen for one offer awaiting approval, backed by the real API.
 *
 * Previously this read a `sessionStorage` fixture and "approved" by deleting the
 * row from that fixture — the reject confirmation literally said "This cannot be
 * undone in the mock UI." Nothing reached Mongo, so an approval here never made
 * the offer visible in the customer app.
 *
 * Now: the list comes from `GET /offer/admin?status=pending_review`, and the
 * actions call `POST /admin/offer/:id/{approve,reject}`, which already existed and
 * were simply never wired up.
 *
 * #2263 — the three programmatic exits (approve, reject, close) return to the
 * awaiting-review queue rather than the whole catalogue. The offers ops-alert
 * names a batch of brands, so a deep link that only survives the first offer
 * reinstates the hand-search it exists to remove. The breadcrumbs are left
 * pointing at plain /brands: those are a navigation the operator chose, not one
 * handed to them by an email.
 *
 * After approve and reject the offer has left that queue by the time it renders,
 * so the confirmation is carried by the toast each mutation fires rather than by
 * the row still being there. Close fires no toast because nothing changed.
 */
export default function PendingOfferReviewRouteClient({
  offerId,
}: {
  offerId: string;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);
  const [rejectingOffer, setRejectingOffer] = useState<PendingOfferRow | null>(
    null,
  );
  const [rejectionReason, setRejectionReason] = useState("");
  // #3112: the reviewer's "Partner allows cashback" pick, kept per offer so a
  // pick never carries over to another row.
  const [cashbackPick, setCashbackPick] = useState<{
    id: string;
    value: boolean;
  } | null>(null);
  const { countrySet = "all", apiRole, can } = usePermissions();
  // POST /admin/offer/:id/approve and /reject need approver, or a custom role
  // with brands:manage (#2890 role check).
  const canDecide = meetsApiRoleFloor(apiRole, "approver", () =>
    can("brands:manage"),
  );
  const canFetch = canFetchForCountrySet(countrySet);
  const pendingOffersQueryKey = [
    "offers",
    "pending_review",
    countrySet,
  ] as const;

  const { data, isLoading, isError, error } = useQuery({
    queryKey: pendingOffersQueryKey,
    queryFn: () =>
      apiClient.getOffers({ status: "pending_review", limit: 200 }),
    enabled: canFetch,
    staleTime: 30_000,
  });

  const offer: PendingOfferRow | null = (() => {
    if (!data) return null;
    const rows = Array.isArray(data.data) ? data.data : [];
    const match = rows.find((row) => String(row._id) === offerId);
    return match ? toPendingOfferRow(match) : null;
  })();
  const cashbackAllowed =
    cashbackPick && cashbackPick.id === offerId
      ? cashbackPick.value
      : cashbackAllowedAnswer(offer?.cashback_allowed);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: pendingOffersQueryKey });
    void queryClient.invalidateQueries({
      queryKey: ["getOffersDetailData", offerId],
      refetchType: "all",
    });
    // The bell derives from the same pending_review rows, so it must re-read too.
    void queryClient.invalidateQueries({
      queryKey: ["admin", "notifications"],
    });
    // #2263 — and the Brands list, which is where every exit now lands.
    // `pendingOffersQueryKey` is ["offers","pending_review",…]; the list is
    // ["offers","list",…] (offersQueries.ts), so neither key above touches it.
    // `refetchType: "all"` rather than the default "active" because that list
    // is unmounted right now, and the app-wide default is
    // `refetchOnMount: false` (lib/query/queryClient.ts) — marking it stale
    // would leave the operator reading a cached "Awaiting review" table that
    // still lists the brand they just actioned, for up to the 30-minute gcTime.
    void queryClient.invalidateQueries({
      queryKey: ["offers", "list"],
      refetchType: "all",
    });
  };

  const approve = useMutation({
    mutationFn: ({ id, answer }: { id: string; answer: boolean }) =>
      apiClient.approveOffer(id, answer),
    onSuccess: (_result, { id }) => {
      const row = offer && offer._id === id ? offer : null;
      toast.success(
        <span>
          Approved “
          {row?.offer_name_display?.trim() || row?.offer_name || "offer"}”.
          Approval does not publish the brand.{" "}
          <Link
            href={`/brands/${encodeURIComponent(id)}`}
            className="underline"
          >
            Finish brand setup
          </Link>
        </span>,
        { duration: 8_000 },
      );
      invalidate();
      router.push(brandsListHref("pending_review"));
    },
    onError: (err) =>
      setActionError(getApiErrorMessage(err, "Could not approve this offer.")),
  });

  const reject = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      apiClient.rejectOffer(id, reason),
    onSuccess: (_result, { id }) => {
      const row = offer && offer._id === id ? offer : null;
      toast(
        `Rejected “${row?.offer_name_display?.trim() || row?.offer_name || "offer"}”.`,
        { icon: "⛔" },
      );
      setRejectingOffer(null);
      invalidate();
      router.push(brandsListHref("pending_review"));
    },
    onError: (err) =>
      setActionError(getApiErrorMessage(err, "Could not reject this offer.")),
  });

  const handleApprove = useCallback(
    (o: PendingOfferRow) => {
      if (!canDecide) return;
      if (approve.isPending || reject.isPending || rejectingOffer) return;
      // #3112: never send an unanswered programme for approval.
      if (cashbackAllowed === null) {
        setActionError(CASHBACK_ALLOWED_APPROVE_REASON);
        return;
      }
      setActionError(null);
      approve.mutate({ id: o._id, answer: cashbackAllowed });
    },
    [approve, reject.isPending, rejectingOffer, cashbackAllowed, canDecide],
  );

  const handleCashbackAllowedChange = useCallback(
    (value: boolean) => {
      setCashbackPick({ id: offerId, value });
      setActionError(null);
    },
    [offerId],
  );

  const handleReject = useCallback(
    (o: PendingOfferRow) => {
      if (!canDecide) return;
      if (approve.isPending || reject.isPending) return;
      setActionError(null);
      setRejectionReason("");
      setRejectingOffer(o);
    },
    [approve.isPending, reject.isPending, canDecide],
  );

  const handleClose = useCallback(() => {
    router.push(brandsListHref("pending_review"));
  }, [router]);

  if (isLoading) {
    return (
      <div className="space-y-6">
        <div className="h-8 w-64 animate-pulse rounded-lg bg-gray-100 dark:bg-white/[0.02]" />
        <div className="h-96 animate-pulse rounded-2xl bg-gray-100 dark:bg-white/[0.02]" />
      </div>
    );
  }

  if (isError) {
    return (
      <div className="space-y-6">
        <PageBreadcrumb
          pageTitle="Review pending brand"
          items={[
            { label: "Home", href: "/" },
            { label: "Brands Management", href: "/brands" },
            { label: "Brands", href: "/brands" },
            { label: "Unavailable" },
          ]}
        />
        <p
          role="alert"
          className="border-error-200 bg-error-50 text-error-800 dark:border-error-800 dark:bg-error-950/30 dark:text-error-200 rounded-2xl border p-4 text-sm"
        >
          {getApiErrorMessage(error, "Could not load pending brands.")}
        </p>
      </div>
    );
  }

  if (!offer) {
    return (
      <div className="space-y-6">
        <PageBreadcrumb
          pageTitle="Review pending brand"
          items={[
            { label: "Home", href: "/" },
            { label: "Brands Management", href: "/brands" },
            { label: "Brands", href: "/brands" },
            { label: "Not found" },
          ]}
        />
        <div className="rounded-2xl border border-dashed border-gray-200 bg-gray-50/80 p-8 text-center dark:border-gray-800 dark:bg-white/[0.02]">
          <p className="text-sm text-gray-700 dark:text-gray-300">
            This pending submission is no longer in the queue, or the link is
            invalid.
          </p>
          <button
            type="button"
            onClick={handleClose}
            className="bg-brand-500 hover:bg-brand-600 mt-4 rounded-lg px-4 py-2 text-sm font-medium text-white"
          >
            Back to Brands
          </button>
        </div>
      </div>
    );
  }

  const title = offer.offer_name_display?.trim() || offer.offer_name;

  return (
    <div className="space-y-6">
      <PageBreadcrumb
        pageTitle={title}
        items={[
          { label: "Home", href: "/" },
          { label: "Brands Management", href: "/brands" },
          { label: "Brands", href: "/brands" },
          { label: "Review" },
        ]}
      />
      {actionError && !rejectingOffer ? (
        <p
          role="alert"
          className="border-error-200 bg-error-50 text-error-800 dark:border-error-800 dark:bg-error-950/30 dark:text-error-200 rounded-2xl border p-4 text-sm"
        >
          {actionError}
        </p>
      ) : null}
      <PendingOfferReviewPage
        offer={offer}
        onClose={handleClose}
        onApprove={handleApprove}
        onReject={handleReject}
        busy={approve.isPending || reject.isPending || Boolean(rejectingOffer)}
        cashbackAllowed={cashbackAllowed}
        onCashbackAllowedChange={handleCashbackAllowedChange}
        canDecide={canDecide}
      />
      <Modal
        isOpen={Boolean(rejectingOffer)}
        onClose={() => {
          if (!reject.isPending) {
            setRejectingOffer(null);
            setActionError(null);
          }
        }}
        labelledBy="reject-brand-title"
        showCloseButton={false}
        className="max-w-md p-6"
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const reason = rejectionReason.trim();
            if (!rejectingOffer || !reason || reject.isPending) return;
            setActionError(null);
            reject.mutate({ id: rejectingOffer._id, reason });
          }}
        >
          <h3
            id="reject-brand-title"
            className="text-head-md font-semibold text-gray-900 dark:text-white"
          >
            Reject brand
          </h3>
          <p className="text-head-sm mt-2 mb-4 text-gray-600 dark:text-gray-400">
            Give a short reason for rejecting “{title}”. It will leave the
            review queue and stay hidden from customers.
          </p>
          <Label htmlFor="brand-rejection-reason">Rejection reason</Label>
          <TextArea
            id="brand-rejection-reason"
            value={rejectionReason}
            onChange={setRejectionReason}
            disabled={reject.isPending}
            rows={3}
          />
          {actionError ? (
            <p
              role="alert"
              className="text-head-sm mt-3 text-red-600 dark:text-red-500"
            >
              {actionError}
            </p>
          ) : null}
          <div className="mt-6 flex justify-end gap-3">
            <ControlButton
              role="secondary"
              disabled={reject.isPending}
              onClick={() => {
                setRejectingOffer(null);
                setActionError(null);
              }}
            >
              Cancel
            </ControlButton>
            <ControlButton
              role="danger"
              type="submit"
              disabled={reject.isPending || !rejectionReason.trim()}
            >
              {reject.isPending ? "Rejecting…" : "Reject brand"}
            </ControlButton>
          </div>
        </form>
      </Modal>
    </div>
  );
}
