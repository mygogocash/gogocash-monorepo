"use client";

import Link from "next/link";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";

import TrackingHopBadge from "@/components/offer/TrackingHopBadge";
import { usePermissions } from "@/hooks/usePermissions";
import {
  postTrackingLivenessProbe,
  postTrackingLivenessUnhide,
} from "@/lib/api/adminModulesApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { InvolveTrackingHopClass, Offer } from "@/types/api";

export default function TrackingLivenessPanel({ offer }: { offer: Offer }) {
  const queryClient = useQueryClient();
  const { role } = usePermissions();
  const canMutate = role === "admin" || role === "super_admin";
  const hopClass = (offer.tracking_hop_class ??
    "never_probed") as InvolveTrackingHopClass;

  const probe = useMutation({
    mutationFn: () => postTrackingLivenessProbe(offer._id),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["getOffersDetailData", offer._id],
      });
      toast.success("Hop probed");
    },
    onError: (err) => toast.error(getApiErrorMessage(err)),
  });
  const unhide = useMutation({
    mutationFn: () => postTrackingLivenessUnhide(offer._id),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["getOffersDetailData", offer._id],
      });
      toast.success("Shop unhidden");
    },
    onError: (err) => toast.error(getApiErrorMessage(err)),
  });

  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-white/[0.02]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-gray-900 dark:text-white">
            Tracking liveness
          </h2>
          <div className="mt-2">
            <TrackingHopBadge hopClass={hopClass} offerId={offer.offer_id} />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {canMutate ? (
            <button
              type="button"
              className="bg-brand-500 rounded-lg px-3 py-1.5 text-sm font-medium text-white"
              onClick={() => probe.mutate()}
              disabled={probe.isPending}
            >
              Probe
            </button>
          ) : null}
          {canMutate && offer.partner_availability === "unavailable" ? (
            <button
              type="button"
              className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm dark:border-gray-600"
              onClick={() => unhide.mutate()}
              disabled={unhide.isPending}
            >
              Unhide
            </button>
          ) : null}
          <Link
            href={`/brands/tracking-liveness?search=${encodeURIComponent(String(offer.offer_id))}`}
            className="rounded-lg px-3 py-1.5 text-sm text-sky-700 dark:text-sky-300"
          >
            Open tracking liveness
          </Link>
        </div>
      </div>
    </div>
  );
}
