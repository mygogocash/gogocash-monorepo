"use client";

import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import { usePermissions } from "@/hooks/usePermissions";
import { apiClient } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { canFetchForCountrySet } from "@/lib/rbac/geoScope";
import { toPendingOfferRow, type PendingOfferRow } from "@/types/pendingOffer";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import toast from "react-hot-toast";
import { PendingOfferReviewPage } from "./PendingOfferReviewContent";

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
 */
export default function PendingOfferReviewRouteClient({
  offerId,
}: {
  offerId: string;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);
  const { countrySet = "all" } = usePermissions();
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

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: pendingOffersQueryKey });
    // The bell derives from the same pending_review rows, so it must re-read too.
    void queryClient.invalidateQueries({
      queryKey: ["admin", "notifications"],
    });
  };

  const approve = useMutation({
    mutationFn: (id: string) => apiClient.approveOffer(id),
    onSuccess: (_result, id) => {
      const row = offer && offer._id === id ? offer : null;
      toast.success(
        `Approved “${row?.offer_name_display?.trim() || row?.offer_name || "offer"}”.`,
      );
      invalidate();
      router.push("/brands");
    },
    onError: (err) =>
      setActionError(getApiErrorMessage(err, "Could not approve this offer.")),
  });

  const reject = useMutation({
    mutationFn: (id: string) => apiClient.rejectOffer(id),
    onSuccess: (_result, id) => {
      const row = offer && offer._id === id ? offer : null;
      toast(
        `Rejected “${row?.offer_name_display?.trim() || row?.offer_name || "offer"}”.`,
        { icon: "⛔" },
      );
      invalidate();
      router.push("/brands");
    },
    onError: (err) =>
      setActionError(getApiErrorMessage(err, "Could not reject this offer.")),
  });

  const handleApprove = useCallback(
    (o: PendingOfferRow) => {
      setActionError(null);
      approve.mutate(o._id);
    },
    [approve],
  );

  const handleReject = useCallback(
    (o: PendingOfferRow) => {
      const title = o.offer_name_display?.trim() || o.offer_name;
      // Honest copy: this now writes to Mongo, so the warning is real.
      if (
        !confirm(
          `Reject “${title}”? The offer stays hidden from the customer app until someone approves it.`,
        )
      ) {
        return;
      }
      setActionError(null);
      reject.mutate(o._id);
    },
    [reject],
  );

  const handleClose = useCallback(() => {
    router.push("/brands");
  }, [router]);

  if (isLoading) {
    return (
      <div className="space-y-6">
        <div className="h-8 w-64 animate-pulse rounded-lg bg-gray-100 dark:bg-gray-800" />
        <div className="h-96 animate-pulse rounded-2xl bg-gray-100 dark:bg-gray-800" />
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
        <div className="rounded-2xl border border-dashed border-gray-200 bg-gray-50/80 p-8 text-center dark:border-gray-700 dark:bg-white/[0.02]">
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
      {actionError ? (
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
      />
    </div>
  );
}
