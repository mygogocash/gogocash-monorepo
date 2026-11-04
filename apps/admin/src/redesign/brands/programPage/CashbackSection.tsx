"use client";

import {
  adminV2ProgramFeeModeOf,
  type AdminV2ProgramFeeMode,
} from "@gogocash/contracts";
import { useId, useState } from "react";

import { formatDate } from "@/lib/dateFormat";
import {
  applyPlatformFee,
  formatPercentAmount,
  reversePlatformFee,
} from "@/lib/commissionFee";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { memberCashbackRate } from "@/lib/memberCashbackRate";
import { singlePartnerPercent } from "@/lib/offerDeeplink";
import { offerToEditForm } from "@/lib/offerEditForm";
import { maxCapCurrency } from "@/lib/offerMaxCap";
import {
  cashMemberAmountHint,
  cashMemberAmountLabel,
} from "@/lib/productTypeCommission";
import {
  highestCashbackPercent,
  productTypeDraftToEntry,
  type ProductTypeDraft,
} from "@/lib/productTypeDraft";
import { isUpsizeActiveNow } from "@/lib/upsizeStatus";
import type {
  Offer,
  OfferProductTypeEntry,
  OfferRequestForm,
} from "@/types/api";

import { formatMoney } from "../../format";
import Button from "../../ui/Button";
import FormField from "../../ui/FormField";
import KeyValueList from "../../ui/KeyValueList";
import StatusPill from "../../ui/StatusPill";
import { ErrorLine, SectionHead } from "../parts";
import {
  cashbackBody,
  memberNet,
  parseClock,
  parseDisplayDate,
  parseMoney,
  parseRate,
  upsizeBody,
} from "./fields";
import { patchOffer } from "./patchOffer";
import SectionActions, {
  SECTION_BLOCKED,
  type SectionEdit,
} from "./SectionActions";

const RATE_HELP = "Above 0, up to 100, up to 2 decimals.";
const MONEY_HELP = "A number above 0, up to 2 decimals.";
const PARTNER_RATE_NEEDED = "Type the partner rate. Auto takes the fee off it.";

type FeeMode = AdminV2ProgramFeeMode;

type CashDraft = {
  /**
   * #5512: the GoGoCash fee this draft shows and saves its rates with, the
   * Fee Structure fee when Edit opened (ProgramPage opens Cashback only once
   * Fee Structure has answered). Kept for the whole draft, so a rate worked
   * back through one fee is never worked forward through another: a stored
   * 2.94 shown as 4.2 at the 30% fallback saved 3.99 at a 5% fee with
   * nothing typed.
   */
  fee: number;
  /** #5512: `fee` is the 30% fallback; Fee Structure had no usable fee. */
  feeIsFallback: boolean;
  allTypes: boolean;
  feeMode: FeeMode;
  /**
   * #5466: the mode the draft opened on. A save sends `fee_mode` only when
   * the draft differs from it, never because the program was read again
   * under an open draft.
   */
  openedFeeMode: FeeMode;
  rateText: string;
  /** #5466: the partner rate the box holds in Auto, kept while in Manual. */
  autoText: string;
  /** #5466: the member rate the box held in Manual, kept while in Auto. */
  manualText: string;
  maxCap: string;
  lines: OfferProductTypeEntry[];
  /**
   * #5512: the product types whose rate is a member rate typed in Manual,
   * by identity: every stored one of a draft that opened on Manual, and each
   * one added in Manual. No partner rate stands behind them, so a save in
   * Auto holds them to the member-rate limit (`autoRateRefusal`).
   */
  typedInManual: readonly OfferProductTypeEntry[];
  insert: "type" | "tag";
  newName: string;
  newDesc: string;
  newPay: "cashback" | "cash";
  newVal: string;
};

type UpDraft = {
  on: boolean;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  rate: string;
  maxCap: string;
  pick: string;
  lineRate: string;
  lines: OfferProductTypeEntry[];
};

function showDate(value: string | null | undefined): string {
  if (!value) return "";
  const shown = formatDate(value, "");
  return shown;
}

function percentText(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value) || value <= 0) return "—";
  return `${formatPercentAmount(value)}%`;
}

function hasUpsize(form: OfferRequestForm): boolean {
  return Boolean(
    form.upsize_start_date ||
    form.upsize_end_date ||
    form.upsize_special_commission != null ||
    form.upsize_max_cap != null ||
    (form.upsize_product_types?.length ?? 0) > 0,
  );
}

