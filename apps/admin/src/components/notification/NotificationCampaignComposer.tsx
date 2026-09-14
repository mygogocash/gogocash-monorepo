"use client";
import { ADMIN_DATETIME_VALUE_FORMAT } from "@/lib/adminDateTimeFormat";
import DatePicker from "@/components/form/date-picker";

import {
  MAX_NOTIFICATION_CAMPAIGN_BODY_LENGTH,
  MAX_NOTIFICATION_CAMPAIGN_NAME_LENGTH,
  MAX_NOTIFICATION_CAMPAIGN_TITLE_LENGTH,
  NOTIFICATION_CAMPAIGN_BATCH_SIZE,
  type NotificationCampaign,
  type NotificationCampaignAudience,
  type NotificationCampaignEmailRow,
  type NotificationCampaignInput,
  type NotificationCampaignStatus,
} from "@gogocash/contracts";
import { usePathname, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";

import CmsMarketScopeBar from "@/components/market/CmsMarketScopeBar";
import Button from "@/components/ui/button/Button";
import { usePermissions } from "@/hooks/usePermissions";
import { devApiError } from "@/lib/devConsole";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { parseMarketFilter } from "@/lib/marketFilter";
import {
  cancelNotificationCampaign,
  createNotificationCampaign,
  fetchAdminNotificationCampaigns,
  previewNotificationCampaignAudience,
  sendNotificationCampaign,
  updateNotificationCampaign,
} from "@/lib/notificationCampaignApi";

/** Statuses whose copy and audience may still be edited. */
const EDITABLE: readonly NotificationCampaignStatus[] = [
  "draft",
  "scheduled",
  "review_required",
];

const STATUS_LABELS: Record<NotificationCampaignStatus, string> = {
  draft: "Draft",
  scheduled: "Scheduled",
  review_required: "Review required",
  sending: "Sending",
  sent: "Sent",
  cancelled: "Cancelled",
};

type ChannelMode = "push" | "email" | "both";

type Draft = {
  name: string;
  titleEn: string;
  bodyEn: string;
  titleTh: string;
  bodyTh: string;
  titleVi: string;
  bodyVi: string;
  countries: string;
  tiers: string;
  path: string;
  scheduledAt: string;
  channelMode: ChannelMode;
};

const EMPTY_DRAFT: Draft = {
  name: "",
  titleEn: "",
  bodyEn: "",
  titleTh: "",
  bodyTh: "",
  titleVi: "",
  bodyVi: "",
  countries: "",
  tiers: "",
  path: "",
  scheduledAt: "",
  channelMode: "push",
};

function channelModeOf(
  channels: NotificationCampaign["channels"],
): ChannelMode {
  const set = new Set(channels ?? ["push"]);
  const email = set.has("email");
  const push = set.has("push") || !email;
  if (email && push) return "both";
  if (email) return "email";
  return "push";
}

function channelsOf(mode: ChannelMode): NotificationCampaign["channels"] {
  if (mode === "email") return ["email"];
  if (mode === "both") return ["push", "email"];
  return ["push"];
}

function csv(value: string): string[] {
  return value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

function draftFrom(campaign: NotificationCampaign): Draft {
  return {
    name: campaign.name,
    titleEn: campaign.copy.en?.title ?? "",
    bodyEn: campaign.copy.en?.body ?? "",
    titleTh: campaign.copy.th?.title ?? "",
    bodyTh: campaign.copy.th?.body ?? "",
    titleVi: campaign.copy.vi?.title ?? "",
    bodyVi: campaign.copy.vi?.body ?? "",
    countries: (campaign.audience.countries ?? []).join(", "),
    tiers: (campaign.audience.membership_tiers ?? []).join(", "),
    path: campaign.path ?? "",
    scheduledAt: campaign.scheduled_at?.slice(0, 16) ?? "",
    channelMode: channelModeOf(campaign.channels),
  };
}

function audienceOf(draft: Draft): NotificationCampaignAudience {
  return {
    countries: csv(draft.countries),
    membership_tiers: csv(draft.tiers),
  };
}

function persistedDraftKey(draft: Draft): string {
  return JSON.stringify({
    ...draft,
    scheduledAt: "",
  });
}

function isConflict(error: unknown): boolean {
  return (
    (error as { response?: { status?: unknown } } | null)?.response?.status ===
    409
  );
}

function inputOf(
  draft: Draft,
  expectedRecipientCount?: number,
): NotificationCampaignInput {
  const optional = (title: string, body: string) =>
    title.trim() && body.trim()
      ? { title: title.trim(), body: body.trim() }
      : undefined;

  const th = optional(draft.titleTh, draft.bodyTh);
  const vi = optional(draft.titleVi, draft.bodyVi);

  return {
    name: draft.name.trim(),
    copy: {
      en: { title: draft.titleEn.trim(), body: draft.bodyEn.trim() },
      ...(th ? { th } : {}),
      ...(vi ? { vi } : {}),
    },
    audience: audienceOf(draft),
    channels: channelsOf(draft.channelMode),
    ...(draft.path.trim() ? { path: draft.path.trim() } : {}),
    scheduled_at: draft.scheduledAt
      ? new Date(draft.scheduledAt).toISOString()
      : null,
    ...(draft.scheduledAt && expectedRecipientCount !== undefined
      ? { expected_recipient_count: expectedRecipientCount }
      : {}),
  };
}

const inputClass =
  "w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100";

/**
 * Campaign composer.
 *
 * Two things about this screen are load-bearing rather than cosmetic.
 *
 * SAVE AND SEND ARE DIFFERENT BUTTONS calling different endpoints. Saving can
 * never notify anybody, so no field, keystroke, or retry on the save path can
 * turn into a push.
 *
 * SEND REQUIRES A FRESH DRY RUN. The confirmation quotes a recipient count from
 * the same audience query the fan-out pages through, and that number travels to
 * the API, which refuses the send if the audience has since moved. A stale
 * preview therefore fails loudly instead of blasting a number nobody reviewed.
 */
export default function NotificationCampaignComposer() {
  const searchParams = useSearchParams();
  const market = parseMarketFilter(searchParams.get("market")) ?? "TH";
  return (
    <CampaignComposer
      key={market}
      market={market}
      search={searchParams.toString()}
    />
  );
}

function CampaignComposer({
  market,
  search,
}: {
  market: string;
  search: string;
}) {
  const pathname = usePathname();

  const { can } = usePermissions();
  const mayManage = can("notification:manage");

  const [campaigns, setCampaigns] = useState<NotificationCampaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string>("");
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [savedDraft, setSavedDraft] = useState<Draft | null>(null);
  const [preview, setPreview] = useState<{
    recipients: number;
    reachable: number;
    emailReachable: number;
    emails: NotificationCampaignEmailRow[];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState<
    "send" | "schedule" | "cancel" | null
  >(null);
  const listRequestRef = useRef(0);
  const previewRequestRef = useRef(0);

  const selected = useMemo(
    () => campaigns.find((campaign) => campaign.id === selectedId),
    [campaigns, selectedId],
  );
  const editable = !selected || EDITABLE.includes(selected.status);
  const dirty =
    !selected ||
    !savedDraft ||
    persistedDraftKey(draft) !== persistedDraftKey(savedDraft);
  const timeZone =
    Intl.DateTimeFormat().resolvedOptions().timeZone || "local time";

  const reload = useCallback(async () => {
    const requestId = ++listRequestRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const next = await fetchAdminNotificationCampaigns(market);
      if (requestId === listRequestRef.current) setCampaigns(next);
    } catch (error) {
      if (requestId === listRequestRef.current) {
        const message = getApiErrorMessage(error);
        setLoadError(message);
        devApiError("notification campaigns", error);
        toast.error(message);
      }
    } finally {
      if (requestId === listRequestRef.current) setLoading(false);
    }
  }, [market]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      void reload();
    });
    return () => cancelAnimationFrame(frame);
  }, [reload]);

  /**
   * Any edit invalidates the dry run: a count belonging to a different audience
   * is worse than no count, because it would still satisfy the confirmation.
   */
  const edit = (patch: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    ++previewRequestRef.current;
    setPreview(null);
    setConfirmation(null);
  };

  const select = (campaign: NotificationCampaign | null) => {
    const nextDraft = campaign ? draftFrom(campaign) : EMPTY_DRAFT;
    setSelectedId(campaign?.id ?? "");
    setDraft(nextDraft);
    setSavedDraft(campaign ? nextDraft : null);
    ++previewRequestRef.current;
    setPreview(null);
    setConfirmation(null);
  };

  const run = async (
    action: () => Promise<void>,
    onError?: (error: unknown) => void,
  ) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      onError?.(error);
      devApiError("notification campaign action", error);
      toast.error(getApiErrorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const onPreview = () =>
    run(async () => {
      if (dirty || !selected) return;
      const requestId = ++previewRequestRef.current;
      const result = await previewNotificationCampaignAudience(
        audienceOf(draft),
        market,
        { listEmails: true },
      );
      if (requestId !== previewRequestRef.current) {
        return;
      }
      setPreview({
        recipients: result.recipient_count,
        reachable: result.reachable_count,
        emailReachable: result.email_reachable_count,
        emails: result.emails ?? [],
      });
    });

  const onSave = () =>
    run(async () => {
      const input = inputOf({ ...draft, scheduledAt: "" });
      const saved = selected
        ? await updateNotificationCampaign(selected.id, input, market)
        : await createNotificationCampaign(input, market);
      toast.success(`Saved "${saved.name}". Nothing has been sent.`);
      await reload();
      select(saved);
    });

  const onSchedule = () =>
    run(
      async () => {
        if (!selected || dirty || !preview || !draft.scheduledAt) return;
        const saved = await updateNotificationCampaign(
          selected.id,
          inputOf(draft, preview.recipients),
          market,
        );
        setConfirmation(null);
        toast.success(`Scheduled "${saved.name}".`);
        await reload();
        select(saved);
      },
      (error) => {
        if (isConflict(error)) {
          ++previewRequestRef.current;
          setPreview(null);
          setConfirmation(null);
        }
      },
    );

  const onSend = () =>
    run(
      async () => {
        if (!selected || dirty || !preview) return;
        const sent = await sendNotificationCampaign(
          selected.id,
          preview.recipients,
          market,
        );
        setConfirmation(null);
        toast.success(
          `Sending "${sent.name}" to ${preview.recipients} member(s).`,
        );
        await reload();
      },
      (error) => {
        if (isConflict(error)) {
          ++previewRequestRef.current;
          setPreview(null);
          setConfirmation(null);
        }
      },
    );

  const onCancel = () =>
    run(async () => {
      if (!selected) return;
      const cancelled = await cancelNotificationCampaign(selected.id, market);
      setConfirmation(null);
      toast.success(`Cancelled "${cancelled.name}".`);
      await reload();
    });

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
        <p className="text-sm text-gray-600 dark:text-gray-300">
          Campaigns reach members matching this market audience. Push goes only
          to members with notifications on and a registered device. Email goes
          only to a verified address with email notifications on. Saving never
          sends.
        </p>
        {!mayManage ? (
          <p className="mt-3 rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs text-gray-600 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-300">
            You can review campaigns but not create or send them.
          </p>
        ) : null}
        <div className="mt-4">
          <CmsMarketScopeBar
            pathname={pathname ?? "/notifications"}
            search={search}
            market={market}
          />
        </div>
      </div>

      <div className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">
            Campaigns
          </h2>
          <Button size="sm" variant="outline" onClick={() => select(null)}>
            New campaign
          </Button>
        </div>

        {loading ? (
          <p className="mt-4 text-sm text-gray-500 dark:text-gray-400">
            Loading campaigns…
          </p>
        ) : loadError ? (
          <div
            className="mt-4 space-y-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-950/30 dark:text-red-200"
            role="alert"
          >
            <p>Could not load campaigns: {loadError}</p>
            <Button size="sm" variant="outline" onClick={() => void reload()}>
              Retry loading campaigns
            </Button>
          </div>
        ) : campaigns.length === 0 ? (
          <p className="mt-4 text-sm text-gray-500 dark:text-gray-400">
            No campaigns in {market} yet.
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-gray-200 dark:divide-gray-800">
            {campaigns.map((campaign) => (
              <li
                key={campaign.id}
                className="flex items-center justify-between gap-4 py-2"
              >
                <button
                  type="button"
                  className="text-left text-sm text-gray-900 hover:underline dark:text-gray-100"
                  onClick={() => select(campaign)}
                >
                  {campaign.name}
                </button>
                <span className="text-xs text-gray-500 dark:text-gray-400">
                  {STATUS_LABELS[campaign.status]}
                  {(campaign.recipient_count ?? 0) > 0
                    ? ` · ${campaign.recipient_count} recipient(s)`
                    : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="space-y-4 rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
        <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">
          {selected ? `Edit "${selected.name}"` : "New campaign"}
        </h2>

        {selected && !editable ? (
          <p className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs text-gray-600 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-300">
            This campaign is {STATUS_LABELS[selected.status].toLowerCase()}, so
            its copy and audience are locked — they are the record of what
            members received.
          </p>
        ) : null}
        {selected?.status === "review_required" ? (
          <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
            {selected.schedule_review_reason === "audience_drift"
              ? `The scheduled audience changed from ${selected.scheduled_recipient_count ?? 0} to ${selected.schedule_actual_recipient_count ?? 0} members. Check the count and save a new schedule or send manually.`
              : "The scheduled send was blocked. Check the recipient count and save the schedule again before it can run."}
          </p>
        ) : null}

        <label className="block text-sm">
          <span className="text-gray-700 dark:text-gray-300">
            Internal name
          </span>
          <input
            className={inputClass}
            aria-label="Internal name"
            value={draft.name}
            maxLength={MAX_NOTIFICATION_CAMPAIGN_NAME_LENGTH}
            disabled={!mayManage || !editable}
            onChange={(event) => edit({ name: event.target.value })}
          />
        </label>

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-gray-700 dark:text-gray-300">
            Channel
          </legend>
          {(
            [
              ["push", "Push only"],
              ["email", "Email only"],
              ["both", "Push and email"],
            ] as const
          ).map(([value, label]) => (
            <label key={value} className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="campaign-channel"
                checked={draft.channelMode === value}
                disabled={!mayManage || !editable}
                onChange={() => edit({ channelMode: value })}
              />
              {label}
            </label>
          ))}
        </fieldset>

        {(
          [
            ["English (required)", "titleEn", "bodyEn"],
            ["Thai (optional)", "titleTh", "bodyTh"],
            ["Vietnamese (optional)", "titleVi", "bodyVi"],
          ] as const
        ).map(([label, titleKey, bodyKey]) => (
          <fieldset key={titleKey} className="space-y-2">
            <legend className="text-sm font-medium text-gray-700 dark:text-gray-300">
              {label}
            </legend>
            <input
              className={inputClass}
              aria-label={`${label} title`}
              placeholder="Title"
              value={draft[titleKey]}
              maxLength={MAX_NOTIFICATION_CAMPAIGN_TITLE_LENGTH}
              disabled={!mayManage || !editable}
              onChange={(event) => edit({ [titleKey]: event.target.value })}
            />
            <textarea
              className={inputClass}
              aria-label={`${label} body`}
              placeholder="Body"
              rows={2}
              value={draft[bodyKey]}
              maxLength={MAX_NOTIFICATION_CAMPAIGN_BODY_LENGTH}
              disabled={!mayManage || !editable}
              onChange={(event) => edit({ [bodyKey]: event.target.value })}
            />
          </fieldset>
        ))}
        <p className="text-xs text-gray-500 dark:text-gray-400">
          A member whose language has no complete title and body reads the
          English one — never a half-translated message.
        </p>

        <label className="block text-sm">
          <span className="text-gray-700 dark:text-gray-300">
            Countries (comma-separated ISO-2, blank for the whole market)
          </span>
          <input
            className={inputClass}
            aria-label="Countries"
            value={draft.countries}
            disabled={!mayManage || !editable}
            onChange={(event) => edit({ countries: event.target.value })}
          />
        </label>

        <label className="block text-sm">
          <span className="text-gray-700 dark:text-gray-300">
            Membership tiers (comma-separated, blank for all)
          </span>
          <input
            className={inputClass}
            aria-label="Membership tiers"
            value={draft.tiers}
            disabled={!mayManage || !editable}
            onChange={(event) => edit({ tiers: event.target.value })}
          />
        </label>

        <label className="block text-sm">
          <span className="text-gray-700 dark:text-gray-300">
            In-app path on tap (optional, e.g. /wallet)
          </span>
          <input
            className={inputClass}
            aria-label="In-app path"
            value={draft.path}
            disabled={!mayManage || !editable}
            onChange={(event) => edit({ path: event.target.value })}
          />
        </label>

        <label className="block text-sm">
          <span className="text-gray-700 dark:text-gray-300">
            Schedule (optional, marks the campaign scheduled)
          </span>
          <DatePicker
            id="notification-campaign-schedule"
            ariaLabel="Schedule"
            className={inputClass}
            clearable
            enableTime
            dateFormat={ADMIN_DATETIME_VALUE_FORMAT}
            value={draft.scheduledAt}
            disabled={!mayManage || !editable}
            onValueChange={(next) => edit({ scheduledAt: next })}
          />
        </label>

        {selected && dirty ? (
          <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
            Unsaved edits are visible. Save the draft, then run a fresh
            recipient check before scheduling or sending.
          </p>
        ) : null}

        <div className="flex flex-wrap gap-3">
          <Button
            size="sm"
            variant="outline"
            disabled={busy || dirty || !selected}
            onClick={onPreview}
          >
            Check recipient count
          </Button>
          <Button
            size="sm"
            disabled={busy || !mayManage || !editable}
            onClick={onSave}
          >
            {selected?.status === "scheduled"
              ? "Save as draft and remove schedule"
              : "Save draft without sending"}
          </Button>
          <Button
            size="sm"
            disabled={
              busy ||
              !mayManage ||
              !editable ||
              !selected ||
              dirty ||
              !draft.scheduledAt ||
              !preview
            }
            onClick={() => setConfirmation("schedule")}
          >
            Review schedule
          </Button>
        </div>

        {preview ? (
          <p className="text-sm text-gray-700 dark:text-gray-300">
            {preview.recipients} member(s) match this audience;{" "}
            {preview.reachable} have push on with a registered device;{" "}
            {preview.emailReachable} have a verified email with notifications
            on. That is{" "}
            {Math.ceil(preview.recipients / NOTIFICATION_CAMPAIGN_BATCH_SIZE)}{" "}
            batch(es) of up to {NOTIFICATION_CAMPAIGN_BATCH_SIZE}.
          </p>
        ) : null}
        {preview && preview.emails.length > 0 ? (
          <div className="overflow-x-auto rounded-lg border border-gray-200 dark:border-gray-800">
            <table className="text-head-sm min-w-full text-left">
              <thead>
                <tr className="border-b border-gray-200 text-gray-600 dark:border-gray-800">
                  <th className="px-3 py-2 font-medium">Email</th>
                  <th className="px-3 py-2 font-medium">Country</th>
                  <th className="px-3 py-2 font-medium">Tier</th>
                </tr>
              </thead>
              <tbody>
                {preview.emails.map((row) => (
                  <tr
                    key={row.id}
                    className="border-b border-gray-100 dark:border-gray-800"
                  >
                    <td className="px-3 py-2">{row.email}</td>
                    <td className="px-3 py-2">{row.country ?? "—"}</td>
                    <td className="px-3 py-2">{row.membership_tier ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}

        {confirmation === "schedule" && selected && preview ? (
          <div
            aria-label={`Confirm scheduling ${selected.name}`}
            className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100"
            role="alertdialog"
          >
            <p>
              Schedule &quot;{selected.name}&quot; for{" "}
              {draft.scheduledAt.replace("T", " ")} ({timeZone}), approved for{" "}
              {preview.recipients} member(s)?
            </p>
            <div className="flex gap-3">
              <Button size="sm" disabled={busy} onClick={onSchedule}>
                Yes, schedule campaign
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => setConfirmation(null)}
              >
                Keep as draft
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      {selected ? (
        <div className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
          <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">
            Send
          </h2>

          {selected.status === "sending" ? (
            <>
              <p className="text-sm text-gray-700 dark:text-gray-300">
                Sending to {selected.recipient_count ?? 0} member(s). Cancelling
                stops the remaining batches; notifications already delivered
                cannot be recalled.
              </p>
              {confirmation === "cancel" ? (
                <div
                  aria-label={`Confirm cancelling ${selected.name}`}
                  className="space-y-2"
                  role="alertdialog"
                >
                  <p className="text-sm font-medium text-red-700 dark:text-red-300">
                    Cancel &quot;{selected.name}&quot;? Remaining batches will
                    stop, but notifications already delivered cannot be
                    recalled.
                  </p>
                  <div className="flex gap-3">
                    <Button size="sm" disabled={busy} onClick={onCancel}>
                      Yes, cancel remaining delivery
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => setConfirmation(null)}
                    >
                      Keep sending
                    </Button>
                  </div>
                </div>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || !mayManage}
                  onClick={() => setConfirmation("cancel")}
                >
                  Cancel this send
                </Button>
              )}
            </>
          ) : !editable ? (
            <p className="text-head-sm text-gray-800 dark:text-gray-300">
              This campaign is {STATUS_LABELS[selected.status].toLowerCase()}{" "}
              and cannot be sent again.
            </p>
          ) : !preview || dirty ? (
            <p className="text-head-sm text-gray-800 dark:text-gray-300">
              {dirty
                ? "Save the visible edits, then check the recipient count before sending."
                : "Check the recipient count above before sending. The send is refused without a current count."}
            </p>
          ) : confirmation !== "send" ? (
            <Button
              size="sm"
              disabled={busy || !mayManage}
              onClick={() => setConfirmation("send")}
            >
              Send to {preview.recipients} member(s)…
            </Button>
          ) : (
            <div
              aria-label={`Confirm sending ${selected.name}`}
              className="space-y-3"
              role="alertdialog"
            >
              <p className="text-head-sm font-medium text-gray-900 dark:text-white">
                Send &quot;{selected.name}&quot; via{" "}
                {draft.channelMode === "email"
                  ? "email"
                  : draft.channelMode === "both"
                    ? "push and email"
                    : "push"}{" "}
                to {preview.recipients} member(s) in {market}? This cannot be
                undone for anyone who has already received it.
              </p>
              <div className="flex gap-3">
                <Button size="sm" disabled={busy} onClick={onSend}>
                  Yes, send now
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setConfirmation(null)}
                >
                  Keep it unsent
                </Button>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
