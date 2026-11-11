"use client";

import { useState } from "react";

import {
  AFFILIATE_NETWORKS,
  affiliateNetworkName,
  resolveAffiliateNetworkIdForOffer,
} from "@/data/affiliateNetworks";
import { partnerPercentsFromCommissions } from "@/lib/autoCommissionFromPartner";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { offerToEditForm } from "@/lib/offerEditForm";
import { buildSuggestedAppDeeplink } from "@/lib/offerDeeplink";
import { NO_PARTNER_PERCENT_LINE } from "@/redesign/commission/commissionModel";
import type { Offer } from "@/types/api";

import FormField from "../../ui/FormField";
import KeyValueList, { type KeyValueItem } from "../../ui/KeyValueList";
import { ErrorLine, SectionHead } from "../parts";
import { linkBody, parseDomains, parseStoreCode } from "./fields";
import { patchOffer } from "./patchOffer";
import SectionActions, { type SectionEdit } from "./SectionActions";

function partnerName(offer: Offer): string {
  const id = resolveAffiliateNetworkIdForOffer(offer);
  if (id) return affiliateNetworkName(id);
  return offer.affiliate_partner?.trim() || "Partner";
}

function availabilityLabel(value: Offer["partner_availability"]): string {
  switch (value) {
    case "available":
      return "Available";
    case "unavailable":
      return "Unavailable";
    case "unknown":
      return "Unknown";
    case undefined:
      return "";
    default: {
      const unexpected: never = value;
      return unexpected;
    }
  }
}

/**
 * #5582: the partner's percents as the API's member-rate limit and Get best
 * rate read them (`partnerPercentsFromCommissions`, on the program's
 * network), each exactly as read. So the Max is the partner rate the Cashback
 * section's Auto box starts from and its limit is taken from: "Up to 12%" is
 * no percent, a range reads as its top, and on AccessTrade and Impact a value
 * without % is none. With rows on file and no percent among them, the row
 * says so, as the Commission page does, never a dash.
 */
function partnerRateText(offer: Offer): string {
  const rows = offer.commissions ?? [];
  if (rows.length === 0) return "—";
  const percents = partnerPercentsFromCommissions(rows, offer.source);
  if (percents.length === 0) return NO_PARTNER_PERCENT_LINE;
  const min = Math.min(...percents);
  const max = Math.max(...percents);
  return min === max ? `${max}%` : `Min ${min}% · Max ${max}%`;
}

/**
 * The GoGoCash app link: the stored `app_deeplink` (written on save and by
 * the Commission page), else the link the classic page suggests. Never
 * `commission_tracking`, which holds the tracking model (#5522).
 */
function appLink(offer: Offer, networkId: string, storeId: string): string {
  const stored = offer.app_deeplink?.trim();
  if (stored) return stored;
  return buildSuggestedAppDeeplink(
    offer,
    networkId,
    offer.commission_store,
    storeId,
  );
}

/**
 * Partner and tracking link. Feed rows stay read only. Save sends the same
 * fields as today's partner section on PATCH /admin/update-offer/:id.
 * ProgramPage remounts this section when Edit opens, so the draft starts
 * from the loaded offer.
 */
