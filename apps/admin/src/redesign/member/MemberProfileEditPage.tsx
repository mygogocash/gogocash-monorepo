"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, type ReactNode } from "react";
import toast from "react-hot-toast";

import { updateWithdrawUserProfile } from "@/lib/api/withdrawUserContactApi";
import { isDirty } from "@/lib/isDirty";
import {
  buildWithdrawUserContactSavePlan,
  ensureUserContactRows,
  genderSelectOptions,
  profileFieldForSave,
  usernameForSave,
  type WithdrawUserEditDraft,
} from "@/lib/withdrawUserContactState";

import Button, { ButtonLink } from "../ui/Button";
import ErrorLine from "../ui/ErrorLine";
import { CopyButton } from "../ui/IdCopy";
import Notice from "../ui/Notice";

import MemberContactRows from "./MemberContactRows";
import {
  DrillBlock,
  DrillHeader,
  FORM_BOX,
  FORM_CONTROL,
  FORM_FIELD,
  FORM_LABEL,
} from "./MemberDrill";
import { birthTextToIso, profileEditStart } from "./memberEdit";
import type { MemberLinks } from "./memberLinks";
import type { MemberChip, MemberUser } from "./memberModel";
import PageContainer from "../ui/PageContainer";

/** What a save sends, so Save stays off until one of these changes. */
function contactValues(rows: WithdrawUserEditDraft["emailRows"]): string[] {
  return ensureUserContactRows(rows)
    .map((row) => row.value.trim())
    .filter(Boolean);
}

function Field({
  label,
  share,
  help,
  children,
}: {
  label: string;
  /** The field's share of the row, as the board sets it. */
  share: string;
  help?: string;
  children: (id: string, helpId: string | undefined) => ReactNode;
}) {
  const id = useId();
  const helpId = help ? `${id}-help` : undefined;
  return (
    <div className={`${FORM_FIELD} ${share}`}>
      <label htmlFor={id} className={FORM_LABEL}>
        {label}
      </label>
      {children(id, helpId)}
      {help ? (
        <span id={helpId} className="text-ggc-caption text-ggc-danger">
          {help}
        </span>
      ) : null}
    </div>
  );
}