/**
 * #5466: a stored member rate as the rate box shows it in each GoGoCash fee
 * mode. Manual shows it as the admin typed it (members get exactly that);
 * Auto shows the partner rate it came from, so saving the box unchanged
 * keeps the member rate. Empty when there is none.
 */
function rateTextFor(
  mode: FeeMode,
  net: number | null | undefined,
  feePercent: number,
): string {
  if (net == null || !(net > 0)) return "";
  return formatPercentAmount(
    mode === "manual" ? net : reversePlatformFee(net, feePercent),
  );
}

/**
 * `partnerText` is the partner's own percent (or empty), the Auto box of a
 * draft that opens on Manual. `fee` is the Fee Structure fee as Edit opens;
 * the draft keeps it (#5512).
 */
function cashDraft(
  form: OfferRequestForm,
  feeMode: FeeMode,
  fee: { percent: number; isFallback: boolean },
  partnerText: string,
): CashDraft {
  const rateText = rateTextFor(feeMode, form.commission_store, fee.percent);
  const lines = (form.product_types ?? []).map((row) => ({ ...row }));
  return {
    fee: fee.percent,
    feeIsFallback: fee.isFallback,
    allTypes: form.all_product_types,
    feeMode,
    openedFeeMode: feeMode,
    rateText,
    autoText: feeMode === "auto" ? rateText : partnerText,
    manualText: feeMode === "manual" ? rateText : "",
    maxCap:
      form.max_cap != null && form.max_cap > 0 ? String(form.max_cap) : "",
    lines,
    typedInManual: feeMode === "manual" ? [...lines] : [],
    insert: "type",
    newName: "",
    newDesc: "",
    newPay: "cashback",
    newVal: "",
  };
}

/**
 * #5466: the draft after the admin switches the GoGoCash fee mode. The box
 * keeps its number's meaning:
 * - Auto starts from a partner rate, never from a member rate worked back
 *   through the fee (a rate the partner may not pay): the one the box last
 *   held in Auto. A draft that opened on Manual has the partner's own
 *   percent there, or nothing, and the save then asks for one.
 * - Manual starts from the member rate the box last held in Manual, unless
 *   the admin typed a partner rate in Auto since: then from what members
 *   get from it, the fee taken off. With neither, the stored member rate.
 * Every rate is worked out with the draft's own fee (#5512), the one the
 * box was shown with, so a stored rate comes back as itself.
 */
function withFeeMode(
  prev: CashDraft,
  feeMode: FeeMode,
  storedNet: number | null | undefined,
): CashDraft {
  if (feeMode === prev.feeMode) return prev;
  if (feeMode === "auto") {
    return {
      ...prev,
      feeMode,
      manualText: prev.rateText,
      rateText: prev.autoText,
    };
  }
  const typedPartner = prev.rateText !== prev.autoText;
  const members = memberNet("auto", prev.rateText, prev.fee);
  let rateText: string;
  if (!typedPartner && prev.manualText) rateText = prev.manualText;
  else if (members != null) rateText = formatPercentAmount(members);
  else rateText = rateTextFor("manual", storedNet, prev.fee) || prev.rateText;
  return { ...prev, feeMode, autoText: prev.rateText, rateText };
}

/** A product type's percent as a number; NaN when it is not one. */
function linePercent(row: OfferProductTypeEntry): number {
  return Number(row.commission_info.replace(/%/g, "").trim());
}

/**
 * #5512: why a Product types save in Auto is refused, or null. In Auto a
 * member rate is partner x (1 - fee). A product type's rate typed in Manual
 * has no partner rate behind it, so in Auto it is kept only up to the
 * member-rate limit: the partner's one percent with the draft's fee taken
 * off, cut, never rounded (#3106, `applyPlatformFee`). One that is not a
 * number is refused too. With no one partner percent there is no limit to
 * hold such a rate to, so it is refused as well: the admin adds it again in
 * Auto from its partner rate, or keeps Manual. A product type added in
 * Auto came from the partner rate typed for it, as the All product types
 * box does.
 *
 * #5512 review round 1: the GoGoCash rate too. With no cashback % product
 * type, the save keeps the stored member rate (`storedRate`, `saveCash`),
 * and members are shown it (`memberCashbackRate`). A draft that opened on
 * Manual stored it as typed, so it is held like a product type typed in
 * Manual. A draft that opened on Auto stored it from a partner rate.
 */
