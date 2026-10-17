"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";

import Button from "@/components/ui/button/Button";
import { apiClient } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { usePermissions } from "@/hooks/usePermissions";

const COUNTRIES = [
  "Thailand",
  "Indonesia",
  "Vietnam",
  "Philippines",
  "Laos",
  "Malaysia",
  "Singapore",
] as const;

const PARTNERS = [
  { value: "impact", label: "Impact" },
  { value: "involve", label: "Involve Asia" },
  { value: "optimise", label: "Optimise" },
  { value: "accesstrade", label: "Accesstrade" },
] as const;

type PartnerValue = (typeof PARTNERS)[number]["value"];

type Props = {
  brandId: string;
  defaultCountry?: string;
};

/**
 * Attach a pasted affiliate tracking URL to an existing Brand parent without
 * creating a second Brand. Impact paste creates `source: impact`; other
 * partners stay `manual` with a display network id (same as create-brand).
 */
export default function AttachTrackingUrlPanel({
  brandId,
  defaultCountry,
}: Props) {
  const router = useRouter();
  const { apiRole } = usePermissions();
  const canAttach = apiRole === "superadmin" || apiRole === "super_admin";
  const [partner, setPartner] = useState<PartnerValue>("impact");
  const [trackingLink, setTrackingLink] = useState("");
  const [country, setCountry] = useState<(typeof COUNTRIES)[number]>(
    () =>
      (COUNTRIES.find((c) => c === defaultCountry) as
        (typeof COUNTRIES)[number] | undefined) ?? "Thailand",
  );
  const [priority, setPriority] = useState("100");
  const [submitting, setSubmitting] = useState(false);

  if (!canAttach) {
    return (
      <p className="text-head-sm rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-orange-800 dark:border-amber-900/60 dark:bg-amber-950/20 dark:text-amber-600">
        A Super Admin attaches tracking links and country routes.
      </p>
    );
  }

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const url = trackingLink.trim();
    if (!url) {
      toast.error("Paste an affiliate tracking URL.");
      return;
    }
    const parsedPriority = Number(priority);
    if (!Number.isInteger(parsedPriority) || parsedPriority < 0) {
      toast.error("Route priority must be a whole number of 0 or greater.");
      return;
    }
    setSubmitting(true);
    try {
      const pasteSource = partner === "impact" ? "impact" : "manual";
      const attached = await apiClient.attachAffiliateIntegration(brandId, {
        source: pasteSource,
        sync_mode: "manual",
        tracking_link: url,
        affiliate_network_id: partner === "involve" ? "involve_asia" : partner,
        countries: [country],
        priority: parsedPriority,
        route_enabled: true,
      });
      toast.success(
        "Tracking link attached. The new offer stays hidden until you set it Live.",
      );
      const offerId =
        attached && typeof (attached as { _id?: unknown })._id === "string"
          ? (attached as { _id: string })._id
          : null;
      if (offerId) {
        router.push(`/brands/${offerId}`);
      } else {
        router.refresh();
      }
    } catch (error) {
      toast.error(
        getApiErrorMessage(error, "Could not attach the tracking URL."),
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={submit}
      className="space-y-4 rounded-2xl border border-gray-200 bg-white p-5 dark:border-gray-800 dark:bg-white/[0.03]"
    >
      <div>
        <h2 className="text-head-md font-semibold text-gray-900 dark:text-white">
          Attach tracking URL
        </h2>
        <p className="text-head-md-desc mt-1 text-gray-600 dark:text-gray-400">
          Creates an offer and country route on this Brand. New offers default
          to not Live / pending review.
        </p>
      </div>

      <label className="text-head-sm block font-medium text-gray-800 dark:text-gray-300">
        Partner
        <select
          value={partner}
          onChange={(event) => setPartner(event.target.value as PartnerValue)}
          className="text-head-sm mt-1.5 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
        >
          {PARTNERS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>

      <label className="text-head-sm block font-medium text-gray-800 dark:text-gray-300">
        Tracking URL
        <input
          type="url"
          value={trackingLink}
          onChange={(event) => setTrackingLink(event.target.value)}
          className="text-head-sm mt-1.5 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
          placeholder={
            partner === "impact"
              ? "https://….pxf.io/c/6999675/…/campaignId"
              : "https://…"
          }
        />
      </label>

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="text-head-sm block font-medium text-gray-800 dark:text-gray-300">
          Country route
          <select
            value={country}
            onChange={(event) =>
              setCountry(event.target.value as (typeof COUNTRIES)[number])
            }
            className="text-head-sm mt-1.5 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
          >
            {COUNTRIES.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
        <label className="text-head-sm block font-medium text-gray-800 dark:text-gray-300">
          Route priority
          <input
            type="number"
            min={0}
            step={1}
            value={priority}
            onChange={(event) => setPriority(event.target.value)}
            className="text-head-sm mt-1.5 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
          />
        </label>
      </div>

      <Button type="submit" disabled={submitting}>
        {submitting ? "Attaching…" : "Attach tracking URL"}
      </Button>
    </form>
  );
}
