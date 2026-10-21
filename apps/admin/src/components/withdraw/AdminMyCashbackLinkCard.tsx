"use client";

import { FormEvent, useState } from "react";
import toast from "react-hot-toast";

import Input from "@/components/form/input/InputField";
import Label from "@/components/form/Label";
import { usePermissions } from "@/hooks/usePermissions";
import {
  requestAdminMyCashbackClaim,
  verifyAdminMyCashbackClaim,
  type AdminMyCashbackClaimChannel,
} from "@/lib/api/adminMyCashbackClaimApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";
import {
  MOCK_CLAIM_OTP,
  mockMyCashbackContactForUserId,
} from "@/lib/mockMyCashbackContact";

type Props = {
  userId: string;
  linked: boolean;
  onLinked?: () => void;
  showMockOtpHint?: boolean;
};

export default function AdminMyCashbackLinkCard({
  userId,
  linked,
  onLinked,
  showMockOtpHint = false,
}: Props) {
  const { apiRole, can, isHq } = usePermissions();
  // Mirrors the API: `@Roles('approver')` + `withdraw:approve`, rank first.
  // Super Admin and Admin pass on rank (they no longer list withdraw:approve,
  // #3113); a custom role needs the permission; the Accountant ranks as viewer.
  const canClaim = meetsApiRoleFloor(apiRole, "approver", () =>
    can("withdraw:approve"),
  );
  const mockContact = showMockOtpHint
    ? mockMyCashbackContactForUserId(userId)
    : null;
  const [channel, setChannel] = useState<AdminMyCashbackClaimChannel>("email");
  const [target, setTarget] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState<"idle" | "sending" | "verifying">("idle");

  if (linked || !isHq || !canClaim || !userId) {
    return null;
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    if (!target.trim()) {
      toast.error("Enter the MyCashback email or phone.");
      return;
    }
    setBusy("sending");
    try {
      const result = await requestAdminMyCashbackClaim({
        userId,
        channel,
        target: target.trim(),
      });
      toast.success(
        showMockOtpHint
          ? `${result.message} Enter OTP: ${MOCK_CLAIM_OTP} (mock)`
          : result.message,
      );
    } catch (error) {
      toast.error(
        getApiErrorMessage(
          error,
          "Couldn't send the verification code. Try again.",
        ),
      );
    } finally {
      setBusy("idle");
    }
  }

  async function verify(event: FormEvent) {
    event.preventDefault();
    if (!target.trim() || !code.trim()) {
      toast.error("Enter the contact and the 6-digit code.");
      return;
    }
    setBusy("verifying");
    try {
      const result = await verifyAdminMyCashbackClaim({
        userId,
        channel,
        target: target.trim(),
        code: code.trim(),
      });
      if (result.linked.length > 0) {
        toast.success("MyCashback account linked.");
        onLinked?.();
      } else if (result.alreadyLinked.length > 0) {
        toast.success(
          "That MyCashback account is already linked to this user.",
        );
        onLinked?.();
      } else if (result.conflicted.length > 0) {
        toast.error(
          "That MyCashback account is already linked to a different user.",
        );
      } else {
        toast.error("No MyCashback account was linked.");
      }
    } catch (error) {
      toast.error(
        getApiErrorMessage(error, "Couldn't verify the code. Try again."),
      );
    } finally {
      setBusy("idle");
    }
  }

  return (
    <div className="rounded-lg border border-gray-200 bg-white/80 p-4 dark:border-gray-800 dark:bg-white/[0.03]">
      <h4 className="mb-1 text-xs font-semibold tracking-wide text-gray-500 uppercase dark:text-gray-400">
        Link MyCashback account
      </h4>
      <p className="mb-4 text-sm text-gray-500 dark:text-gray-400">
        Send a code to the email stored on the MyCashback account — not the
        GoGoCash profile fields above. Phone is a lookup only: the code is
        emailed, SMS is not available. HQ admin-only.
      </p>
      {mockContact ? (
        <p className="mb-4 text-xs text-amber-800 dark:text-amber-300">
          Mock: {mockContact.email} or {mockContact.phone}. OTP {MOCK_CLAIM_OTP}
          .
        </p>
      ) : null}
      <form className="flex flex-col gap-3" onSubmit={(e) => void verify(e)}>
        <fieldset className="flex gap-4">
          <legend className="sr-only">Contact channel</legend>
          {(["email", "phone"] as const).map((value) => (
            <label
              key={value}
              className="flex items-center gap-2 text-sm text-gray-800 dark:text-gray-200"
            >
              <input
                type="radio"
                name="mycashback-claim-channel"
                value={value}
                checked={channel === value}
                onChange={() => {
                  setChannel(value);
                  setCode("");
                }}
              />
              {value === "email" ? "Email" : "Phone"}
            </label>
          ))}
        </fieldset>
        <div>
          <Label htmlFor="wd-mcb-claim-target">
            {channel === "email" ? "MyCashback email" : "MyCashback phone"}
          </Label>
          <Input
            id="wd-mcb-claim-target"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            placeholder={
              channel === "email" ? "name@example.com" : "0812345678"
            }
            className="h-11"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy !== "idle"}
            onClick={(e) => void send(e)}
            className="border-brand-600 text-brand-600 hover:bg-brand-50 dark:border-brand-500 dark:text-brand-400 dark:hover:bg-brand-950/40 rounded-lg border bg-white px-3 py-1.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50 dark:bg-gray-900"
          >
            {busy === "sending" ? "Sending…" : "Send OTP"}
          </button>
          <Input
            id="wd-mcb-claim-code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder="OTP"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            className="h-9 w-28 font-mono text-sm"
          />
          <button
            type="submit"
            disabled={busy !== "idle"}
            className="rounded-lg border border-gray-300 bg-gray-50 px-3 py-1.5 text-xs font-medium text-gray-800 hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:bg-white/[0.02] dark:text-gray-200 dark:hover:bg-gray-700"
          >
            {busy === "verifying" ? "Verifying…" : "Link"}
          </button>
        </div>
      </form>
    </div>
  );
}