/** Board 2B, "Edit profile details" (MemberC, profileEdit view). */
export default function MemberProfileEditPage({
  user,
  userId,
  chip,
  deleted,
  links,
  showMockOtpHint,
}: {
  user: MemberUser;
  userId: string;
  chip: MemberChip;
  deleted: boolean;
  links: MemberLinks;
  showMockOtpHint: boolean;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [start] = useState(() => profileEditStart(user));
  const [draft, setDraft] = useState(start.draft);
  const [birthText, setBirthText] = useState(start.birthText);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<unknown>(null);
  const usernameRef = useRef<HTMLInputElement>(null);
  const genderRef = useRef<HTMLSelectElement>(null);
  const birthRef = useRef<HTMLInputElement>(null);

  // #5361: an untouched birth date is neither checked nor sent, so a stored
  // date that does not exist (1994-02-30) cannot hold a save of other fields.
  const birthdate =
    birthText === start.birthText
      ? start.draft.birthdate
      : birthTextToIso(birthText);
  const plan = buildWithdrawUserContactSavePlan(
    draft,
    start.initialEmails,
    start.initialMobiles,
  );
  const username = usernameForSave(start.draft.fullName, draft.fullName);
  // #5361: sent only when changed; the starting birth date is a lossy copy.
  const gender = profileFieldForSave(start.draft.gender, draft.gender);
  const birthdateToSave =
    birthdate === null
      ? undefined
      : profileFieldForSave(start.draft.birthdate, birthdate);
  const baseline = {
    emails: contactValues(start.draft.emailRows),
    mobiles: contactValues(start.draft.mobileRows),
    fullName: start.draft.fullName,
    gender: start.draft.gender,
    birthdate: start.draft.birthdate,
  };
  const changed = isDirty(
    {
      emails: plan.emails ?? baseline.emails,
      mobiles: plan.mobiles ?? baseline.mobiles,
      fullName: username ?? baseline.fullName,
      gender: draft.gender,
      birthdate: birthdate ?? baseline.birthdate,
    },
    baseline,
  );
  const canSave =
    changed && birthdate !== null && !saving && !deleted && Boolean(userId);

  async function save() {
    if (!canSave || birthdate === null) return;
    setSaveError(null);
    setSaving(true);
    try {
      await updateWithdrawUserProfile({
        userId,
        ...(plan.emails !== undefined ? { emails: plan.emails } : {}),
        ...(plan.mobiles !== undefined ? { mobiles: plan.mobiles } : {}),
        ...(username !== undefined ? { fullName: username } : {}),
        ...(gender !== undefined ? { gender } : {}),
        ...(birthdateToSave !== undefined
          ? { birthdate: birthdateToSave }
          : {}),
      });
      void queryClient.invalidateQueries({
        queryKey: ["getWithdrawDetail", userId],
      });
      const deferred = plan.deferredChannels
        .map((channel) => (channel === "mobile" ? "phone" : channel))
        .join(" and ");
      toast.success(
        deferred
          ? `Changes saved. Unverified ${deferred} changes were not saved.`
          : "Changes saved.",
      );
      router.push(links.profile);
    } catch (error) {
      setSaveError(error);
    } finally {
      setSaving(false);
    }
  }

  const rowProps = { userId, draft, setDraft, showMockOtpHint };
  return (
    <PageContainer width="reading" gap="tight">
      <DrillHeader
        backHref={links.profile}
        backLabel="Profile details"
        title="Edit profile details"
        chip={chip}
        action={
          <ButtonLink href={links.profile} variant="secondary" size="header">
            Cancel
          </ButtonLink>
        }
      />
      <div className="flex flex-col gap-6">
        {plan.deferredChannels.length > 0 ? (
          <Notice tone="rule">
            Unverified email or phone changes will not be saved. You can still
            save other profile fields and verified contact changes.
          </Notice>
        ) : null}
        <DrillBlock
          title="User ID"
          desc="User ID can't be changed from this screen."
        >
          <div className="border-ggc-line rounded-ggc-xl flex flex-col gap-0.5 border py-2.5 pr-2 pl-4">
            {/* As KeyValueList draws a row (#5707): the label stacks over
                the value below 400px, and the copy column is 44px, the copy
                button's phone size, below 768px. */}
            <div className="grid min-h-9 grid-cols-1 items-center gap-x-3 gap-y-0.5 min-[400px]:grid-cols-[170px_minmax(0,1fr)]">
              <span className="text-ggc-body text-ggc-ink-muted">User ID</span>
              <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_28px] items-center gap-3 max-md:grid-cols-[minmax(0,1fr)_44px]">
                <span className="font-ggc-mono text-ggc-id-body text-ggc-ink min-w-0 [overflow-wrap:anywhere]">
                  {userId || "—"}
                </span>
                {userId ? (
                  <CopyButton value={userId} label="Copy user ID" size={28} />
                ) : null}
              </div>
            </div>
          </div>
        </DrillBlock>
        <MemberContactRows
          kind="email"
          initial={start.initialEmails}
          channelVerified={user.emailVerified === true}
          listHref={links.hub}
          {...rowProps}
        />
        <MemberContactRows
          kind="mobile"
          initial={start.initialMobiles}
          channelVerified={user.phoneVerified === true}
          listHref={links.hub}
          {...rowProps}
        />
        <DrillBlock title="Name and birth date">
          <form
            className={FORM_BOX}
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <Field label="Username" share="flex-[1_1_240px]">
              {(id) => (
                <input
                  id={id}
                  ref={usernameRef}
                  type="text"
                  autoComplete="off"
                  maxLength={200}
                  value={draft.fullName}
                  onChange={(event) =>
                    setDraft((d) => ({ ...d, fullName: event.target.value }))
                  }
                  className={`${FORM_CONTROL} px-3`}
                />
              )}
            </Field>
            <Field label="Gender" share="flex-[0_1_200px]">
              {(id) => (
                <select
                  id={id}
                  ref={genderRef}
                  value={draft.gender}
                  onChange={(event) =>
                    setDraft((d) => ({ ...d, gender: event.target.value }))
                  }
                  className={`${FORM_CONTROL} px-2.5`}
                >
                  <option value="">Select gender</option>
                  {genderSelectOptions(start.draft.gender).map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field
              label="Birth date"
              share="flex-[0_1_180px]"
              help={
                birthdate === null
                  ? "Use dd/mm/yyyy, e.g. 12/05/1994."
                  : undefined
              }
            >
              {(id, helpId) => (
                <input
                  id={id}
                  ref={birthRef}
                  type="text"
                  inputMode="numeric"
                  autoComplete="bday"
                  placeholder="dd/mm/yyyy"
                  aria-invalid={birthdate === null ? true : undefined}
                  aria-describedby={helpId}
                  value={birthText}
                  onChange={(event) => setBirthText(event.target.value)}
                  className={`${FORM_CONTROL} px-3 ${
                    birthdate === null
                      ? "border-ggc-danger ring-ggc-danger ring-1"
                      : ""
                  }`}
                />
              )}
            </Field>
            <span className="flex flex-wrap gap-2 self-end">
              <ButtonLink href={links.profile} variant="secondary" size="md">
                Cancel
              </ButtonLink>
              <Button
                type="submit"
                variant="primary"
                size="md"
                disabled={!canSave}
              >
                {saving ? "Saving…" : "Save changes"}
              </Button>
            </span>
          </form>
          <ErrorLine
            error={saveError}
            op="write"
            about="Could not save these profile changes."
            fields={{
              fullName: "Username",
              username: "Username",
              gender: "Gender",
              birthdate: "Birth date",
            }}
            onFixField={(field) => {
              if (field === "fullName" || field === "username") {
                usernameRef.current?.focus();
              } else if (field === "gender") {
                genderRef.current?.focus();
              } else if (field === "birthdate") {
                birthRef.current?.focus();
              }
            }}
            onRetry={canSave ? () => void save() : undefined}
            onReload={canSave ? () => void save() : undefined}
            listHref={links.hub}
          />
        </DrillBlock>
      </div>
    </PageContainer>
  );
}
