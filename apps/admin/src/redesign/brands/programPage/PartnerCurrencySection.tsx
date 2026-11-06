"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import {
  adminV2MaxCapCurrency,
  adminV2PartnerCurrencyAcceptPath,
  adminV2ProgramCapCurrency,
  adminV2PartnerCurrencyHeldOf,
  type AdminV2PartnerCurrencyAcceptBody,
} from "@gogocash/contracts";
import client from "@/lib/axios/client";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { formatMaxCap } from "@/lib/offerMaxCap";
import type { Offer } from "@/types/api";

import FormField from "../../ui/FormField";
import Notice from "../../ui/Notice";
import { ErrorLine, SectionHead } from "../parts";
import { parseMoney } from "./fields";
import SectionActions, { type SectionEdit } from "./SectionActions";

/** What a cap box takes: 0 turns the cap off, else an amount up to 2 decimals. */
const CAP_AGAIN_HELP = "A number up to 2 decimals. Type 0 to turn it off.";

/** A cap typed again: 0 is off; blank or anything else is null. */
function parseCapAgain(raw: string): number | null {
  const text = raw.trim();
  if (/^0+(?:\.0{1,2})?$/.test(text)) return 0;
  return parseMoney(text);
}

/** Review round 1, L1: no clear answer came back (no status, a timeout or a 5xx). */
export const ACCEPT_UNCLEAR =
  "No clear answer came back, so the partner currency may have been accepted. The program is being read again: check it before you try again.";

/** What the page focuses after an accept, as the section goes away. */
const AFTER_ACCEPT_FOCUS = "program-cashback-title";

function statusOf(failure: unknown): number | undefined {
  const value = failure as {
    status?: unknown;
    response?: { status?: unknown };
  } | null;
  const status = value?.status ?? value?.response?.status;
  return typeof status === "number" ? status : undefined;
}

function shownCode(code: string): string {
  return code || "no currency";
}

function isCap(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/**
 * #5438 slice 3 (founder decision C, 4 Nov 2026): a partner sync kept this
 * capped program out of the partner's new currency, because its caps were
 * typed in the old one. This section says so and, for a Super Admin, accepts
 * the new currency in one step: the admin types each cap again in the new
 * cap currency, and PATCH /admin/offer/:id/partner-currency saves the
 * currency and the caps together, so the program is never left without its
 * caps. Shown only while the program still holds that currency
 * (`adminV2PartnerCurrencyHeldOf`). Called from ProgramPage.
 */
export default function PartnerCurrencySection({
  offer,
  edit,
  readAt,
}: {
  offer: Offer;
  edit: SectionEdit;
  /**
   * When the program was last read (the query's `dataUpdatedAt`). Review
   * round 3, L3: an unclear answer keeps Accept off only until the program
   * read again lands.
   */
  readAt?: number;
}) {
  const held = adminV2PartnerCurrencyHeldOf(offer);
  const queryClient = useQueryClient();
  const [maxCap, setMaxCap] = useState("");
  const [upsizeCap, setUpsizeCap] = useState("");
  const [saving, setSaving] = useState(false);
  // Review round 1, L1: Save stays off after an answer that proves nothing,
  // until the program read again decides.
  const [unclear, setUnclear] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const unclearAt = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (unclear && readAt !== unclearAt.current) setUnclear(false);
  }, [readAt, unclear]);
  if (!held) return null;

  const partner = shownCode(held.currency);
  const kept = shownCode(held.kept);
  const oldCapCurrency = adminV2ProgramCapCurrency(offer);
  const newCapCurrency = adminV2MaxCapCurrency(held.currency);
  const hasMax = isCap(offer.max_cap);
  const hasUpsize = isCap(offer.upsize_max_cap);

  const readAgain = () =>
    queryClient.invalidateQueries({
      queryKey: ["getOffersDetailData", offer._id],
    });

  const save = async () => {
    if (saving || unclear) return;
    const body: AdminV2PartnerCurrencyAcceptBody = { currency: held.currency };
    if (hasMax) {
      const value = parseCapAgain(maxCap);
      if (value == null) {
        setError(`Max cap: ${CAP_AGAIN_HELP}`);
        return;
      }
      body.max_cap = value;
    }
    if (hasUpsize) {
      const value = parseCapAgain(upsizeCap);
      if (value == null) {
        setError(`Upsize Max cap: ${CAP_AGAIN_HELP}`);
        return;
      }
      body.upsize_max_cap = value;
    }
    setSaving(true);
    setError(null);
    try {
      await client.patch(adminV2PartnerCurrencyAcceptPath(offer._id), body);
      edit.onSaved(
        `${partner} accepted. The caps are in ${newCapCurrency} now.`,
      );
      // Review round 1, L2: the section goes once the program is read again,
      // so focus moves to the Cashback heading, never to the page body.
      window.setTimeout(() => {
        document.getElementById(AFTER_ACCEPT_FOCUS)?.focus();
      }, 0);
    } catch (failure) {
      const status = statusOf(failure);
      if (status === undefined || status === 408 || status >= 500) {
        unclearAt.current = readAt;
        setUnclear(true);
        setError(ACCEPT_UNCLEAR);
        void readAgain();
      } else {
        setError(
          getApiErrorMessage(
            failure,
            "The partner currency could not be accepted.",
          ),
        );
        // A 409 says the record moved on: read it again so the page shows
        // what the program holds now.
        if (status === 409) void readAgain();
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      className="flex flex-col gap-3"
      aria-labelledby="program-partner-currency-title"
    >
      <SectionHead
        id="program-partner-currency-title"
        title="Partner currency"
        description="A partner sync kept this program in its currency because it has a cap."
        actions={
          <SectionActions
            title="Partner currency"
            editing={edit.open}
            canEdit={edit.canEdit}
            blocked={edit.blocked}
            blockedReason={edit.blockedReason}
            saving={saving || unclear}
            saveLabel={`Accept ${partner}`}
            onEdit={edit.onEdit}
            onCancel={edit.onClose}
            onSave={() => void save()}
          />
        }
      />
      <Notice tone="rule">
        The partner now sends {partner}. This program stays in {kept}, and its
        caps are in {oldCapCurrency}, so a new purchase in {partner} is held for
        review. To accept {partner}, type the caps again in {newCapCurrency}.
      </Notice>
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      {edit.open ? (
        <div className="rounded-ggc-xl border-ggc-accent flex flex-col gap-4 border px-4 py-4">
          {hasMax ? (
            <FormField
              label={`Max cap (${newCapCurrency})`}
              value={maxCap}
              inputMode="decimal"
              onChange={(event) => setMaxCap(event.target.value)}
              help={`It was ${formatMaxCap(offer.max_cap, oldCapCurrency)}. ${CAP_AGAIN_HELP}`}
            />
          ) : null}
          {hasUpsize ? (
            <FormField
              label={`Upsize Max cap (${newCapCurrency})`}
              value={upsizeCap}
              inputMode="decimal"
              onChange={(event) => setUpsizeCap(event.target.value)}
              help={`It was ${formatMaxCap(offer.upsize_max_cap, oldCapCurrency)}. ${CAP_AGAIN_HELP}`}
            />
          ) : null}
          <p className="text-ggc-caption text-ggc-ink-muted m-0">
            {hasMax || hasUpsize
              ? `The currency and the caps are saved together. Purchases already held stay held.`
              : `This program has no cap now, so accepting changes only its currency. Purchases already held stay held.`}
          </p>
        </div>
      ) : null}
    </section>
  );
}