function autoRateRefusal(
  draft: CashDraft,
  commissions: unknown[],
  storedRate: number | null | undefined,
): string | null {
  const typed = draft.lines.filter(
    (row) =>
      draft.typedInManual.includes(row) &&
      !row.is_tagline &&
      row.pay_in !== "cash" &&
      row.commission_info.trim() !== "",
  );
  const keptRate =
    draft.openedFeeMode === "manual" &&
    highestCashbackPercent(draft.lines) == null &&
    storedRate != null &&
    storedRate > 0
      ? storedRate
      : null;
  if (typed.length === 0 && keptRate == null) return null;
  const fix =
    "Remove each one and add it again with its partner rate, or keep Manual.";
  const keptFix = "Add a product type with its partner rate, or keep Manual.";
  const kept =
    keptRate == null
      ? ""
      : `the GoGoCash rate, ${formatPercentAmount(keptRate)}%`;
  const partner = singlePartnerPercent(commissions);
  if (partner == null) {
    const lead =
      "In Auto, members get the partner's rate after the fee, and the partner has no single rate.";
    return typed.length > 0
      ? `${lead} Typed in Manual: ${typed.map((row) => row.name).join(", ")}. ${fix}`
      : `${lead} Typed in Manual: ${kept}. ${keptFix}`;
  }
  const limit = applyPlatformFee(partner, draft.fee);
  const lead = `In Auto, members get at most ${formatPercentAmount(limit)}%: the partner's ${formatPercentAmount(partner)}% after the ${draft.fee}% fee.`;
  const above = typed.filter((row) => !(linePercent(row) <= limit));
  if (above.length > 0) {
    return `${lead} Above it: ${above.map((row) => row.name).join(", ")}. ${fix}`;
  }
  if (keptRate != null && !(keptRate <= limit)) {
    return `${lead} Above it: ${kept}, typed in Manual. ${keptFix}`;
  }
  return null;
}

function upsizeDraft(form: OfferRequestForm): UpDraft {
  return {
    on: hasUpsize(form),
    startDate: showDate(form.upsize_start_date),
    startTime: form.upsize_start_time ?? "",
    endDate: showDate(form.upsize_end_date),
    endTime: form.upsize_end_time ?? "",
    rate:
      form.upsize_special_commission != null
        ? String(form.upsize_special_commission)
        : "",
    maxCap: form.upsize_max_cap != null ? String(form.upsize_max_cap) : "",
    pick: "",
    lineRate: "",
    lines: (form.upsize_product_types ?? []).map((row) => ({ ...row })),
  };
}

function lineNet(row: OfferProductTypeEntry): string {
  if (row.is_tagline) return "";
  if (row.pay_in === "cash") {
    return row.amount != null
      ? formatMoney(row.amount, row.currency || "THB")
      : "—";
  }
  const text = row.commission_info?.replace(/%/g, "").trim();
  return text ? `${text}%` : "—";
}

/**
 * Cashback, with the upsize event in the same section. One of the two is
 * open at a time. Both save through PATCH /admin/update-offer/:id.
 * Called from ProgramPage.
 */
