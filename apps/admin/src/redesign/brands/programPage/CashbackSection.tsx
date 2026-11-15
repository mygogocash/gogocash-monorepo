"use client";

import {
  adminV2ProgramCapCurrency,
  adminV2ProgramFeeModeOf,
  type AdminV2ProgramFeeMode,
} from "@gogocash/contracts";
import { useId, useRef, useState } from "react";

import { formatDate } from "@/lib/dateFormat";
import {
  applyPlatformFee,
  feeFallbackText,
  formatPercentAmount,
  reversePlatformFee,
  type FeeFallbackReason,
} from "@/lib/commissionFee";
import {
  bestPartnerRawFromCommissions,
  partnerTopPercent,
} from "@/lib/autoCommissionFromPartner";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { memberCashbackRate } from "@/lib/memberCashbackRate";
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
import { isUpsizeActiveNow, isUpsizeEnded } from "@/lib/upsizeStatus";
import { localTodayIso } from "@/lib/upsizeSchedule";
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
import { patchOffer, patchOfferUpsize } from "./patchOffer";
import SectionActions, {
  SECTION_BLOCKED,
  SECTION_FEE_FAILED,
  SECTION_FEE_LOADING,
  type SectionEdit,
} from "./SectionActions";

const RATE_HELP = "Above 0, up to 100, up to 2 decimals.";
/**
 * #5525: a partner rate keeps the partner's own decimals (4.2857), so Auto
 * takes the fee off it once (`memberNet`). What members get has at most 2.
 */
