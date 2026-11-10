"use client";

import { useState, type FormEvent } from "react";
import toast from "react-hot-toast";

import { usePermissions } from "@/hooks/usePermissions";
import {
  requestAdminMyCashbackClaim,
  verifyAdminMyCashbackClaim,
  type AdminMyCashbackClaimChannel,
} from "@/lib/api/adminMyCashbackClaimApi";
import { MOCK_CLAIM_OTP } from "@/lib/mockMyCashbackContact";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";

import Button from "../ui/Button";
import ErrorLine from "../ui/ErrorLine";
import { focusLabeled } from "../ui/focusLabeled";

import {
  DrillBlock,
  FORM_BOX,
  FORM_CONTROL as CONTROL,
  FORM_FIELD as LABEL,
  FORM_LABEL as LABEL_TEXT,
} from "./MemberDrill";

/**
 * The board's "Link MyCashback account" block (MemberC, profile): find the
 * legacy account by email or phone, send a code to its email, then link.
 * The same rules as the classic page's card: HQ only, approver and above,
 * hidden once an account is linked.
 */
export default function MemberLinkForm({
  userId,
  linked,
  showMockOtpHint,
  listHref,
  onLinked,
}: {
  userId: string;
  linked: boolean;
  showMockOtpHint: boolean;
  listHref?: string;
  onLinked: () => void;
}) {
  const { apiRole, can, isHq } = usePermissions();
  // Mirrors the API: `@Roles('approver')` + `withdraw:approve`, rank first.
  const canClaim = meetsApiRoleFloor(apiRole, "approver", () =>
    can("withdraw:approve"),
  );
  const [channel, setChannel] = useState<AdminMyCashbackClaimChannel>("email");
  const [target, setTarget] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState<"idle" | "sending" | "verifying">("idle");
  const [sendFailure, setSendFailure] = useState<unknown>(null);
  const [verifyFailure, setVerifyFailure] = useState<unknown>(null);

  if (linked || !isHq || !canClaim || !userId) return null;

  async function send() {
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
      setSendFailure(null);
      toast.success(
        showMockOtpHint
          ? `${result.message} Enter OTP: ${MOCK_CLAIM_OTP} (mock)`
          : result.message,
      );
    } catch (error) {
      setSendFailure(error);
    } finally {
      setBusy("idle");
    }
  }

  async function verifyClaim() {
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
      setVerifyFailure(null);
      if (result.linked.length > 0) {
        toast.success("MyCashback account linked.");
        onLinked();
      } else if (result.alreadyLinked.length > 0) {
        toast.success(
          "That MyCashback account is already linked to this user.",
        );
        onLinked();
      } else if (result.conflicted.length > 0) {
        toast.error(
          "That MyCashback account is already linked to a different user.",
        );
      } else {
        toast.error("No MyCashback account was linked.");
      }
    } catch (error) {
      setVerifyFailure(error);
    } finally {
      setBusy("idle");
    }
  }

  function verify(event: FormEvent) {
    event.preventDefault();
    void verifyClaim();
  }

  const byEmail = channel === "email";
  const fields = {
    target: byEmail ? "MyCashback email" : "MyCashback phone",
    code: "Code",
  };
  const focusField = (field: string) => {
    const label = fields[field as keyof typeof fields];
    if (label) focusLabeled(label);
  };
  return (
    <DrillBlock
      title="Link MyCashback account"
      desc="Shown only when no MyCashback account is linked (HQ admins, approver and above). The code goes to the email on the MyCashback account; SMS isn't available."
    >
      <form onSubmit={(event) => void verify(event)} className={FORM_BOX}>
        <label className={`${LABEL} flex-[0_1_140px]`}>
          <span className={LABEL_TEXT}>Find by</span>
          <select
            value={channel}
            onChange={(event) => {
              setChannel(event.target.value as AdminMyCashbackClaimChannel);
              setCode("");
            }}
            className={`${CONTROL} px-2.5`}
          >
            <option value="email">Email</option>
            <option value="phone">Phone</option>
          </select>
        </label>
        <label className={`${LABEL} flex-[1_1_240px]`}>
          <span className={LABEL_TEXT}>
            {byEmail ? "MyCashback email" : "MyCashback phone"}
          </span>
          <input
            type={byEmail ? "email" : "tel"}
            value={target}
            onChange={(event) => setTarget(event.target.value)}
            placeholder={byEmail ? "name@example.com" : "0812345678"}
            className={`${CONTROL} px-3`}
          />
        </label>
        <label className={`${LABEL} flex-[0_1_120px]`}>
          <span className={LABEL_TEXT}>Code</span>
          <input
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(event) => setCode(event.target.value)}
            placeholder="OTP"
            className={`${CONTROL} px-3`}
          />
        </label>
        <span className="flex flex-wrap gap-2 self-end">
          <Button
            variant="secondary"
            size="md"
            disabled={busy !== "idle"}
            onClick={() => void send()}
          >
            {busy === "sending" ? "Sending…" : "Send OTP"}
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="md"
            disabled={busy !== "idle"}
          >
            {busy === "verifying" ? "Verifying…" : "Link"}
          </Button>
        </span>
      </form>
      <ErrorLine
        error={sendFailure}
        op="write"
        about="Could not send a code to this MyCashback account."
        fields={fields}
        onFixField={focusField}
        onRetry={() => void send()}
        onReload={() => void send()}
        listHref={listHref}
      />
      <ErrorLine
        error={verifyFailure}
        op="write"
        about="Could not link this MyCashback account."
        fields={fields}
        onFixField={focusField}
        onRetry={() => void verifyClaim()}
        onReload={() => void verifyClaim()}
        listHref={listHref}
      />
    </DrillBlock>
  );
}