export default function PartnerLinkSection({
  offer,
  edit,
}: {
  offer: Offer;
  edit: SectionEdit;
}) {
  const seeded = offerToEditForm(offer);
  const networkId = seeded.affiliate_network_id || "involve_asia";
  const storeId = seeded.deeplink_store_id || "global";
  const [network, setNetwork] = useState(networkId);
  const [link, setLink] = useState(offer.tracking_link ?? "");
  const [store, setStore] = useState(storeId === "global" ? "" : storeId);
  const [lookup, setLookup] = useState(seeded.lookup_value);
  const [domains, setDomains] = useState(
    (offer.merchant_domains ?? []).join(", "),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    const domainResult = parseDomains(domains);
    if ("error" in domainResult) {
      setError(domainResult.error);
      return;
    }
    const storeResult = parseStoreCode(store);
    if ("error" in storeResult) {
      setError(storeResult.error);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await patchOffer(
        offer._id,
        linkBody({
          networkId: network,
          storeId: storeResult.store,
          trackingLink: link,
          domains: domainResult.domains,
          lookup,
        }),
      );
      edit.onSaved("Partner and tracking link saved.");
    } catch (failure) {
      setError(
        getApiErrorMessage(failure, "The tracking link could not be saved."),
      );
    } finally {
      setSaving(false);
    }
  };

  const name = partnerName(offer);
  const shownLink = appLink(offer, networkId, storeId);
  const special = Array.isArray(offer.special_commissions)
    ? offer.special_commissions.length
    : 0;
  const available = availabilityLabel(offer.partner_availability);
  const feed: KeyValueItem[] = [
    { label: "Partner", value: name },
    {
      label: "Offer ID",
      value: String(offer.offer_id),
      mono: true,
      copy: {
        text: String(offer.offer_id),
        label: `Copy offer ID ${offer.offer_id}`,
      },
    },
    {
      label: "Partner offer name",
      value: offer.offer_name || "—",
      copy: offer.offer_name
        ? { text: offer.offer_name, label: "Copy partner offer name" }
        : undefined,
    },
    {
      label: "Tracking model",
      // commission_tracking, as on the classic pages; tracking_type is only
      // ever "link" (#5522).
      value: offer.commission_tracking?.trim() || "—",
    },
    { label: "Partner rate", value: partnerRateText(offer) },
    { label: "Currency", value: offer.currency || "—" },
    { label: "Category", value: offer.categories || "—" },
    ...(available ? [{ label: "Availability", value: available }] : []),
    { label: "Country", value: offer.countries || "—" },
    ...(special
      ? [
          {
            label: "Special rates",
            value: `${special} ${special === 1 ? "tier" : "tiers"}`,
          },
        ]
      : []),
  ];

  return (
    <section
      aria-labelledby="program-link-title"
      className="flex flex-col gap-3"
    >
      <SectionHead
        id="program-link-title"
        title="Partner and tracking link"
        description={
          edit.open
            ? "Only the link members use can be changed. The rest comes from the partner's feed."
            : "The link members use, and what the partner's feed says about this program."
        }
        actions={
          <SectionActions
            title="Partner and tracking link"
            editing={edit.open}
            canEdit={edit.canEdit}
            blocked={edit.blocked}
            blockedReason={edit.blockedReason}
            saving={saving}
            onEdit={edit.onEdit}
            onCancel={edit.onClose}
            onSave={() => void save()}
          />
        }
      />
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      {edit.open ? (
        <div className="rounded-ggc-xl border-ggc-accent flex flex-col gap-4 border px-4 py-4">
          <FormField
            label="Partner"
            as="select"
            value={network}
            options={AFFILIATE_NETWORKS.map((row) => ({
              value: row.id,
              label: row.name,
            }))}
            onChange={(event) => setNetwork(event.target.value)}
          />
          <FormField
            label="Tracking link"
            mono
            value={link}
            onChange={(event) => setLink(event.target.value)}
            help="The partner's tracking link. A blank box keeps the saved link."
          />
          <FormField
            label="GoGoCash app link"
            mono
            readOnly
            value={shownLink}
            help="Made when you save."
          />
          <FormField
            label="Partner store code"
            mono
            value={store}
            onChange={(event) => setStore(event.target.value)}
            help="GoGoCash adds it to the app link. Empty uses the default store."
          />
          <FormField
            label="Lookup slug"
            mono
            value={lookup}
            onChange={(event) => setLookup(event.target.value)}
            help="Used in app open links."
          />
          <FormField
            label="Shop website domains"
            value={domains}
            onChange={(event) => setDomains(event.target.value)}
            help="Website names only, no links. Comma between them."
          />
        </div>
      ) : (
        <KeyValueList
          labelWidth={170}
          parts={[
            {
              title: "The link members use",
              items: [
                {
                  label: "Tracking link",
                  value: offer.tracking_link || "—",
                  mono: Boolean(offer.tracking_link),
                  copy: offer.tracking_link
                    ? {
                        text: offer.tracking_link,
                        label: "Copy tracking link",
                      }
                    : undefined,
                },
                {
                  label: "GoGoCash app link",
                  value: shownLink,
                  mono: true,
                  copy: { text: shownLink, label: "Copy app link" },
                },
                {
                  label: "Partner store code",
                  value: storeId === "global" ? "Default" : storeId,
                  mono: storeId !== "global",
                },
                {
                  label: "Lookup slug",
                  value: seeded.lookup_value || "—",
                  mono: Boolean(seeded.lookup_value),
                  copy: seeded.lookup_value
                    ? {
                        text: seeded.lookup_value,
                        label: `Copy lookup slug ${seeded.lookup_value}`,
                      }
                    : undefined,
                },
                {
                  label: "Shop website domains",
                  value: (offer.merchant_domains ?? []).join(", ") || "—",
                },
              ],
            },
            { title: `From ${name}'s feed`, items: feed },
          ]}
        />
      )}
    </section>
  );
}
