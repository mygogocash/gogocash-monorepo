"use client";

import type { NotificationCampaign } from "@gogocash/contracts";
import { useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { marketDisplayName } from "@/lib/marketFilter";

import BilingualFields from "../ui/BilingualFields";
import Button from "../ui/Button";
import ChipsInput from "../ui/ChipsInput";
import ConfirmDialog from "../ui/ConfirmDialog";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import {
  CAMPAIGN_LANGUAGES,
  EMPTY_CAMPAIGN_DRAFT,
  audienceKey,
  campaignInput,
  draftAudience,
  draftOf,
  draftProblems,
  isWriteRefused,
  membersLine,
  savedLine,
  scheduleDialog,
  sendAtIso,
  serverWords,
  unconfirmedSaveLine,
  type CampaignDraft,
  type ChannelKey,
} from "./campaignsModel";
import { useCountRecipients, type CampaignWrites } from "./useCampaignsData";

type Props = {
  /** The campaign being edited, or null for a new one. */
  campaign: NotificationCampaign | null;
  market: string;
  inboxEnabled: boolean;
  busy: boolean;
  writing: boolean;
  writes: CampaignWrites;
  onClose: () => void;
  onDone: (text: string) => void;
};

const CHANNELS: readonly { key: ChannelKey; label: string }[] = [
  { key: "push", label: "Push" },
  { key: "email", label: "Email" },
  { key: "inbox", label: "In-app" },
];

const MUTED = "text-ggc-body text-ggc-ink-muted m-0";

/**
 * Board 1B, New campaign (and Edit), in the 440px side panel (D-b): the
 * drawn fields, Count who gets it for the number only (D-h), and two saves
 * that never send (D-g). The page mounts it fresh for every opening.
 */
export default function NewCampaignPanel({
  campaign,
  market,
  inboxEnabled,
  busy,
  writing,
  writes,
  onClose,
  onDone,
}: Props) {
  const lockId = useId();
  const [nowMs] = useState(() => Date.now());
  const [draft, setDraft] = useState<CampaignDraft>(() =>
    campaign ? draftOf(campaign) : EMPTY_CAMPAIGN_DRAFT,
  );
  const count = useCountRecipients(market);
  const [counted, setCounted] = useState<{ key: string; value: number } | null>(
    null,
  );
  const [countError, setCountError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  // In-app was unticked here while the API had it off: the box stays free
  // for the rest of this opening, so it never turns off under the pointer
  // and can be ticked back (#5265 review, L1).
  const [releasedInApp, setReleasedInApp] = useState(false);
  // A second press that lands before the page re-renders must not save
  // twice: the ref drops it at once, and `saving` draws the save buttons and
  // the question off until the server answers.
  const submitting = useRef(false);
  const [saving, setSaving] = useState(false);
  const errorRef = useRef<HTMLParagraphElement>(null);

  // A failed save in the panel turns its buttons off while the list is read
  // again, so focus goes to the words, never the page body (rule 8).
  useEffect(() => {
    if (saveError && !asking) errorRef.current?.focus();
  }, [saveError, asking]);

  // The campaign being edited was saved with In-app (#5265).
  const savedInApp = (campaign?.channels ?? []).includes("inbox");
  const audience = draftAudience(draft);
  const key = audienceKey(audience, market);
  const fresh = counted !== null && counted.key === key ? counted.value : null;
  const forDraft = draftProblems(draft, {
    nowMs,
    schedule: false,
    counted: fresh !== null,
  });
  const forApproval = draftProblems(draft, {
    nowMs,
    schedule: true,
    counted: fresh !== null,
  });
  const question = scheduleDialog(
    draft.name.trim(),
    fresh ?? 0,
    sendAtIso(draft),
  );

  function patch(next: Partial<CampaignDraft>) {
    setSaveError(null);
    setDraft((current) => ({ ...current, ...next }));
  }

  function countNow() {
    setCountError(null);
    count.mutate(audience, {
      onSuccess: (answer) => setCounted({ key, value: answer.recipient_count }),
      onError: (error) => setCountError(serverWords(error)),
    });
  }

  function save(mode: "draft" | "approval") {
    if (submitting.current) return;
    const problems = draftProblems(draft, {
      nowMs: Date.now(),
      schedule: mode === "approval",
      counted: fresh !== null,
    });
    if (problems.length > 0) {
      // A problem found as the press lands ("Pick a send time after now.")
      // must show afresh each time, so the same words are read out again: the
      // old line leaves the page before the new one is drawn (#5265, L4).
      // Two plain updates in one press would batch into no change at all.
      flushSync(() => setSaveError(null));
      setSaveError(problems[0]);
      return;
    }
    submitting.current = true;
    setSaving(true);
    // A retry that fails with the same words must show them afresh, so they
    // are read out again and take focus (#5265 review, L2).
    setSaveError(null);
    const name = draft.name.trim();
    writes.save.mutate(
      {
        id: campaign?.id ?? null,
        input: campaignInput(draft, {
          schedule: mode === "approval",
          count: fresh ?? undefined,
        }),
      },
      {
        onSuccess: (saved) => onDone(savedLine(saved, mode)),
        onError: (error) => {
          // A refusal saved nothing: the server's words, in the question
          // when one is open. With no clear answer the save may have landed
          // (#5265): the question closes, so the list beside the panel can be
          // checked, and the panel says so.
          if (isWriteRefused(error)) {
            setSaveError(serverWords(error));
            return;
          }
          setAsking(false);
          setSaveError(unconfirmedSaveLine(name, campaign === null));
        },
        onSettled: () => {
          submitting.current = false;
          setSaving(false);
        },
      },
    );
  }

  function sendForApproval() {
    // A dated save arms the scheduler, so it asks first (D-g).
    if (draft.sendAt) {
      setSaveError(null);
      setAsking(true);
      return;
    }
    save("approval");
  }

  return (
    <>
      <DetailPanel
        open
        title={campaign ? "Edit campaign" : "New campaign"}
        density="roomy"
        closeLabel={campaign ? "Close edit campaign" : "Close new campaign"}
        recordId={campaign?.id ?? "new"}
        onClose={onClose}
        footer={
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              disabled={busy || saving || forDraft.length > 0}
              onClick={() => save("draft")}
            >
              Save draft
            </Button>
            <Button
              disabled={busy || saving || forApproval.length > 0}
              onClick={sendForApproval}
            >
              Send for approval
            </Button>
          </div>
        }
      >
        <FormField
          label="Internal name"
          value={draft.name}
          help="Only admins see it."
          disabled={writing}
          onChange={(event) => patch({ name: event.target.value })}
        />
        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="text-ggc-caption text-ggc-ink-muted mb-1">
            Send by
          </legend>
          <div className="flex flex-col gap-1.5">
            {CHANNELS.map((channel) => {
              // In-app cannot be newly ticked while the API has it off. A
              // box ticked when the switch went off (saved with In-app, or
              // ticked here before) can be unticked, to send by push or
              // email only, and ticked back, so it never turns off under the
              // pointer (focus would fall to the page body) (#5265).
              const offInApp = channel.key === "inbox" && !inboxEnabled;
              const locked =
                offInApp &&
                !savedInApp &&
                !releasedInApp &&
                !draft.channels.inbox;
              return (
                <label
                  key={channel.key}
                  className="text-ggc-body text-ggc-ink flex items-center gap-2"
                >
                  <input
                    type="checkbox"
                    className="accent-ggc-accent mt-px size-4.5 shrink-0 cursor-pointer disabled:cursor-not-allowed"
                    checked={draft.channels[channel.key]}
                    disabled={locked || writing}
                    aria-describedby={offInApp ? lockId : undefined}
                    onChange={(event) => {
                      if (offInApp && !event.target.checked) {
                        setReleasedInApp(true);
                      }
                      patch({
                        channels: {
                          ...draft.channels,
                          [channel.key]: event.target.checked,
                        },
                      });
                    }}
                  />
                  {channel.label}
                </label>
              );
            })}
            {inboxEnabled ? null : (
              <p
                id={lockId}
                className="text-ggc-caption text-ggc-ink-muted m-0"
              >
                {savedInApp
                  ? "Locked until the legal review. This campaign was saved with In-app: you can untick it to send by push or email only."
                  : draft.channels.inbox || releasedInApp
                    ? "Locked until the legal review. In-app was ticked here before it was switched off: you can untick it, and tick it back while this panel is open."
                    : "Locked until the legal review"}
              </p>
            )}
          </div>
        </fieldset>
        <BilingualFields
          label="Title"
          hint="Members read it first. English is required."
          languages={CAMPAIGN_LANGUAGES}
          value={draft.title}
          disabled={writing}
          onChange={(title) => patch({ title })}
        />
        <BilingualFields
          label="Message"
          languages={CAMPAIGN_LANGUAGES}
          value={draft.message}
          multiline
          rows={4}
          disabled={writing}
          onChange={(message) => patch({ message })}
        />
        <ChipsInput
          label="Countries"
          values={draft.countries}
          placeholder="TH"
          hint={`Country codes such as TH. Leave empty for every member in ${marketDisplayName(market)}.`}
          disabled={writing}
          onChange={(countries) => patch({ countries })}
        />
        <ChipsInput
          label="Membership tiers"
          values={draft.tiers}
          placeholder="gogopass"
          hint="Tiers as the app stores them, such as gogopass. Leave empty for every tier."
          disabled={writing}
          onChange={(tiers) => patch({ tiers })}
        />
        <FormField
          label="Opens in the app"
          optional
          value={draft.path}
          placeholder="/wallet"
          help="A page in the app that starts with /, such as /wallet."
          disabled={writing}
          onChange={(event) => patch({ path: event.target.value })}
        />
        <FormField
          label="Send at"
          optional
          type="datetime-local"
          value={draft.sendAt}
          help="Bangkok time. Save draft keeps no time; Send for approval saves it."
          disabled={writing}
          onChange={(event) => patch({ sendAt: event.target.value })}
        />
        <DetailPanelSection title="Who gets it">
          <p className={MUTED}>
            {fresh !== null
              ? `${membersLine(fresh)} get it.`
              : counted !== null
                ? "The audience changed. Count again."
                : "Count who gets it to see the number."}
          </p>
          {countError ? (
            <p role="alert" className="text-ggc-body text-ggc-danger m-0">
              {countError}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              disabled={busy || count.isPending}
              onClick={countNow}
            >
              Count who gets it
            </Button>
          </div>
        </DetailPanelSection>
        {campaign?.approved_by ? (
          <p className={MUTED}>
            Saving clears the second admin&apos;s approval.
          </p>
        ) : null}
        <p className={MUTED}>Saving never sends.</p>
        {forApproval.length > 0 ? (
          <div className="flex flex-col gap-0.5">
            <p className="text-ggc-caption text-ggc-ink-muted m-0">
              Still to do
            </p>
            <ul className="text-ggc-body text-ggc-ink m-0 flex list-disc flex-col gap-0.5 pl-5 tabular-nums">
              {forApproval.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {saveError && !asking ? (
          <p
            ref={errorRef}
            role="alert"
            tabIndex={-1}
            className="text-ggc-body text-ggc-danger m-0"
          >
            {saveError}
          </p>
        ) : null}
      </DetailPanel>
      <ConfirmDialog
        open={asking}
        title={question.title}
        consequence={question.consequence}
        confirmLabel={question.confirmLabel}
        tone={question.tone}
        busy={busy || saving}
        error={asking ? saveError : null}
        onConfirm={() => save("approval")}
        onCancel={() => setAsking(false)}
      />
    </>
  );
}