export default function CashbackSection({
  offer,
  feePercent,
  feeIsFallback,
  edit,
  upsizeOpen,
  onEditUpsize,
}: {
  offer: Offer;
  /**
   * Fee Structure's fee. The read view follows it; the Cashback draft takes
   * it (and `feeIsFallback`) as Edit opens and keeps it (#5512).
   */
  feePercent: number;
  feeIsFallback: boolean;
  edit: SectionEdit;
  upsizeOpen: boolean;
  onEditUpsize: () => void;
}) {
  const form = offerToEditForm(offer);
  const currency = offer.currency || "THB";
  // #2849, #4365: both caps are in the currency the payout counts them in,
  // THB on a THB (or blank) program and USD on any other, never the raw
  // program currency. The upsize save sends it with the cap for the API check.
  const capCurrency = maxCapCurrency(offer.currency);
  // #5466: the program's stored GoGoCash fee mode; a program that never
  // saved one is Auto. The section opens on it.
  const storedFeeMode = adminV2ProgramFeeModeOf(offer);
  const [cash, setCash] = useState(() => {
    const partner = singlePartnerPercent(offer.commissions ?? []);
    return cashDraft(
      form,
      storedFeeMode,
      { percent: feePercent, isFallback: feeIsFallback },
      partner != null ? formatPercentAmount(partner) : "",
    );
  });
  // #5512: what a blocked Edit and Plan an upsize event both point at.
  const blockedReasonId = useId();
  const [up, setUp] = useState(() => upsizeDraft(form));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Captured when this section mounts. ProgramPage remounts it after a save.
  const [now] = useState(() => Date.now());
  const editing = edit.open || upsizeOpen;
  const members = memberCashbackRate({
    commission_store: offer.commission_store,
    product_type: offer.product_types ?? offer.product_type,
  });
  const rows = form.product_types ?? [];
  const topRate = highestCashbackPercent(rows);
  const topLine =
    topRate == null
      ? null
      : rows.find(
          (row) =>
            !row.is_tagline &&
            row.pay_in !== "cash" &&
            Number(row.commission_info.replace(/%/g, "")) === topRate,
        );

  const saveCash = async () => {
    // #5466: leaving Manual with no partner rate would keep the Manual
    // member rate under Auto, where it can sit above partner x (1 - fee).
    if (
      cash.allTypes &&
      cash.feeMode === "auto" &&
      cash.openedFeeMode === "manual" &&
      !cash.rateText.trim()
    ) {
      setError(PARTNER_RATE_NEEDED);
      return;
    }
    // #5512: the same in Product types mode, for each rate typed in Manual,
    // and for the stored member rate the save below keeps when no cashback %
    // product type sets it.
    const refusal =
      !cash.allTypes && cash.feeMode === "auto"
        ? autoRateRefusal(cash, offer.commissions ?? [], form.commission_store)
        : null;
    if (refusal) {
      setError(refusal);
      return;
    }
    let commission = form.commission_store;
    if (cash.allTypes && cash.rateText.trim()) {
      const net = memberNet(cash.feeMode, cash.rateText, cash.fee);
      if (net == null) {
        setError(RATE_HELP);
        return;
      }
      commission = net;
    }
    if (!cash.allTypes) {
      const highest = highestCashbackPercent(cash.lines);
      if (highest != null) commission = highest;
    }
    let maxCap = form.max_cap;
    if (cash.maxCap.trim()) {
      const parsed = parseMoney(cash.maxCap);
      if (parsed == null) {
        setError(MONEY_HELP);
        return;
      }
      maxCap = parsed;
    }
    setSaving(true);
    setError(null);
    try {
      await patchOffer(
        offer._id,
        cashbackBody({
          commissionStore: commission,
          maxCap,
          allProductTypes: cash.allTypes,
          productTypes: cash.lines,
          competitorRates: form.competitor_rates,
          // #5466: sent only when the admin changed it from the mode the
          // draft opened on, so a save that leaves the mode records no false
          // change in the brand history, even if the program was read again
          // while the draft was open.
          feeMode:
            cash.feeMode !== cash.openedFeeMode ? cash.feeMode : undefined,
        }),
      );
      edit.onSaved("Cashback saved.");
    } catch (failure) {
      setError(getApiErrorMessage(failure, "Cashback could not be saved."));
    } finally {
      setSaving(false);
    }
  };

  const addLine = () => {
    const name = cash.newName.trim();
    if (!name) {
      setError("Type a name.");
      return;
    }
    if (cash.insert === "tag") {
      setCash((prev) => ({
        ...prev,
        newName: "",
        lines: [
          ...prev.lines,
          {
            name,
            pay_in: "cashback",
            commission_info: "",
            is_tagline: true,
            description: "",
          },
        ],
      }));
      setError(null);
      return;
    }
    const draft: ProductTypeDraft = {
      name,
      description: cash.newDesc.trim(),
      pay_in: cash.newPay,
      commission_raw: cash.newVal,
      amount: cash.newVal,
      currency,
      deeplink: "",
    };
    if (cash.newPay === "cashback") {
      const net = memberNet(cash.feeMode, cash.newVal, cash.fee);
      if (net == null) {
        setError(RATE_HELP);
        return;
      }
      draft.commission_raw = cash.newVal.trim();
    } else if (parseMoney(cash.newVal) == null) {
      setError(MONEY_HELP);
      return;
    }
    const entry = productTypeDraftToEntry(draft, cash.fee);
    // #5512: a member rate typed in Manual, held to the limit in Auto.
    const typedInManual =
      cash.feeMode === "manual" && cash.newPay === "cashback";
    if (typedInManual) {
      const net = memberNet("manual", cash.newVal, cash.fee);
      if (net != null) entry.commission_info = String(net);
    }
    setCash((prev) => ({
      ...prev,
      newName: "",
      newDesc: "",
      newVal: "",
      lines: [...prev.lines, entry],
      typedInManual: typedInManual
        ? [...prev.typedInManual, entry]
        : prev.typedInManual,
    }));
    setError(null);
  };

  const saveUpsize = async () => {
    if (!up.on) {
      setSaving(true);
      setError(null);
      try {
        await patchOffer(
          offer._id,
          upsizeBody(
            {
              upsize_start_date: "",
              upsize_end_date: "",
              upsize_start_time: "",
              upsize_end_time: "",
              upsize_all_product_types: form.all_product_types,
              upsize_special_commission: null,
              upsize_max_cap: null,
              upsize_product_types: [],
            },
            capCurrency,
          ),
        );
        edit.onSaved("Upsize event removed.");
      } catch (failure) {
        setError(
          getApiErrorMessage(failure, "The upsize event could not be saved."),
        );
      } finally {
        setSaving(false);
      }
      return;
    }
    const start = parseDisplayDate(up.startDate);
    const end = parseDisplayDate(up.endDate);
    const startTime = parseClock(up.startTime);
    const endTime = parseClock(up.endTime);
    if (!start || !end || !startTime || !endTime) {
      setError("Start and end use dd/mm/yyyy and 24-hour hh:mm.");
      return;
    }
    if (
      !(Date.parse(`${end}T${endTime}`) > Date.parse(`${start}T${startTime}`))
    ) {
      setError("The end is after the start.");
      return;
    }
    let special = form.upsize_special_commission;
    let lines = up.lines;
    if (form.all_product_types) {
      const net = parseRate(up.rate);
      const base = form.commission_store ?? 0;
      if (net == null || net <= base) {
        setError(
          `Higher than the GoGoCash rate, ${percentText(base)}. ${RATE_HELP}`,
        );
        return;
      }
      special = net;
      lines = [];
    } else if (lines.length === 0) {
      setError("Add a product type to the upsize event.");
      return;
    }
    let maxCap: number | null = null;
    if (up.maxCap.trim()) {
      const parsed = parseMoney(up.maxCap);
      if (parsed == null) {
        setError(MONEY_HELP);
        return;
      }
      maxCap = parsed;
    }
    setSaving(true);
    setError(null);
    try {
      await patchOffer(
        offer._id,
        upsizeBody(
          {
            upsize_start_date: start,
            upsize_end_date: end,
            upsize_start_time: startTime,
            upsize_end_time: endTime,
            upsize_all_product_types: form.all_product_types,
            upsize_special_commission: special,
            upsize_max_cap: maxCap,
            upsize_product_types: lines,
          },
          capCurrency,
        ),
      );
      edit.onSaved("Upsize event saved.");
    } catch (failure) {
      setError(
        getApiErrorMessage(failure, "The upsize event could not be saved."),
      );
    } finally {
      setSaving(false);
    }
  };

  const addUpsizeLine = () => {
    const base = (form.product_types ?? []).find(
      (row) => row.name === up.pick && !row.is_tagline,
    );
    if (!base) {
      setError("Pick a product type.");
      return;
    }
    const net = parseRate(up.lineRate);
    const current = Number(base.commission_info.replace(/%/g, ""));
    if (net == null || (Number.isFinite(current) && net <= current)) {
      setError(`Higher than what members get now, ${lineNet(base)}.`);
      return;
    }
    setUp((prev) => ({
      ...prev,
      pick: "",
      lineRate: "",
      lines: [
        ...prev.lines.filter((row) => row.name !== base.name),
        { ...base, commission_info: String(net), pay_in: "cashback" },
      ],
    }));
    setError(null);
  };

  const planned = hasUpsize(form);
  const liveNow = isUpsizeActiveNow(form, now);
  const upsizeNames = new Set(
    (form.upsize_product_types ?? []).map((row) => row.name),
  );
  const previewNet = cash.rateText.trim()
    ? memberNet(cash.feeMode, cash.rateText, cash.fee)
    : null;
  // #5466: a Manual rate was typed by an admin and is shown as typed; an
  // Auto one is worked back to what the partner pays.
  const typedRate = (net: number) =>
    storedFeeMode === "manual" ? net : reversePlatformFee(net, feePercent);
  const defaultRate = form.all_product_types
    ? form.commission_store != null && form.commission_store > 0
      ? percentText(typedRate(form.commission_store))
      : "—"
    : topLine
      ? percentText(typedRate(topRate ?? 0))
      : "—";

  return (
    <section
      aria-labelledby="program-cashback-title"
      className="flex flex-col gap-3"
    >
      <SectionHead
        id="program-cashback-title"
        title="Cashback"
        description="What members earn from this program on normal days."
        actions={
          <SectionActions
            title="Cashback"
            editing={editing}
            canEdit={edit.canEdit}
            blocked={edit.blocked && !editing}
            blockedReason={edit.blockedReason}
            saving={saving}
            onEdit={edit.onEdit}
            onCancel={edit.onClose}
            onSave={() => void (upsizeOpen ? saveUpsize() : saveCash())}
            reasonId={blockedReasonId}
            leading={
              <Button
                variant="secondary"
                size="header"
                disabled={edit.blocked}
                title={
                  edit.blocked
                    ? (edit.blockedReason ?? SECTION_BLOCKED)
                    : undefined
                }
                aria-describedby={edit.blocked ? blockedReasonId : undefined}
                onClick={onEditUpsize}
              >
                {planned ? "Edit upsize event" : "Plan an upsize event"}
              </Button>
            }
          />
        }
      />
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      {edit.open ? (
        <div className="rounded-ggc-xl border-ggc-accent flex flex-col gap-4 border px-4 py-4">
          <FormField
            label="Rates"
            as="select"
            value={cash.allTypes ? "all" : "types"}
            options={[
              { value: "all", label: "All product types" },
              { value: "types", label: "Product types" },
            ]}
            onChange={(event) =>
              setCash((prev) => ({
                ...prev,
                allTypes: event.target.value === "all",
              }))
            }
          />
          <FormField
            label="GoGoCash fee"
            as="select"
            value={cash.feeMode}
            options={[
              { value: "auto", label: `Auto · ${cash.fee}%` },
              { value: "manual", label: "Manual" },
            ]}
            onChange={(event) => {
              const feeMode: FeeMode =
                event.target.value === "manual" ? "manual" : "auto";
              // #5466: the box follows the mode (`withFeeMode`), so Auto >
              // Manual > Auto shows the partner rate again, and no number is
              // saved under the other mode's meaning.
              setCash((prev) =>
                withFeeMode(prev, feeMode, form.commission_store),
              );
            }}
            help={
              cash.feeMode === "manual"
                ? "Members get exactly the number you type."
                : cash.feeIsFallback
                  ? `Fee structure has not loaded, so ${cash.fee}% is used.`
                  : "From Fee structure. Members get the value after the fee."
            }
          />
          {cash.allTypes ? (
            <FormField
              label={cash.feeMode === "manual" ? "Members get" : "Partner rate"}
              inputMode="decimal"
              value={cash.rateText}
              onChange={(event) =>
                setCash((prev) => ({ ...prev, rateText: event.target.value }))
              }
              state={
                cash.rateText.trim() && previewNet == null
                  ? "invalid"
                  : "default"
              }
              help={
                cash.rateText.trim() && previewNet == null
                  ? RATE_HELP
                  : cash.feeMode === "auto"
                    ? previewNet != null
                      ? `Members get ${percentText(previewNet)}.`
                      : "What the partner pays. Members get it after the fee."
                    : "What members get. Shown on the brand card."
              }
            />
          ) : (
            <p className="text-ggc-body text-ggc-ink m-0">
              GoGoCash rate{" "}
              <span className="font-bold tabular-nums">
                {topLine ? percentText(topRate) : (members ?? "—")}
              </span>
            </p>
          )}
          <FormField
            label="Max cap"
            inputMode="decimal"
            value={cash.maxCap}
            onChange={(event) =>
              setCash((prev) => ({ ...prev, maxCap: event.target.value }))
            }
            help={`Per purchase, after the fee, in ${capCurrency}. An empty box keeps the saved cap.`}
          />
          {cash.allTypes ? null : (
            <div className="border-ggc-line flex flex-col gap-3 border-t pt-3">
              <p className="text-ggc-body text-ggc-ink m-0 font-bold">
                Add to the list
              </p>
              <FormField
                label="Insert"
                as="select"
                value={cash.insert}
                options={[
                  { value: "type", label: "Product type" },
                  { value: "tag", label: "Tagline" },
                ]}
                onChange={(event) =>
                  setCash((prev) => ({
                    ...prev,
                    insert: event.target.value === "tag" ? "tag" : "type",
                  }))
                }
              />
              <FormField
                label={cash.insert === "tag" ? "Tagline" : "Product type name"}
                value={cash.newName}
                onChange={(event) =>
                  setCash((prev) => ({ ...prev, newName: event.target.value }))
                }
              />
              {cash.insert === "type" ? (
                <>
                  <FormField
                    label="Description"
                    optional
                    value={cash.newDesc}
                    onChange={(event) =>
                      setCash((prev) => ({
                        ...prev,
                        newDesc: event.target.value,
                      }))
                    }
                  />
                  <FormField
                    label="Pays in"
                    as="select"
                    value={cash.newPay}
                    options={[
                      { value: "cashback", label: "Cashback %" },
                      { value: "cash", label: "Cash" },
                    ]}
                    onChange={(event) =>
                      setCash((prev) => ({
                        ...prev,
                        newPay:
                          event.target.value === "cash" ? "cash" : "cashback",
                      }))
                    }
                  />
                  <FormField
                    label={
                      cash.newPay === "cash"
                        ? cashMemberAmountLabel(cash.fee)
                        : cash.feeMode === "manual"
                          ? "Members get"
                          : "Partner rate"
                    }
                    inputMode="decimal"
                    value={cash.newVal}
                    onChange={(event) =>
                      setCash((prev) => ({
                        ...prev,
                        newVal: event.target.value,
                      }))
                    }
                    help={
                      cash.newPay === "cash"
                        ? `${cashMemberAmountHint(cash.fee)} In ${currency}.`
                        : RATE_HELP
                    }
                  />
                </>
              ) : null}
              <Button variant="secondary" size="header" onClick={addLine}>
                Add
              </Button>
            </div>
          )}
        </div>
      ) : (
        <KeyValueList
          labelWidth={170}
          parts={[
            {
              items: [
                {
                  label: "Rates",
                  value: form.all_product_types
                    ? "All product types"
                    : "Product types",
                },
                { label: "Default rate", value: defaultRate },
                {
                  label: "GoGoCash fee",
                  value:
                    storedFeeMode === "manual"
                      ? "Manual"
                      : `Auto · ${feePercent}%`,
                },
                { label: "GoGoCash rate", value: members ?? "—" },
                {
                  label: "Max cap",
                  value:
                    form.max_cap != null && form.max_cap > 0
                      ? formatMoney(form.max_cap, capCurrency)
                      : "No cap",
                  tone:
                    form.max_cap != null && form.max_cap > 0
                      ? undefined
                      : "muted",
                },
              ],
            },
          ]}
        />
      )}
      {edit.open && !cash.allTypes ? (
        <LinesTable
          lines={cash.lines}
          upsizeNames={upsizeNames}
          onMove={(index, direction) =>
            setCash((prev) => {
              const next = [...prev.lines];
              const swap = index + direction;
              const row = next[index];
              const other = next[swap];
              if (!row || !other) return prev;
              next[index] = other;
              next[swap] = row;
              return { ...prev, lines: next };
            })
          }
          onRemove={(index) =>
            setCash((prev) => ({
              ...prev,
              lines: prev.lines.filter((_, row) => row !== index),
            }))
          }
        />
      ) : null}
      {!edit.open && !form.all_product_types ? (
        <LinesTable lines={rows} upsizeNames={upsizeNames} />
      ) : null}
      {upsizeOpen ? (
        <div className="rounded-ggc-xl border-ggc-info bg-ggc-info-soft flex flex-col gap-4 border px-4 py-4">
          <FormField
            label="Upsize event"
            as="select"
            value={up.on ? "on" : "off"}
            options={[
              { value: "on", label: "On" },
              { value: "off", label: "Off" },
            ]}
            onChange={(event) =>
              setUp((prev) => ({ ...prev, on: event.target.value === "on" }))
            }
            help={
              up.on
                ? "Members see it only between the start and the end."
                : "Off removes the saved event."
            }
          />
          {up.on ? (
            <>
              <div className="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-3">
                <FormField
                  label="Start date"
                  value={up.startDate}
                  placeholder="dd/mm/yyyy"
                  onChange={(event) =>
                    setUp((prev) => ({
                      ...prev,
                      startDate: event.target.value,
                    }))
                  }
                />
                <FormField
                  label="Start time"
                  value={up.startTime}
                  placeholder="hh:mm"
                  onChange={(event) =>
                    setUp((prev) => ({
                      ...prev,
                      startTime: event.target.value,
                    }))
                  }
                  help="24-hour."
                />
                <FormField
                  label="End date"
                  value={up.endDate}
                  placeholder="dd/mm/yyyy"
                  onChange={(event) =>
                    setUp((prev) => ({ ...prev, endDate: event.target.value }))
                  }
                />
                <FormField
                  label="End time"
                  value={up.endTime}
                  placeholder="hh:mm"
                  onChange={(event) =>
                    setUp((prev) => ({ ...prev, endTime: event.target.value }))
                  }
                />
              </div>
              {form.all_product_types ? (
                <FormField
                  label="Members get"
                  inputMode="decimal"
                  value={up.rate}
                  onChange={(event) =>
                    setUp((prev) => ({ ...prev, rate: event.target.value }))
                  }
                  help="Higher than the GoGoCash rate."
                />
              ) : (
                <div className="flex flex-col gap-3">
                  <FormField
                    label="Product type"
                    as="select"
                    value={up.pick}
                    options={[
                      { value: "", label: "Pick a product type" },
                      ...(form.product_types ?? [])
                        .filter((row) => !row.is_tagline)
                        .map((row) => ({ value: row.name, label: row.name })),
                    ]}
                    onChange={(event) =>
                      setUp((prev) => ({ ...prev, pick: event.target.value }))
                    }
                  />
                  <FormField
                    label="Members get"
                    inputMode="decimal"
                    value={up.lineRate}
                    onChange={(event) =>
                      setUp((prev) => ({
                        ...prev,
                        lineRate: event.target.value,
                      }))
                    }
                  />
                  <Button
                    variant="secondary"
                    size="header"
                    onClick={addUpsizeLine}
                  >
                    Add
                  </Button>
                </div>
              )}
              <FormField
                label="Max cap"
                optional
                inputMode="decimal"
                value={up.maxCap}
                onChange={(event) =>
                  setUp((prev) => ({ ...prev, maxCap: event.target.value }))
                }
                help={`In ${capCurrency}, the currency this program's purchases are paid out in.`}
              />
            </>
          ) : null}
        </div>
      ) : planned ? (
        <div className="rounded-ggc-xl border-ggc-info bg-ggc-info-soft flex flex-col gap-2 border px-4 py-4">
          <StatusPill
            {...(liveNow
              ? { status: "Live" as const }
              : { label: "Scheduled", tone: "info" as const })}
          />
          <p className="text-ggc-body text-ggc-ink m-0 tabular-nums">
            {showDate(form.upsize_start_date) || "—"}
            {form.upsize_start_time
              ? ` · ${form.upsize_start_time}`
              : ""} to {showDate(form.upsize_end_date) || "—"}
            {form.upsize_end_time ? ` · ${form.upsize_end_time}` : ""}
          </p>
        </div>
      ) : null}
    </section>
  );
}