const PARTNER_RATE_HELP = "Above 0, up to 100.";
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
  /** #5512: `fee` is the 30% fallback, for `feeFallbackReason`. */
  feeIsFallback: boolean;
  /** #5525: why `fee` was the fallback as Edit opened, for its help words. */
  feeFallbackReason: FeeFallbackReason;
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
   * one added in Manual. No partner rate stands behind them. With a limit,
   * an Auto save holds every rate to it; where no partner percent can be
   * read there is no limit, and an Auto save refuses these
   * (`autoLimitRefusal`, #5582).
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

/** #5525: what a rate box takes in each GoGoCash fee mode. */
function rateHelp(mode: FeeMode): string {
  return mode === "auto" ? PARTNER_RATE_HELP : RATE_HELP;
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
 * `partnerText` is the partner rate as Get best rate reads it (#5525), or
 * empty: the Auto box of a draft that opens on Manual. `fee` is the Fee
 * Structure fee as Edit opens; the draft keeps it (#5512).
 */
function cashDraft(
  form: OfferRequestForm,
  feeMode: FeeMode,
  fee: { percent: number; isFallback: boolean; reason: FeeFallbackReason },
  partnerText: string,
): CashDraft {
  const rateText = rateTextFor(feeMode, form.commission_store, fee.percent);
  const lines = (form.product_types ?? []).map((row) => ({ ...row }));
  return {
    fee: fee.percent,
    feeIsFallback: fee.isFallback,
    feeFallbackReason: fee.reason,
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
 *   held in Auto. A draft that opened on Manual has the partner rate as
 *   Get best rate reads it there (#5525), or nothing, and the save then
 *   asks for one.
 * - Manual starts from the member rate the box last held in Manual, unless
 *   the admin typed a partner rate in Auto since: then from what members
 *   get from it, the fee taken off. With neither, the stored member rate.
 * Every rate is worked out with the draft's own fee (#5512), the one the
 * box was shown with, so a stored rate comes back as itself.
 */
export function withFeeMode(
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

/** What one Cashback save sends (`cashbackBody`). */
type CashSave = Parameters<typeof cashbackBody>[0];

/**
 * Where the GoGoCash rate a save sends came from (`cashbackSave`): the All
 * product types box, the top cashback % product type, or the program's
 * stored rate, which the save keeps.
 */
type RateFrom = "box" | "line" | "stored";

/**
 * A product type as a refusal names it: "Hotels at 3%". Rates are named as
 * saved, not cut: cut, 2.805 would read as the 2.8 limit it is above.
 */
function lineItem(row: OfferProductTypeEntry): string {
  const percent = linePercent(row);
  const rate = Number.isFinite(percent)
    ? `${percent}%`
    : row.commission_info.trim();
  return `${row.name} at ${rate}`;
}

/** The GoGoCash rate first, if it is named, then each product type. */
function refusalItems(
  rate: number | null,
  rows: readonly OfferProductTypeEntry[],
): string {
  const items = rows.map(lineItem);
  if (rate != null) items.unshift(`the GoGoCash rate at ${rate}%`);
  return items.join(", ");
}

/**
 * #5512 review round 2: the one rule an Auto save keeps, checked on what
 * the PATCH body writes, however the draft got there. In Auto, members get
 * the partner's rate after the fee, so the body writes no member rate above
 * the member-rate limit: the partner's percent with the draft's fee taken
 * off once, cut, never rounded (#3106, `applyPlatformFee`). That is the
 * GoGoCash rate (`commission_store`) and every cashback % product type,
 * stored or typed, in Auto or in Manual, and also the ones All product types
 * hides (#465): the save sends them, and members see them once Rates is set
 * to Product types. A rate that is not one number cannot be held to the
 * limit, so it is refused too. Nothing is cut down to the limit: the
 * refusal names each rate and the limit, and the admin fixes the rate or
 * sets the fee to Manual.
 *
 * #5582: the partner's percent is the one the API's limit is taken from
 * (`partnerTopPercent`, which mirrors `partnerPercent` in member-rate-rule.ts):
 * the highest percent among the partner rows, each value read whole, on the
 * program's network, exactly as read. So a partner with tiers is held to its
 * top rate after the fee, as the API holds it, and the page refuses what the
 * API refuses. The page read the rows with `singlePartnerPercent`, which
 * gave tiers no limit and read [5.5, "2%"] as 2.
 *
 * Where no percent can be read (the API's null limit) there is no limit.
 * Then a rate is kept only when a partner rate stands behind it: one typed
 * in Auto, or one an Auto save stored. A rate typed in Manual is refused
 * (#5520's rule, kept on #5582): a product type in `typedInManual`, the
 * stored GoGoCash rate of a Manual program, or the box of a Manual draft.
 *
 * `storedFeeMode` is the program's mode as last read. The rule runs when the
 * program is Auto once the save lands, so a Manual draft is held too when
 * the program was saved as Auto under it and the save sends no `fee_mode`.
 */
function autoLimitRefusal(
  save: CashSave,
  context: {
    draft: CashDraft;
    rateFrom: RateFrom;
    storedFeeMode: FeeMode;
    commissions: unknown[];
    source: string | null | undefined;
  },
): string | null {
  const { draft, rateFrom } = context;
  const lines = save.productTypes.filter(
    (row) =>
      !row.is_tagline &&
      row.pay_in !== "cash" &&
      row.commission_info.trim() !== "",
  );
  const rate =
    save.commissionStore != null && save.commissionStore > 0
      ? save.commissionStore
      : null;
  const partner = partnerTopPercent(context.commissions, context.source);
  let lead: string;
  let found: string[];
  let rateNamed: boolean;
  let linesNamed: boolean;
  if (partner == null) {
    const typed = lines.filter((row) => draft.typedInManual.includes(row));
    // The top product type is named as itself, with its own provenance.
    rateNamed =
      rate != null &&
      (rateFrom === "stored"
        ? context.storedFeeMode === "manual"
        : rateFrom === "box" && draft.feeMode === "manual");
    if (!rateNamed && typed.length === 0) return null;
    linesNamed = typed.length > 0;
    lead =
      "In Auto, members get the partner's rate after the fee, and no partner rate is a plain percent.";
    found = [
      `Typed in Manual: ${refusalItems(rateNamed ? rate : null, typed)}.`,
    ];
  } else {
    const limit = applyPlatformFee(partner, draft.fee);
    const numbered = lines.filter((row) => Number.isFinite(linePercent(row)));
    const unread = lines.filter((row) => !numbered.includes(row));
    const above = numbered.filter((row) => linePercent(row) > limit);
    const rateAbove = rate != null && rate > limit;
    if (!rateAbove && above.length === 0 && unread.length === 0) return null;
    // In Product types mode the top product type is the GoGoCash rate, and
    // it is named as itself.
    rateNamed = rateAbove && rateFrom !== "line";
    linesNamed = above.length + unread.length > 0;
    // The partner's rate exactly as read (4.2857), never cut: the limit is
    // that rate with the fee taken off once.
    lead = `In Auto, members get at most ${formatPercentAmount(limit)}%: the partner's ${partner}% after the ${draft.fee}% fee.`;
    found = [];
    if (rateNamed || above.length > 0) {
      found.push(`Above it: ${refusalItems(rateNamed ? rate : null, above)}.`);
    }
    if (unread.length > 0) {
      found.push(`Not one number: ${refusalItems(null, unread)}.`);
    }
  }
  if (draft.feeMode === "manual") {
    return `${lead} ${found.join(" ")} This program was saved as Auto after you opened Edit. Cancel, then open Edit again.`;
  }
  const fix = !save.allProductTypes
    ? linesNamed
      ? "Remove each one and add it again with its partner rate"
      : "Add a product type with its partner rate"
    : rateNamed && linesNamed
      ? "Type the partner rate, set Rates to Product types and remove each product type listed"
      : rateNamed
        ? "Type the partner rate"
        : "Set Rates to Product types and remove each product type listed";
  return `${lead} ${found.join(" ")} ${fix}, or set GoGoCash fee to Manual.`;
}

/**
 * #5512 review round 2: the one Cashback save. It turns the draft into the
 * PATCH body, the only place one is built (`saveCash` sends it), and holds
 * the body to the Auto rule (`autoLimitRefusal`) whenever the program is
 * Auto once the save lands. `error` is shown instead of a save.
 */
function cashbackSave(
  draft: CashDraft,
  program: {
    form: OfferRequestForm;
    /** The program's mode as last read: a save that sends no `fee_mode` keeps it. */
    storedFeeMode: FeeMode;
    commissions: unknown[];
    /** The program's network, which its partner rows are read on (#5582). */
    source: string | null | undefined;
  },
): { error: string } | { body: FormData } {
  const { form } = program;
  // #5466: leaving Manual with no partner rate would keep the Manual member
  // rate under Auto. The box asks for the partner rate.
  if (
    draft.allTypes &&
    draft.feeMode === "auto" &&
    draft.openedFeeMode === "manual" &&
    !draft.rateText.trim()
  ) {
    return { error: PARTNER_RATE_NEEDED };
  }
  let commission = form.commission_store;
  let rateFrom: RateFrom = "stored";
  if (draft.allTypes && draft.rateText.trim()) {
    const net = memberNet(draft.feeMode, draft.rateText, draft.fee);
    if (net == null) return { error: rateHelp(draft.feeMode) };
    commission = net;
    rateFrom = "box";
  }
  if (!draft.allTypes) {
    const highest = highestCashbackPercent(draft.lines);
    if (highest != null) {
      commission = highest;
      rateFrom = "line";
    }
  }
  let maxCap = form.max_cap;
  if (draft.maxCap.trim()) {
    const parsed = parseMoney(draft.maxCap);
    if (parsed == null) return { error: MONEY_HELP };
    maxCap = parsed;
  }
  // #5466: sent only when the admin changed it from the mode the draft
  // opened on, so a save that leaves the mode records no false change in the
  // brand history, even if the program was read again while the draft was
  // open. Then the program keeps its stored mode.
  const feeMode =
    draft.feeMode !== draft.openedFeeMode ? draft.feeMode : undefined;
  const save: CashSave = {
    commissionStore: commission,
    maxCap,
    allProductTypes: draft.allTypes,
    productTypes: draft.lines,
    feeMode,
  };
  if ((feeMode ?? program.storedFeeMode) === "auto") {
    const refusal = autoLimitRefusal(save, {
      draft,
      rateFrom,
      storedFeeMode: program.storedFeeMode,
      commissions: program.commissions,
      source: program.source,
    });
    if (refusal) return { error: refusal };
  }
  return { body: cashbackBody(save) };
}

/** The upsize window as the read view shows it: "dd/mm/yyyy · hh:mm to …". */
function upsizePeriodText(form: OfferRequestForm): string {
  const bound = (date?: string | null, time?: string | null) =>
    `${showDate(date) || "—"}${time ? ` · ${time}` : ""}`;
  return `${bound(form.upsize_start_date, form.upsize_start_time)} to ${bound(form.upsize_end_date, form.upsize_end_time)}`;
}

/**
 * #6498: an ended period is not reused, so a draft opened on an ended upsize
 * starts with no dates and a new period is typed (today onwards).
 */
function upsizeDraft(form: OfferRequestForm, ended: boolean): UpDraft {
  return {
    on: hasUpsize(form),
    startDate: ended ? "" : showDate(form.upsize_start_date),
    startTime: ended ? "" : (form.upsize_start_time ?? ""),
    endDate: ended ? "" : showDate(form.upsize_end_date),
    endTime: ended ? "" : (form.upsize_end_time ?? ""),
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
 * open at a time. Cashback saves through PATCH /admin/update-offer/:id
 * (superadmin); the upsize through PATCH /admin/offer/:id/upsize, which any
 * admin who manages brands may call (#6498).
 * Called from ProgramPage.
 */
export default function CashbackSection({
  offer,
  feePercent,
  feeIsFallback,
  feePending,
  feeReadFailed = false,
  edit,
  upsizeOpen,
  onEditUpsize,
  canEditUpsize = edit.canEdit,
}: {
  offer: Offer;
  /**
   * Fee Structure's fee. The read view follows it; the Cashback draft takes
   * it (and `feeIsFallback`) as Edit opens and keeps it (#5512).
   */
  feePercent: number;
  feeIsFallback: boolean;
  /**
   * #5527: Fee Structure has not answered yet, so `feePercent` is only the
   * fallback. The read view of an Auto program waits for the answer.
   */
  feePending: boolean;
  /**
   * #5525: Fee Structure's read failed with no earlier answer, so the 30%
   * fallback stands in because of the failure, not because Fee Structure
   * has no usable fee. The section says which (`feeFallbackText`).
   */
  feeReadFailed?: boolean;
  edit: SectionEdit;
  upsizeOpen: boolean;
  onEditUpsize: () => void;
  /** #6498: may set up the upsize (brands:manage). Defaults to `edit.canEdit`. */
  canEditUpsize?: boolean;
}) {
  const form = offerToEditForm(offer);
  const currency = offer.currency || "THB";
  // #2849, #4365: both caps are in the currency the payout counts them in,
  // THB on a THB (or blank) program and USD on any other, never the raw
  // program currency. The upsize save sends it with the cap for the API check.
  const capCurrency = maxCapCurrency(offer.currency);
  // #5438 (slice 2 review round 2, N7): the read view shows a saved cap in
  // the currency it was typed in once the API recorded it. A cap typed now
  // is in `capCurrency`, the one the save is checked in.
  const savedCapCurrency = adminV2ProgramCapCurrency(offer);
  // #5466: the program's stored GoGoCash fee mode; a program that never
  // saved one is Auto. The section opens on it.
  const storedFeeMode = adminV2ProgramFeeModeOf(offer);
  // #5525: why the fallback stands in, in words true for the state.
  const feeFallbackReason: FeeFallbackReason = feePending
    ? "loading"
    : feeReadFailed
      ? "failed"
      : "unusable";
  const [cash, setCash] = useState(() => {
    // #5525: the partner rate an Auto draft starts from, read from the
    // partner's rows as Get best rate and the member-rate limit read them
    // (#5491), on the program's network, and kept exactly as read. Auto takes
    // the fee off it once, so 1.4286% gives members 1.00, the limit, not 0.99
    // (cut first to 1.42), and "Up to 12%" is no partner rate (it gave 8.4).
    const partner = bestPartnerRawFromCommissions(
      offer.commissions ?? [],
      offer.source,
    );
    return cashDraft(
      form,
      storedFeeMode,
      {
        percent: feePercent,
        isFallback: feeIsFallback,
        reason: feeFallbackReason,
      },
      partner > 0 ? String(partner) : "",
    );
  });
  // #5512: what a blocked Edit and Plan an upsize event both point at.
  const blockedReasonId = useId();
  // #5525: Try again goes away as Fee Structure is read again, so it moves
  // focus to the section first, never to the page.
  const sectionRef = useRef<HTMLElement>(null);
  const readFeeAgain = edit.onReadFeeAgain;
  // Captured when this section mounts. ProgramPage remounts it after a save.
  const [now] = useState(() => Date.now());
  const ended = hasUpsize(form) && isUpsizeEnded(form, now);
  const [up, setUp] = useState(() => upsizeDraft(form, ended));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
    const built = cashbackSave(cash, {
      form,
      storedFeeMode,
      commissions: offer.commissions ?? [],
      source: offer.source,
    });
    if ("error" in built) {
      setError(built.error);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await patchOffer(offer._id, built.body);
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
        setError(rateHelp(cash.feeMode));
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

  const removeUpsize = async () => {
    setSaving(true);
    setError(null);
    try {
      await patchOfferUpsize(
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
  };

  const saveUpsize = async () => {
    if (!up.on) {
      await removeUpsize();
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
    // #6498: schedule the future, not the past. The saved start of an upsize
    // running now may stay; any other start, and every end, is today or later.
    const today = localTodayIso(new Date(now));
    const keepsRunningStart = !ended && start === form.upsize_start_date;
    if (start < today && !keepsRunningStart) {
      setError("The start is today or later.");
      return;
    }
    if (end < today) {
      setError("The end is today or later.");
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
      await patchOfferUpsize(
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
  // #5527: through Fee Structure's fee. Until it answers that fee is the 30%
  // fallback, so an Auto read view shows neither the fee nor a rate worked
  // back with it, and after a failed read it says the 30% is a fallback.
  // A Manual read view never goes through the fee.
  const autoFee = storedFeeMode !== "manual";
  const defaultNet = form.all_product_types
    ? form.commission_store
    : topLine
      ? topRate
      : null;
  const defaultRate: { value: string; tone?: "muted" } = (() => {
    if (defaultNet == null || !(defaultNet > 0)) return { value: "—" };
    if (!autoFee) return { value: percentText(defaultNet) };
    if (feePending) return { value: SECTION_FEE_LOADING, tone: "muted" };
    const rate = percentText(reversePlatformFee(defaultNet, feePercent));
    return {
      value: feeIsFallback
        ? `${rate} at the ${feePercent}% fallback fee`
        : rate,
    };
  })();
  const feeRow: { value: string; tone?: "muted" } = !autoFee
    ? { value: "Manual" }
    : feePending
      ? { value: `Auto · ${SECTION_FEE_LOADING}`, tone: "muted" }
      : feeIsFallback
        ? { value: `Auto · ${feeFallbackText(feePercent, feeFallbackReason)}` }
        : { value: `Auto · ${feePercent}%` };

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      aria-labelledby="program-cashback-title"
      className="flex flex-col gap-3 outline-none"
    >
      <SectionHead
        id="program-cashback-title"
        // #5438 slice 3: where focus lands after a partner currency accept.
        focusable
        title="Cashback"
        description="What members earn from this program on normal days."
        actions={
          <SectionActions
            title="Cashback"
            editing={editing}
            canEdit={edit.canEdit || canEditUpsize}
            showEdit={edit.canEdit}
            blocked={edit.blocked && !editing}
            blockedReason={edit.blockedReason}
            saving={saving}
            onEdit={edit.onEdit}
            onCancel={edit.onClose}
            onSave={() => void (upsizeOpen ? saveUpsize() : saveCash())}
            reasonId={blockedReasonId}
            leading={
              canEditUpsize ? (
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
              ) : null
            }
          />
        }
      />
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      {readFeeAgain && edit.canEdit && !editing ? (
        <div className="flex flex-wrap items-center gap-3">
          <ErrorLine>{SECTION_FEE_FAILED}</ErrorLine>
          <Button
            variant="secondary"
            size="header"
            onClick={() => {
              sectionRef.current?.focus();
              readFeeAgain();
            }}
          >
            Try again
          </Button>
        </div>
      ) : null}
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
                  ? feeFallbackText(cash.fee, cash.feeFallbackReason)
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
                  ? rateHelp(cash.feeMode)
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
                        : rateHelp(cash.feeMode)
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
                { label: "Default rate", ...defaultRate },
                { label: "GoGoCash fee", ...feeRow },
                { label: "GoGoCash rate", value: members ?? "—" },
                {
                  label: "Max cap",
                  value:
                    form.max_cap != null && form.max_cap > 0
                      ? formatMoney(form.max_cap, savedCapCurrency)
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
      ) : planned && ended ? (
        // #6498: past its end, members no longer see it; it can be removed.
        <div className="rounded-ggc-xl border-ggc-line flex flex-col gap-2 border px-4 py-4">
          <StatusPill status="Ended" />
          <p className="text-ggc-body text-ggc-ink m-0 tabular-nums">
            {upsizePeriodText(form)}
          </p>
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            Members no longer see this upsize.
          </p>
          {canEditUpsize && !editing ? (
            <div>
              <Button
                variant="secondary"
                size="header"
                disabled={saving || edit.blocked}
                onClick={() => void removeUpsize()}
              >
                {saving ? "Removing…" : "Remove upsize"}
              </Button>
            </div>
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
            {upsizePeriodText(form)}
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
