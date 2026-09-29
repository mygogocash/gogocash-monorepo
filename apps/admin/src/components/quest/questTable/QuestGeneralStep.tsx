import Label from "@/components/form/Label";
import DatePicker from "@/components/form/date-picker";
import Input from "@/components/form/input/InputField";
import Badge from "@/components/ui/badge/Badge";
import {
  ADMIN_DATETIME_ALT_FORMAT,
  ADMIN_DATETIME_VALUE_FORMAT,
} from "@/lib/adminDateTimeFormat";
import { questStatusBadgeColor, questStatusLabel } from "@/lib/questStatus";
import { BANGKOK_TIMEZONE_LABEL } from "../questDateTime";
import { QuestBannerSlots } from "./QuestBannerSlots";
import { QuestRevisionPanel } from "./QuestRevisionPanel";
import { QuestStepHeader } from "./QuestTableUi";
import type { QuestTableModel } from "./useQuestTable";

/** Step 1: name, kind, card line, schedule, links and banners. */
export function QuestGeneralStep({ model }: { model: QuestTableModel }) {
  const {
    campaignDraft,
    canEditCampaignEconomics,
    creatingNew,
    derivedCampaignStatus,
    questNameValue,
    scheduleAdvisory,
    scheduleValidationError,
    setCampaignDraft,
    stepperEnabled,
  } = model;
  return (
    <>
      {stepperEnabled ? (
        <QuestStepHeader
          title="General"
          blurb="When the quest runs, and what customers see. These are the terms people enter under, so they lock once it starts."
          pill={{
            label:
              derivedCampaignStatus === "scheduled"
                ? "Scheduled"
                : derivedCampaignStatus === "open"
                  ? "Running"
                  : "Ended",
            tone: derivedCampaignStatus === "open" ? "ok" : "info",
          }}
        />
      ) : null}
      {/*
        Quests had no name at all until now — the list read as a column
        of date ranges, and the founder was writing "GGQ August" by hand
        in announcements. Deliberately not gated on
        canEditCampaignEconomics: renaming is a label change, and the
        API keeps it out of the economic-change check, so a running
        quest can still be relabelled.
      */}
      <section className="mb-6">
        <label
          htmlFor="quest-campaign-name"
          className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
        >
          Quest name
        </label>
        <Input
          id="quest-campaign-name"
          name="quest-campaign-name"
          type="text"
          maxLength={120}
          value={questNameValue}
          placeholder="GGQ August 2026"
          onChange={(event) =>
            setCampaignDraft((draft) => ({
              ...draft,
              name: event.target.value,
            }))
          }
        />
        <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
          Only your team sees this — customers never do. Filled in from the
          start date; change it to anything you like.
        </p>
      </section>

      {/*
        GoGoQuest runs one at a time; sponsor quests run alongside it
        and alongside each other. The server fixes the kind when the
        quest is created — relabelling a live GoGoQuest would exempt it
        from the one-at-a-time rule — so this is a plain read-out once
        the quest exists.

        Deliberately unstyled beyond the surrounding form: the design
        for this belongs to the UX round, not to the rule that makes it
        possible.
      */}
      <section className="mb-6">
        <label
          htmlFor="quest-campaign-type"
          className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
        >
          Quest kind
        </label>
        {creatingNew ? (
          <select
            id="quest-campaign-type"
            aria-label="Quest kind"
            value={campaignDraft.questType}
            onChange={(event) =>
              setCampaignDraft((draft) => ({
                ...draft,
                questType: event.target.value === "sponsor" ? "sponsor" : "ggq",
              }))
            }
            className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm disabled:cursor-not-allowed disabled:opacity-60 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
          >
            <option value="ggq">GoGoQuest — the monthly campaign</option>
            <option value="sponsor">Sponsor quest</option>
          </select>
        ) : (
          <p
            data-testid="quest-campaign-type"
            className="flex h-11 items-center text-sm text-gray-700 dark:text-gray-300"
          >
            {campaignDraft.questType === "sponsor"
              ? "Sponsor quest"
              : "GoGoQuest — the monthly campaign"}
          </p>
        )}
        <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
          {creatingNew
            ? "Only one GoGoQuest can run at a time. Sponsor quests can run alongside it, and alongside each other."
            : "Set when the quest was created and cannot be changed."}
        </p>
      </section>

      {/*
        The line the customer reads on the quest card.
        Unlike Quest name, which never leaves this screen, this is
        customer copy — with two quests live at once, "GoGoQuest" and
        "Sponsor quest" is not enough to choose between them.

        Not gated on canEditCampaignEconomics: this is presentation,
        like the social links, so a running quest can still fix a typo
        its customers are reading.
      */}
      <section className="mb-6">
        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label
              htmlFor="quest-campaign-description-th"
              className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
            >
              Card line (Thai)
            </label>
            <Input
              id="quest-campaign-description-th"
              name="quest-campaign-description-th"
              type="text"
              maxLength={160}
              value={campaignDraft.descriptionTh}
              placeholder="ช้อปที่โลตัสแล้วลุ้นรางวัล"
              onChange={(event) =>
                setCampaignDraft((draft) => ({
                  ...draft,
                  descriptionTh: event.target.value,
                }))
              }
            />
          </div>
          <div>
            <label
              htmlFor="quest-campaign-description-en"
              className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
            >
              Card line (English)
            </label>
            <Input
              id="quest-campaign-description-en"
              name="quest-campaign-description-en"
              type="text"
              maxLength={160}
              value={campaignDraft.descriptionEn}
              placeholder="Shop at Lotus's and win"
              onChange={(event) =>
                setCampaignDraft((draft) => ({
                  ...draft,
                  descriptionEn: event.target.value,
                }))
              }
            />
          </div>
        </div>
        <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
          One line customers read on the quest card, so they can tell this quest
          from the others running at the same time. Up to 160 characters each.
        </p>
      </section>

      <section className="mb-6">
        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <DatePicker
              id="quest-campaign-start-date"
              label="Start date and time"
              required
              ariaLabel="Quest start date and time"
              hint={BANGKOK_TIMEZONE_LABEL}
              enableTime
              altInput
              dateFormat={ADMIN_DATETIME_VALUE_FORMAT}
              altFormat={ADMIN_DATETIME_ALT_FORMAT}
              minuteIncrement={1}
              value={campaignDraft.startDate}
              disabled={!canEditCampaignEconomics}
              onValueChange={(value) =>
                setCampaignDraft((draft) => ({
                  ...draft,
                  startDate: value,
                }))
              }
            />
          </div>
          <div>
            <DatePicker
              id="quest-campaign-end-date"
              label="End date and time"
              required
              ariaLabel="Quest end date and time"
              hint={BANGKOK_TIMEZONE_LABEL}
              enableTime
              altInput
              dateFormat={ADMIN_DATETIME_VALUE_FORMAT}
              altFormat={ADMIN_DATETIME_ALT_FORMAT}
              minuteIncrement={1}
              value={campaignDraft.endDate}
              disabled={!canEditCampaignEconomics}
              onValueChange={(value) =>
                setCampaignDraft((draft) => ({
                  ...draft,
                  endDate: value,
                }))
              }
            />
          </div>
          {scheduleValidationError ? (
            <p
              className="text-xs text-red-600 md:col-span-2 dark:text-red-400"
              role="alert"
            >
              {scheduleValidationError}
            </p>
          ) : null}
          {/*
            GGQ August 2026 was created 1h41m AFTER its own start
            instant, so it was born already-running and locked its own
            setup on the spot. The server guard that now refuses that is
            silent until you hit it; saying so here turns a refused save
            into something visible while there is still time to fix it.

            What is worth saying depends on whether the operator can
            still act on it, so the wording lives in
            `questScheduleAdvisory` — a finished quest gets nothing
            rather than being told to pick a later start.
          */}
          {stepperEnabled &&
          !scheduleValidationError &&
          campaignDraft.startDate &&
          campaignDraft.endDate &&
          scheduleAdvisory ? (
            <div className="md:col-span-2">
              {scheduleAdvisory.tone === "success" ? (
                <div className="border-success-200 border-l-success-500 bg-success-50 dark:border-success-800 dark:border-l-success-500 dark:bg-success-500/10 rounded-lg border border-l-4 px-4 py-3 text-sm">
                  <p className="text-success-800 dark:text-success-300 font-semibold">
                    {scheduleAdvisory.title}
                  </p>
                  <p className="text-success-700 dark:text-success-400 mt-0.5">
                    {scheduleAdvisory.body}
                  </p>
                </div>
              ) : (
                <div className="border-warning-200 border-l-warning-500 bg-warning-50 dark:border-warning-800 dark:border-l-warning-500 dark:bg-warning-500/10 rounded-lg border border-l-4 px-4 py-3 text-sm">
                  <p className="text-warning-800 dark:text-warning-300 font-semibold">
                    {scheduleAdvisory.title}
                  </p>
                  <p className="text-warning-700 dark:text-warning-400 mt-0.5">
                    {scheduleAdvisory.body}
                  </p>
                </div>
              )}
            </div>
          ) : null}
          <div>
            <Label>Status derived from schedule</Label>
            <div
              aria-label="Derived quest status"
              className="flex h-11 items-center rounded-lg border border-gray-200 bg-gray-50 px-4 dark:border-gray-800 dark:bg-gray-900"
            >
              <Badge
                size="sm"
                color={questStatusBadgeColor(derivedCampaignStatus)}
              >
                {questStatusLabel(derivedCampaignStatus)}
              </Badge>
            </div>
          </div>
          <div>
            <Label htmlFor="quest-campaign-facebook-page" optional>
              Facebook page
            </Label>
            <Input
              id="quest-campaign-facebook-page"
              name="facebook_page"
              value={campaignDraft.facebookPage}
              disabled={!canEditCampaignEconomics}
              onChange={(e) =>
                setCampaignDraft((draft) => ({
                  ...draft,
                  facebookPage: e.target.value,
                }))
              }
            />
          </div>
          <div>
            <Label htmlFor="quest-campaign-facebook-post" optional>
              Facebook post
            </Label>
            <Input
              id="quest-campaign-facebook-post"
              name="facebook_post"
              value={campaignDraft.facebookPost}
              disabled={!canEditCampaignEconomics}
              onChange={(e) =>
                setCampaignDraft((draft) => ({
                  ...draft,
                  facebookPost: e.target.value,
                }))
              }
            />
          </div>
          <div>
            <Label htmlFor="quest-campaign-line-link" optional>
              LINE link
            </Label>
            <Input
              id="quest-campaign-line-link"
              name="line"
              value={campaignDraft.line}
              disabled={!canEditCampaignEconomics}
              onChange={(e) =>
                setCampaignDraft((draft) => ({
                  ...draft,
                  line: e.target.value,
                }))
              }
            />
          </div>
        </div>

        <QuestBannerSlots model={model} />
      </section>

      <QuestRevisionPanel model={model} />
    </>
  );
}