function LinesTable({
  lines,
  upsizeNames,
  onMove,
  onRemove,
}: {
  lines: readonly OfferProductTypeEntry[];
  upsizeNames: ReadonlySet<string>;
  onMove?: (index: number, direction: -1 | 1) => void;
  onRemove?: (index: number) => void;
}) {
  if (lines.length === 0) return null;
  return (
    <div className="rounded-ggc-xl border-ggc-line overflow-x-auto border">
      <table className="w-full border-collapse text-left">
        <thead>
          <tr className="text-ggc-caption text-ggc-ink-muted">
            <th className="px-3 py-2 font-medium">Product type</th>
            <th className="px-3 py-2 font-medium">Pays in</th>
            <th className="px-3 py-2 font-medium">Members get</th>
            <th className="px-3 py-2 font-medium">On upsize</th>
            {onMove ? <th className="px-3 py-2 font-medium">Order</th> : null}
          </tr>
        </thead>
        <tbody>
          {lines.map((row, index) => {
            const raised = upsizeNames.has(row.name);
            return (
              <tr
                key={`${row.name}-${index}`}
                className={raised ? "bg-ggc-info-soft" : undefined}
              >
                <td className="text-ggc-body px-3 py-2">
                  <span className="font-bold">{row.name}</span>
                  {row.description ? (
                    <span className="text-ggc-caption text-ggc-ink-muted block">
                      {row.description}
                    </span>
                  ) : null}
                </td>
                <td className="text-ggc-body px-3 py-2">
                  {row.is_tagline
                    ? "Tagline"
                    : row.pay_in === "cash"
                      ? "Cash"
                      : "Cashback %"}
                </td>
                <td className="text-ggc-body px-3 py-2 tabular-nums">
                  {row.is_tagline ? "" : lineNet(row)}
                </td>
                <td className="text-ggc-body px-3 py-2">
                  {raised ? "On upsize" : ""}
                </td>
                {onMove ? (
                  <td className="px-3 py-2">
                    <span className="flex flex-wrap gap-2">
                      <Button
                        variant="text"
                        onClick={() => onMove(index, -1)}
                        disabled={index === 0}
                      >
                        Up
                      </Button>
                      <Button
                        variant="text"
                        onClick={() => onMove(index, 1)}
                        disabled={index === lines.length - 1}
                      >
                        Down
                      </Button>
                      {onRemove ? (
                        <Button
                          variant="textDanger"
                          onClick={() => onRemove(index)}
                        >
                          Remove
                        </Button>
                      ) : null}
                    </span>
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
