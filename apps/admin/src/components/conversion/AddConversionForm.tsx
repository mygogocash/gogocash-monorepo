"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import Label from "@/components/form/Label";
import Input from "@/components/form/input/InputField";
import toast from "react-hot-toast";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { apiClient } from "@/lib/api";

const OFFER_OPTIONS = [
  { value: "1001", label: "Banana IT TH - CPS" },
  { value: "1002", label: "Adidas TH - CPS" },
  { value: "1003", label: "AirAsia Travel - CPS" },
  { value: "1004", label: "Banana IT TH Food - CPS" },
];

export default function AddConversionForm() {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const [offerId, setOfferId] = useState("1001");
  const [userId, setUserId] = useState("");
  const [saleAmount, setSaleAmount] = useState("");
  const [payout, setPayout] = useState("");
  const [currency, setCurrency] = useState("THB");
  const [orderId, setOrderId] = useState("");
  const [remark, setRemark] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userId.trim()) {
      alert("Please enter User ID");
      return;
    }
    if (
      !saleAmount.trim() ||
      isNaN(Number(saleAmount)) ||
      Number(saleAmount) <= 0
    ) {
      alert("Please enter a valid Sale amount");
      return;
    }
    if (!payout.trim() || isNaN(Number(payout)) || Number(payout) < 0) {
      alert("Please enter a valid Payout");
      return;
    }
    setSubmitting(true);
    try {
      // Real endpoint. This form used to POST to /api/mock/admin/add-conversion
      // — a Next route that fabricated a response and reported success while
      // creating nothing. See PR that added POST /admin/add-conversion.
      //
      // The server assigns identity and forces `pending`; conversion_status is
      // deliberately no longer sent. Order id is REQUIRED now: it is the dedup
      // key that stops this double-paying a member when the affiliate network
      // later postbacks the same order.
      const trimmedOrder = orderId.trim();
      if (!trimmedOrder) {
        alert("Please enter the merchant Order ID");
        setSubmitting(false);
        return;
      }
      const created = await apiClient.addManualConversion({
        offer_id: Number(offerId),
        user: userId.trim(),
        sale_amount: Number(saleAmount),
        payout: Number(payout),
        currency,
        order_id: trimmedOrder,
        remark: remark.trim() || undefined,
      });
      toast.success(
        `Conversion recorded as ${created.conversion_status} for ${created.offer_name}. ` +
          `Review it in Created Conversion. This form has no approval action; provider sync is not approval.`,
      );
      router.push("/conversion?tab=created");
    } catch (err) {
      // Surface the server's message: a 409 here means the order id already
      // exists, which the operator must see rather than retry blindly.
      toast.error(getApiErrorMessage(err, "Failed to add conversion"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-w-0 overflow-hidden rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]">
      <div className="px-4 py-5 sm:px-6">
        <h3 className="text-base font-medium text-gray-800 dark:text-white/90">
          Add conversion
        </h3>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          Create a new conversion record. Enter the offer, user, order and
          amount details below. The pending record will appear in Created
          Conversion for read-only review.
        </p>
      </div>
      <form
        onSubmit={handleSubmit}
        className="border-t border-gray-100 px-4 py-6 sm:px-6 dark:border-gray-800"
      >
        <div className="grid max-w-2xl grid-cols-1 gap-6 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Label>
              Offer <span className="text-error-500">*</span>
            </Label>
            <p className="mt-0.5 mb-1 text-xs text-gray-500 dark:text-gray-400">
              Platform or campaign this conversion belongs to.
            </p>
            <select
              value={offerId}
              onChange={(e) => setOfferId(e.target.value)}
              className="focus:ring-brand-500/10 mt-1 h-11 w-full rounded-lg border border-gray-200 bg-transparent px-4 py-2.5 text-sm text-gray-800 focus:ring-3 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-white/90"
            >
              {OFFER_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label>
              User ID <span className="text-error-500">*</span>
            </Label>
            <p className="mt-0.5 mb-1 text-xs text-gray-500 dark:text-gray-400">
              The user who made the purchase or action.
            </p>
            <Input
              placeholder="e.g. u1 or user ID"
              type="text"
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
              className="mt-1"
              required
            />
          </div>
          <div>
            <Label>
              Order ID <span className="text-error-500">*</span>
            </Label>
            <p className="mt-0.5 mb-1 text-xs text-gray-500 dark:text-gray-400">
              Required merchant order ID. It prevents duplicate cashback when a
              provider later reports the same purchase.
            </p>
            <Input
              placeholder="e.g. order_001"
              type="text"
              value={orderId}
              onChange={(e) => setOrderId(e.target.value)}
              className="mt-1"
              required
            />
          </div>
          <div>
            <Label>
              Sale amount <span className="text-error-500">*</span>
            </Label>
            <p className="mt-0.5 mb-1 text-xs text-gray-500 dark:text-gray-400">
              Total sale or transaction amount before commission.
            </p>
            <Input
              placeholder="0.00"
              type="number"
              step="0.01"
              min="0"
              value={saleAmount}
              onChange={(e) => setSaleAmount(e.target.value)}
              className="mt-1"
              required
            />
          </div>
          <div>
            <Label>
              Payout <span className="text-error-500">*</span>
            </Label>
            <p className="mt-0.5 mb-1 text-xs text-gray-500 dark:text-gray-400">
              Gross affiliate payout before the system fee and any Max cap. It
              is not the member&apos;s net wallet credit.
            </p>
            <Input
              placeholder="0.00"
              type="number"
              step="0.01"
              min="0"
              value={payout}
              onChange={(e) => setPayout(e.target.value)}
              className="mt-1"
              required
            />
          </div>
          <div>
            <Label>Currency</Label>
            <p className="mt-0.5 mb-1 text-xs text-gray-500 dark:text-gray-400">
              Currency for sale amount and payout.
            </p>
            <select
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
              className="focus:ring-brand-500/10 mt-1 h-11 w-full rounded-lg border border-gray-200 bg-transparent px-4 py-2.5 text-sm text-gray-800 focus:ring-3 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-white/90"
            >
              <option value="THB">THB</option>
              <option value="USD">USD</option>
            </select>
          </div>
          <div>
            <Label>Status</Label>
            <p className="mt-0.5 mb-1 text-xs text-gray-500 dark:text-gray-400">
              Always created as <strong>pending</strong>. An approved conversion
              can affect withdrawable balance. This screen records the row but
              does not approve it, and provider sync is not approval.
            </p>
          </div>
          <div className="sm:col-span-2">
            <Label>Remark</Label>
            <p className="mt-0.5 mb-1 text-xs text-gray-500 dark:text-gray-400">
              Optional note for internal reference (e.g. source or reason).
            </p>
            <Input
              placeholder="Optional note or remark"
              type="text"
              value={remark}
              onChange={(e) => setRemark(e.target.value)}
              className="mt-1"
            />
          </div>
        </div>
        <div className="mt-6 flex flex-wrap gap-3">
          <button
            type="submit"
            disabled={submitting}
            className="border-brand-500 bg-brand-500 shadow-theme-xs hover:bg-brand-600 dark:border-brand-500 dark:bg-brand-500 dark:hover:bg-brand-600 rounded-lg border px-5 py-2.5 text-sm font-medium text-white disabled:opacity-60"
          >
            {submitting ? "Adding…" : "Add conversion"}
          </button>
          <button
            type="button"
            onClick={() => router.push("/conversion")}
            className="shadow-theme-xs rounded-lg border border-gray-300 bg-white px-5 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
          >
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}
