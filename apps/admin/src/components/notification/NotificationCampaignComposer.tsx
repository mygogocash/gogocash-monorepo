"use client";
import { ADMIN_DATETIME_VALUE_FORMAT } from "@/lib/adminDateTimeFormat";
import DatePicker from "@/components/form/date-picker";

import {
  MAX_NOTIFICATION_CAMPAIGN_BODY_LENGTH,
  MAX_NOTIFICATION_CAMPAIGN_NAME_LENGTH,
  MAX_NOTIFICATION_CAMPAIGN_TITLE_LENGTH,
  NOTIFICATION_CAMPAIGN_BATCH_SIZE,
  type NotificationCampaign,
  type NotificationCampaignChannel,
  type NotificationCampaignEmailRow,
  type NotificationCampaignStatus,
} from "@gogocash/contracts";
import { useSession } from "next-auth/react";
import { usePathname, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";

import CmsMarketScopeBar from "@/components/market/CmsMarketScopeBar";
import Button from "@/components/ui/button/Button";
import { usePermissions } from "@/hooks/usePermissions";
import { devApiError } from "@/lib/devConsole";
import { parseMarketFilter } from "@/lib/marketFilter";
import {
  approveNotificationCampaign,
  cancelNotificationCampaign,
  createNotificationCampaign,
  fetchAdminNotificationCampaigns,
  previewNotificationCampaignAudience,
  retractNotificationCampaign,
  sendNotificationCampaign,
  updateNotificationCampaign,
} from "@/lib/notificationCampaignApi";
import {
  isWriteRefused,
  unconfirmedLine,
  unconfirmedSaveLine,
} from "@/redesign/campaigns/campaignsModel";

import CampaignApprovalPanel from "./CampaignApprovalPanel";
import CampaignInAppFields from "./CampaignInAppFields";
import CampaignRetractPanel from "./CampaignRetractPanel";
import {
  EMPTY_DRAFT,
  audienceOf,
  CAMPAIGN_REOPENED_COPY,
  channelsLabel,
  describeCampaignError,
  describeSendError,
  draftFrom,
  draftIssues,
  inputOf,
  needsApproval,
  persistedDraftKey,
  scheduleReviewCopy,
  type Draft,
} from "./campaignComposerModel";
import {
  ERROR_BOX_CLASS,
  HINT_CLASS,
  TEXT_CLASS,
  WARNING_BOX_CLASS,
} from "./campaignComposerStyles";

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

const CHANNEL_OPTIONS: ReadonlyArray<
  readonly [NotificationCampaignChannel, string]
> = [
  ["push", "Push"],
  ["email", "Email"],
  ["inbox", "In-app (GoGoCash updates)"],
];

type Confirmation = "send" | "schedule" | "cancel" | "approve" | "retract";

/** Server switches the API reported with the campaign list. */
type InAppSwitches = {
  sendingEnabled: boolean;
  inboxEnabled: boolean;
  promoUpdatesEnabled: boolean;
};

/** All off until the API says otherwise (fail closed). */
const SWITCHES_OFF: InAppSwitches = {
  sendingEnabled: false,
  inboxEnabled: false,
  promoUpdatesEnabled: false,
};

type ActionError = { where: "editor" | "send"; message: string };

const inputClass =
  "w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100";

/**
 * What to tell the operator about a failed save or schedule (#5265). A
 * refusal (`isWriteRefused`) saved nothing, so its words stay as
 * `describeCampaignError` gives them. With no clear answer (an edge page, an
 * uncoded 5xx, no answer) the save may have landed, so it says so in page
 * 50's words (a new campaign perhaps twice), never "Something went wrong".
 */
function describeSaveError(
  error: unknown,
  name: string,
  isNew: boolean,
): ReturnType<typeof describeCampaignError> {
  const described = describeCampaignError(error);
  return isWriteRefused(error)
    ? described
    : { ...described, message: unconfirmedSaveLine(name, isNew) };
}

type WriteKind = "approve" | "send" | "cancel" | "retract";

/**
 * The line for a send, approval, cancel or retract with no clear answer
 * (#5265): it may have landed, so it says so in page 50's words, naming this
 * screen's own parts (its Second-admin approval, its retracted record).
 */
function unclearWriteLine(kind: WriteKind, name: string): string {
  const lead = "We could not confirm the result, so";
  if (kind === "approve") {
    return `${lead} your approval of ${name} may have been saved. The list is read again: check its Second-admin approval before you approve it again.`;
  }
  if (kind === "retract") {
    return `${lead} ${name} may have been retracted from members' feeds. The list is read again: check whether it shows as retracted before you retract it again.`;
  }
  return unconfirmedLine(kind, name);
}

/**
 * What to tell the operator about a failed send, approval, cancel or retract
 * (#5265). A refusal (`isWriteRefused`) wrote nothing, so its words stay as
 * `describe` gives them. With no clear answer (an edge page, an uncoded 5xx,
 * no answer) the write may have landed, so the line says so, never the
 * transport's words.
 */
function describeWriteError(
  kind: WriteKind,
  name: string,
  describe: typeof describeCampaignError = describeCampaignError,
): typeof describeCampaignError {
  return (error) => {
    const described = describe(error);
    return isWriteRefused(error)
      ? described
      : { ...described, message: unclearWriteLine(kind, name) };
  };
}

/**
 * True when a campaign row holds what a save sent: the same copy, audience
 * and channels (`persistedDraftKey`, as `dirty` compares them) and the same
 * send time, or none (#5265).
 */
function holdsSent(campaign: NotificationCampaign, sent: Draft): boolean {
  const wanted = inputOf(sent).scheduled_at ?? null;
  const stored = campaign.scheduled_at ?? null;
  const sameTime =
    wanted === null || stored === null
      ? wanted === stored
      : Date.parse(wanted) === Date.parse(stored);
  return (
    sameTime &&
    persistedDraftKey(draftFrom(campaign)) === persistedDraftKey(sent)
  );
}

/**
 * Campaign composer.
 *
 * Four things about this screen are load-bearing rather than cosmetic.
 *
 * SAVE AND SEND ARE DIFFERENT BUTTONS calling different endpoints. Saving can
 * never notify anybody, so no field, keystroke, or retry on the save path can
 * turn into a push.
 *
 * SEND REQUIRES A FRESH DRY RUN. The confirmation quotes a recipient count from
 * the same audience query the fan-out pages through, and that number travels to
 * the API, which refuses the send if the audience has since moved. A stale
 * preview therefore fails loudly instead of blasting a number nobody reviewed.
 * The version on screen travels with it (#5265), so a save made since this
 * screen read the campaign is refused, never sent unseen; a campaign with no
 * version is not offered a send.
 *
 * IN-APP ("GoGoCash updates") IS LOCKED UNTIL THE API SAYS IT IS ON, and so is
 * the Promotional category. Both switches come with the campaign list and read
 * as off when the API does not report them.
 *
 * APPROVAL IS A SECOND ADMIN. Promotional campaigns and in-app copy that makes
 * a claim cannot be sent until an admin other than the author and last editor
 * approves the saved content; any edit clears it. The API enforces all of this;
 * the composer shows the state and every refusal by its stable code.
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
  const { data: session } = useSession();
  const adminId =
    typeof session?.user?.id === "string" && session.user.id
      ? session.user.id
      : null;

  const { can } = usePermissions();
  const mayManage = can("notification:manage");
  const mayApprove = can("notification:approve");

  const [campaigns, setCampaigns] = useState<NotificationCampaign[]>([]);
  const [switches, setSwitches] = useState<InAppSwitches>(SWITCHES_OFF);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string>("");
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [savedDraft, setSavedDraft] = useState<Draft | null>(null);
  /** `updated_at` of the campaign copy the editor shows (set on open). */
  const [shownVersion, setShownVersion] = useState<string | undefined>(
    undefined,
  );
  const [preview, setPreview] = useState<{
    recipients: number;
    reachable: number;
    emailReachable: number;
    /** Null when the API did not report in-app reach. */
    inboxReachable: number | null;
    emails: NotificationCampaignEmailRow[];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [retractReason, setRetractReason] = useState("");
  const [actionError, setActionError] = useState<ActionError | null>(null);
  /**
   * In-app was unticked in this opening while the API had it off: the box
   * stays free until another campaign opens or a save re-opens this one, so
   * it never turns off under the pointer and can be ticked back (#5265).
   */
  const [inAppReleased, setInAppReleased] = useState(false);
  const listRequestRef = useRef(0);
  const previewRequestRef = useRef(0);
  /**
   * Bumped by every select and edit, so a reload that lands after the admin
   * opened another campaign or typed keeps what is on screen (#5265).
   */
  const editorChangeRef = useRef(0);
  /** The campaign open in the editor now, for an answer that lands later. */
  const openIdRef = useRef("");

  const selected = useMemo(
    () => campaigns.find((campaign) => campaign.id === selectedId),
    [campaigns, selectedId],
  );
  const editable = !selected || EDITABLE.includes(selected.status);
  const dirty =
    !selected ||
    !savedDraft ||
    persistedDraftKey(draft) !== persistedDraftKey(savedDraft);
  /**
   * A reload brought in a version of the open campaign saved after the copy
   * in the editor. Approving now would sign off copy the approver never saw,
   * sending would deliver it, and scheduling would write the older copy over
   * it, so all three wait until the editor is refreshed.
   */
  const stale =
    selected !== undefined &&
    savedDraft !== null &&
    selected.updated_at !== shownVersion;
  /** The row holds exactly the copy, audience and schedule the editor opened. */
  const holdsShownContent = (campaign: NotificationCampaign) =>
    savedDraft !== null &&
    JSON.stringify(draftFrom(campaign)) === JSON.stringify(savedDraft);
  /**
   * Every write waits while one runs and while the list is read again, as on
   * page 50: after a write with no clear answer the list shows whether it
   * landed, so a second press cannot repeat it unseen (#5265, L1).
   */
  const writesOff = busy || loading;
  const timeZone =
    Intl.DateTimeFormat().resolvedOptions().timeZone || "local time";
  // eslint-disable-next-line react-hooks/purity -- the API assumes a save starts sending at the current time
  const issues = draftIssues(draft, new Date());
  const hiddenInAppFields =
    !draft.channels.inbox &&
    Boolean(
      draft.category ||
      draft.expiresAt ||
      draft.ctaEn.trim() ||
      draft.ctaTh.trim() ||
      draft.ctaVi.trim(),
    );

  /** Loads the list; resolves to it, or null when superseded or failed. */
  const reload = useCallback(async (): Promise<
    NotificationCampaign[] | null
  > => {
    const requestId = ++listRequestRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const next = await fetchAdminNotificationCampaigns(market);
      if (requestId !== listRequestRef.current) return null;
      setCampaigns(next.campaigns);
      setSwitches({
        sendingEnabled: next.sendingEnabled,
        inboxEnabled: next.inboxEnabled,
        promoUpdatesEnabled: next.promoUpdatesEnabled,
      });
      return next.campaigns;
    } catch (error) {
      if (requestId === listRequestRef.current) {
        const { message } = describeCampaignError(error);
        setLoadError(message);
        devApiError("notification campaigns", error);
        toast.error(message);
      }
      return null;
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
    ++editorChangeRef.current;
    setDraft((current) => ({ ...current, ...patch }));
    ++previewRequestRef.current;
    setPreview(null);
    setConfirmation(null);
    setActionError(null);
  };

  const select = (campaign: NotificationCampaign | null) => {
    const nextDraft = campaign ? draftFrom(campaign) : EMPTY_DRAFT;
    ++editorChangeRef.current;
    openIdRef.current = campaign?.id ?? "";
    setSelectedId(campaign?.id ?? "");
    setDraft(nextDraft);
    setSavedDraft(campaign ? nextDraft : null);
    setShownVersion(campaign?.updated_at);
    ++previewRequestRef.current;
    setPreview(null);
    setConfirmation(null);
    setRetractReason("");
    setActionError(null);
    setInAppReleased(false);
  };

  /**
   * Reload, then re-open the campaign so the draft shows its saved content,
   * but only when nothing changed in the editor since the press (`seen`).
   * Another campaign opened meanwhile, or edits typed while the request ran,
   * stay on screen; the reloaded list then marks the open campaign as behind
   * (the stale notice) instead (#5265). True when it re-opened.
   */
  const reloadAndReselect = async (
    id: string,
    seen: number,
  ): Promise<boolean> => {
    const next = await reload();
    const fresh = next?.find((campaign) => campaign.id === id);
    if (!fresh || editorChangeRef.current !== seen) return false;
    select(fresh);
    return true;
  };

  const clearDryRun = () => {
    ++previewRequestRef.current;
    setPreview(null);
    setConfirmation(null);
  };

  /**
   * After a save or schedule with no clear answer (#5265): read the list
   * again, with every write off until it answers (L1). When the campaign that
   * was open now holds what the press sent, in a newer version than the
   * editor opened (`shown`), the save landed: re-open it, as a confirmed save
   * does, so the editor is not marked as behind its own save beside the "may
   * have been saved" line (L2), and say what the list shows. Edits typed or
   * another campaign opened since the press (`seen`) stay on screen.
   */
  const rereadUnclearSave = async (
    opened: NotificationCampaign | undefined,
    shown: string | undefined,
    sent: Draft,
    seen: number,
  ) => {
    const next = await reload();
    if (!opened || editorChangeRef.current !== seen) return;
    const fresh = next?.find((campaign) => campaign.id === opened.id);
    if (!fresh || fresh.updated_at === shown || !holdsSent(fresh, sent)) {
      return;
    }
    select(fresh);
    toast.success(
      sent.scheduledAt
        ? `The list read again shows "${fresh.name}" scheduled.`
        : `The list read again shows your changes to "${fresh.name}" saved. Nothing has been sent.`,
    );
  };

  /**
   * After a send, approval, cancel or retract with no clear answer (#5265):
   * its question closes and the list is read again, with every write off
   * until it answers. The line names that campaign, so it leaves the box when
   * another campaign is open by now (the toast said it). Resolves to the list
   * read again, or null.
   */
  const rereadUnclearWrite = (campaignId: string) => {
    if (openIdRef.current !== campaignId) setActionError(null);
    setConfirmation(null);
    return reload();
  };

  /**
   * After an approval with no clear answer: when the list read again holds
   * the copy on screen approved by this admin, in a newer version than the
   * editor opened (`shown`), the approval landed. The editor takes that
   * version, as a confirmed approval does, so it is not marked as behind its
   * own approval (#5265).
   */
  const rereadUnclearApproval = async (
    campaignId: string,
    shown: string | undefined,
    seen: number,
  ) => {
    const next = await rereadUnclearWrite(campaignId);
    if (editorChangeRef.current !== seen) return;
    const fresh = next?.find((campaign) => campaign.id === campaignId);
    if (
      !fresh ||
      fresh.updated_at === shown ||
      adminId === null ||
      fresh.approved_by !== adminId ||
      !holdsShownContent(fresh)
    ) {
      return;
    }
    setShownVersion(fresh.updated_at);
    setActionError(null);
    toast.success(
      `The list read again shows your approval of "${fresh.name}" saved.`,
    );
  };

  const run = async (
    where: ActionError["where"],
    action: () => Promise<void>,
    onError?: (
      described: ReturnType<typeof describeCampaignError>,
      error: unknown,
    ) => void,
    describe: typeof describeCampaignError = describeCampaignError,
  ) => {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await action();
    } catch (error) {
      const described = describe(error);
      devApiError("notification campaign action", error);
      setActionError({ where, message: described.message });
      toast.error(described.message);
      onError?.(described, error);
    } finally {
      setBusy(false);
    }
  };

  /**
   * Shared reaction to a refused send, schedule or approval: lock what the API
   * says is locked, drop a dry run the API no longer accepts, and reload a
   * campaign that changed underneath the operator.
   */
  const onRefused = (
    described: ReturnType<typeof describeCampaignError>,
    campaignId: string,
    where: ActionError["where"],
    seen: number,
  ) => {
    // The admin opened another campaign meanwhile: the toast said it, and
    // the box would sit under the wrong campaign.
    if (openIdRef.current !== campaignId) setActionError(null);
    if (described.code === "PROMO_UPDATES_LOCKED") {
      setSwitches((current) => ({ ...current, promoUpdatesEnabled: false }));
    }
    if (described.code === "CAMPAIGN_INBOX_DISABLED") {
      setSwitches((current) => ({ ...current, inboxEnabled: false }));
    }
    if (described.code === "CAMPAIGN_SENDING_DISABLED") {
      setSwitches((current) => ({ ...current, sendingEnabled: false }));
      // The list shows each campaign's real state and the switch as read now.
      void reload();
    }
    if (described.status === 409) clearDryRun();
    if (
      described.code === "CAMPAIGN_CHANGED" ||
      described.code === "APPROVAL_REQUIRED"
    ) {
      // Re-opening the campaign clears the error box, so set it again after,
      // while the campaign is still open. Once the newer save is on screen,
      // the words say so rather than asking for a reload that happened.
      void reloadAndReselect(campaignId, seen).then((reopened) => {
        if (openIdRef.current !== campaignId) return;
        setActionError({
          where,
          message:
            reopened && described.code === "CAMPAIGN_CHANGED"
              ? CAMPAIGN_REOPENED_COPY
              : described.message,
        });
      });
    }
  };

  const onPreview = () =>
    run("editor", async () => {
      if (dirty || !selected) return;
      const requestId = ++previewRequestRef.current;
      const result = await previewNotificationCampaignAudience(
        audienceOf(draft),
        market,
        {
          listEmails: true,
          ...(draft.channels.inbox && draft.category
            ? { category: draft.category }
            : {}),
        },
      );
      if (requestId !== previewRequestRef.current) {
        return;
      }
      setPreview({
        recipients: result.recipient_count,
        reachable: result.reachable_count,
        emailReachable: result.email_reachable_count,
        inboxReachable:
          typeof result.inbox_reachable_count === "number"
            ? result.inbox_reachable_count
            : null,
        emails: result.emails ?? [],
      });
    });

  const onSave = () => {
    const name = draft.name.trim();
    const isNew = !selected;
    const sent: Draft = { ...draft, scheduledAt: "" };
    const seen = editorChangeRef.current;
    return run(
      "editor",
      async () => {
        if (issues.length > 0) return;
        const input = inputOf(sent);
        const saved = selected
          ? await updateNotificationCampaign(selected.id, input, market)
          : await createNotificationCampaign(input, market);
        toast.success(`Saved "${saved.name}". Nothing has been sent.`);
        await reload();
        select(saved);
      },
      (_described, error) => {
        // With no clear answer the save may have landed: the words say the
        // list is read again, so it is (#5265).
        if (!isWriteRefused(error)) {
          void rereadUnclearSave(selected, shownVersion, sent, seen);
        }
      },
      (error) => describeSaveError(error, name, isNew),
    );
  };

  const onSchedule = () => {
    const seen = editorChangeRef.current;
    return run(
      "editor",
      async () => {
        if (!selected || dirty || stale || !preview || !draft.scheduledAt) {
          return;
        }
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
      (described, error) => {
        if (selected) onRefused(described, selected.id, "editor", seen);
        // A schedule is a save: with no clear answer it may have landed, so
        // its question closes and the list is read again (#5265). A refusal
        // saved nothing and reads nothing more here: a CAMPAIGN_CHANGED
        // re-read is `onRefused`'s, and a second one would supersede it.
        if (!isWriteRefused(error)) {
          setConfirmation(null);
          void rereadUnclearSave(selected, shownVersion, draft, seen);
        }
      },
      (error) => describeSaveError(error, draft.name.trim(), false),
    );
  };

  const onSend = () => {
    const seen = editorChangeRef.current;
    const name = selected?.name ?? "";
    return run(
      "send",
      async () => {
        // The version on screen travels with the count, as on page 50
        // (#5265): the API refuses (409 CAMPAIGN_CHANGED) a campaign saved
        // since this screen read it. No version, no send (fail closed).
        if (!selected || dirty || stale || !preview || !shownVersion) return;
        const sent = await sendNotificationCampaign(
          selected.id,
          preview.recipients,
          market,
          shownVersion,
        );
        setConfirmation(null);
        toast.success(
          `Sending "${sent.name}" to ${preview.recipients} member(s).`,
        );
        await reload();
      },
      (described, error) => {
        if (!selected) return;
        onRefused(described, selected.id, "send", seen);
        // With no clear answer the send may have started: the count it was
        // confirmed with is dropped and the list shows its status (#5265).
        if (!isWriteRefused(error)) {
          clearDryRun();
          void rereadUnclearWrite(selected.id);
        }
      },
      describeWriteError("send", name, describeSendError),
    );
  };

  const onCancel = () => {
    const name = selected?.name ?? "";
    return run(
      "send",
      async () => {
        if (!selected) return;
        const cancelled = await cancelNotificationCampaign(selected.id, market);
        setConfirmation(null);
        toast.success(`Cancelled "${cancelled.name}".`);
        await reload();
      },
      (_described, error) => {
        if (selected && !isWriteRefused(error)) {
          void rereadUnclearWrite(selected.id);
        }
      },
      describeWriteError("cancel", name),
    );
  };

  const onApprove = () => {
    const seen = editorChangeRef.current;
    const name = selected?.name ?? "";
    return run(
      "send",
      async () => {
        if (!selected || dirty || stale) return;
        // Pin to the version the editor shows, not the list row, which a
        // reload can replace underneath it. The API refuses a save the
        // approver never saw (409 CAMPAIGN_CHANGED, which onRefused reloads).
        const approved = await approveNotificationCampaign(
          selected.id,
          shownVersion,
          market,
        );
        setConfirmation(null);
        // Approving writes the campaign and moves its updated_at, but not its
        // copy: the editor still shows what was approved. Record the new
        // version so the reload below is not taken for someone else's save —
        // but only when the returned row holds the copy on screen. When this
        // admin already approved a newer save elsewhere, the API returns that
        // stored row unchanged; adopting its version would hide that the
        // editor is behind, so the old pin stays and the view reads stale.
        const showsApproved = holdsShownContent(approved);
        if (showsApproved) setShownVersion(approved.updated_at);
        setCampaigns((current) =>
          current.map((campaign) =>
            campaign.id === approved.id ? approved : campaign,
          ),
        );
        toast.success(
          showsApproved
            ? `Approved "${approved.name}". It can now be sent.`
            : `"${approved.name}" is approved, but a newer version was saved than the one on screen. Reload it before scheduling or sending.`,
        );
        await reload();
      },
      (described, error) => {
        setConfirmation(null);
        if (!selected) return;
        onRefused(described, selected.id, "send", seen);
        if (!isWriteRefused(error)) {
          void rereadUnclearApproval(selected.id, shownVersion, seen);
        }
      },
      describeWriteError("approve", name),
    );
  };

  const onRetract = () => {
    const name = selected?.name ?? "";
    return run(
      "send",
      async () => {
        const reason = retractReason.trim();
        if (!selected || !reason) return;
        const retracted = await retractNotificationCampaign(
          selected.id,
          reason,
          market,
        );
        setConfirmation(null);
        setRetractReason("");
        toast.success(`Retracted "${retracted.name}" from members' feeds.`);
        await reload();
      },
      (_described, error) => {
        setConfirmation(null);
        if (selected && !isWriteRefused(error)) {
          void rereadUnclearWrite(selected.id);
        }
      },
      describeWriteError("retract", name),
    );
  };

  /**
   * Why the saved campaign cannot be sent yet, or null. Mirrors the API's send
   * gates so the operator is told before confirming; the API still decides.
   */
  const sendBlocker = selected
    ? !switches.sendingEnabled
      ? "Sending campaigns is switched off on this environment, so nothing can be sent yet. You can still write, preview and save drafts. Engineering turns sending on; see Feature status for the current state."
      : (selected.channels ?? []).includes("inbox") && !switches.inboxEnabled
        ? "In-app updates are switched off on this environment, so this campaign cannot be sent with In-app ticked. Untick In-app and save to send by push or email only, or keep the draft until in-app updates are switched on."
        : selected.category === "promotional" && !switches.promoUpdatesEnabled
          ? "Promotional updates are locked until the legal review is complete. Switch the category to Service and save, or keep the draft."
          : needsApproval(selected) && !selected.approved_by
            ? "A second admin must approve this campaign before it can be sent."
            : !shownVersion
              ? "The server sent no save time for this campaign, so it cannot be sent yet. Save it to give it one; a second admin then approves it again."
              : null
    : null;
  const inboxConfirmCopy =
    preview && draft.channels.inbox
      ? draft.category === "promotional"
        ? preview.inboxReachable === null
          ? "In-app promotional posts reach only members whose settings allow promotional updates; the API did not report how many. Members see them in the app under Activity › Messages."
          : `In-app promotional posts reach ${preview.inboxReachable} of the ${preview.recipients} members in the audience — only those whose settings allow promotional updates. Members see them in the app under Activity › Messages.`
        : `In-app posts reach all ${preview.inboxReachable ?? preview.recipients} members in the audience — no opt-in needed. Members see them in the app under Activity › Messages.`
      : null;
  const errorBox = (where: ActionError["where"]) =>
    actionError?.where === where ? (
      <p className={ERROR_BOX_CLASS} role="alert">
        {actionError.message}
      </p>
    ) : null;

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
        <p className="text-sm text-gray-600 dark:text-gray-300">
          Campaigns reach members matching this market audience. Push goes only
          to members with notifications on and a registered device. Email goes
          only to a verified address with email notifications on. In-app updates
          appear in the app under Activity › Messages. Saving never sends.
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
                  {campaign.retracted_at ? " · Retracted" : ""}
                  {EDITABLE.includes(campaign.status) &&
                  needsApproval(campaign) &&
                  !campaign.approved_by
                    ? " · Needs approval"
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
            {scheduleReviewCopy(selected)}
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
            Channels
          </legend>
          {CHANNEL_OPTIONS.map(([value, label]) => (
            <label key={value} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={draft.channels[value]}
                // In-app cannot be newly ticked while the API has it switched
                // off, but an already-ticked box can always be unticked. Once
                // unticked here it stays free until another opening, so it
                // never turns off under the pointer (#5265).
                disabled={
                  !mayManage ||
                  !editable ||
                  (value === "inbox" &&
                    !switches.inboxEnabled &&
                    !draft.channels.inbox &&
                    !inAppReleased)
                }
                onChange={(event) => {
                  if (
                    value === "inbox" &&
                    !switches.inboxEnabled &&
                    !event.target.checked
                  ) {
                    setInAppReleased(true);
                  }
                  edit({
                    channels: {
                      ...draft.channels,
                      [value]: event.target.checked,
                    },
                  });
                }}
              />
              {label}
            </label>
          ))}
          {!switches.inboxEnabled ? (
            <p className={HINT_CLASS}>
              In-app updates are switched off on this environment, so In-app
              cannot be newly ticked.
              {draft.channels.inbox
                ? " This campaign has In-app ticked: untick it to send by push or email only."
                : inAppReleased
                  ? " You unticked In-app here: you can tick it back until you save or open another campaign."
                  : ""}
            </p>
          ) : null}
          {hiddenInAppFields ? (
            <p className={HINT_CLASS}>
              Category, end date and button labels apply only to in-app updates
              and are not saved while In-app is unticked.
            </p>
          ) : null}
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

        {draft.channels.inbox ? (
          <CampaignInAppFields
            key={selectedId || "new"}
            draft={draft}
            disabled={!mayManage || !editable}
            promoUpdatesEnabled={switches.promoUpdatesEnabled}
            onEdit={edit}
          />
        ) : null}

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

        {!draft.channels.inbox ? (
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
        ) : null}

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

        {selected && editable && stale ? (
          <div className={`space-y-2 ${WARNING_BOX_CLASS}`} role="status">
            <p>
              A newer version of this campaign was saved after you opened it,
              and the editor still shows the older copy. Reload it to review the
              latest copy — scheduling
              {needsApproval(selected) && !selected.approved_by
                ? ", sending and approving are"
                : " and sending are"}{" "}
              paused until you do. Saving from here replaces the newer version
              with the copy on screen.
              {dirty ? " Reloading discards the visible unsaved edits." : ""}
            </p>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                // Asked for: re-open the latest save over the editor now.
                void reloadAndReselect(selected.id, editorChangeRef.current)
              }
            >
              Reload the latest version
            </Button>
          </div>
        ) : null}

        {selected && dirty ? (
          <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
            Unsaved edits are visible. Save the draft, then run a fresh
            recipient check before scheduling or sending.
            {selected.approved_by
              ? " Saving clears the current second-admin approval."
              : ""}
          </p>
        ) : null}

        {mayManage && editable && issues.length > 0 ? (
          <div className={WARNING_BOX_CLASS}>
            <p>Fix before saving:</p>
            <ul className="list-disc pl-5">
              {issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {errorBox("editor")}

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
            disabled={writesOff || !mayManage || !editable || issues.length > 0}
            onClick={onSave}
          >
            {selected?.status === "scheduled"
              ? "Save as draft and remove schedule"
              : "Save draft without sending"}
          </Button>
          <Button
            size="sm"
            disabled={
              writesOff ||
              !mayManage ||
              !editable ||
              !selected ||
              dirty ||
              stale ||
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
            on.
            {draft.channels.inbox
              ? preview.inboxReachable === null
                ? " The API did not report in-app reach."
                : ` ${preview.inboxReachable} would get the in-app update under Activity › Messages.`
              : ""}{" "}
            That is{" "}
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

        {confirmation === "schedule" && selected && preview && !stale ? (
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
            {draft.channels.inbox ? (
              <p className="text-head-sm-desc">
                At the scheduled time the in-app checks run again: In-app
                switched on, Promotional unlocked, and where needed a second
                admin&rsquo;s approval of the content as saved then. A failed
                check holds the campaign for review instead of sending.
              </p>
            ) : null}
            <div className="flex gap-3">
              <Button size="sm" disabled={writesOff} onClick={onSchedule}>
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

          {editable && needsApproval(selected) ? (
            <CampaignApprovalPanel
              campaign={selected}
              adminId={adminId}
              mayApprove={mayApprove}
              dirty={dirty}
              stale={stale}
              busy={writesOff}
              confirming={confirmation === "approve"}
              onStart={() => setConfirmation("approve")}
              onConfirm={onApprove}
              onKeep={() => setConfirmation(null)}
            />
          ) : null}

          {errorBox("send")}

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
                    <Button size="sm" disabled={writesOff} onClick={onCancel}>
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
                  disabled={writesOff || !mayManage}
                  onClick={() => setConfirmation("cancel")}
                >
                  Cancel this send
                </Button>
              )}
            </>
          ) : !editable ? (
            <>
              <p className="text-head-sm text-gray-800 dark:text-gray-300">
                This campaign is {STATUS_LABELS[selected.status].toLowerCase()}{" "}
                and cannot be sent again.
              </p>
              {selected.status === "sent" &&
              (selected.channels ?? []).includes("inbox") ? (
                <CampaignRetractPanel
                  campaign={selected}
                  mayManage={mayManage}
                  busy={writesOff}
                  confirming={confirmation === "retract"}
                  reason={retractReason}
                  onReasonChange={setRetractReason}
                  onStart={() => setConfirmation("retract")}
                  onConfirm={onRetract}
                  onKeep={() => {
                    setConfirmation(null);
                    setRetractReason("");
                  }}
                />
              ) : null}
            </>
          ) : !preview || dirty || stale ? (
            <p className="text-head-sm text-gray-800 dark:text-gray-300">
              {stale
                ? "Sending is paused: the editor shows an older copy than the one saved. Reload the latest version above, then check the recipient count before sending."
                : dirty
                  ? "Save the visible edits, then check the recipient count before sending."
                  : "Check the recipient count above before sending. The send is refused without a current count."}
            </p>
          ) : sendBlocker ? (
            <p className={TEXT_CLASS}>{sendBlocker}</p>
          ) : confirmation !== "send" ? (
            <Button
              size="sm"
              disabled={writesOff || !mayManage}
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
                {channelsLabel(draft.channels)} to {preview.recipients}{" "}
                member(s) in {market}? This cannot be undone for anyone who has
                already received it.
              </p>
              {inboxConfirmCopy ? (
                <p className={TEXT_CLASS}>{inboxConfirmCopy}</p>
              ) : null}
              <div className="flex gap-3">
                <Button size="sm" disabled={writesOff} onClick={onSend}>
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
