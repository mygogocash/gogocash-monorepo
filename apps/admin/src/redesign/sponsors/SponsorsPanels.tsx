"use client";

/**
 * Create panels for Sponsors redesign (#4254): add sponsor, campaign, mission.
 */

import type { FormEvent } from "react";

import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import type {
  CampaignDraft,
  MissionDraft,
  SponsorDraft,
} from "./sponsorsModel";

export type SponsorsPanelKind = "sponsor" | "campaign" | "mission";

type AccountOption = { value: string; label: string };
type QuestOption = { value: string; label: string };
type CampaignOption = { value: string; label: string };

type CommonProps = {
  open: boolean;
  canWrite: boolean;
  saving: boolean;
  saveError: string | null;
  onClose: () => void;
  onSave: () => void;
};

type SponsorPanelProps = CommonProps & {
  kind: "sponsor";
  draft: SponsorDraft;
  onChange: (next: SponsorDraft) => void;
};

type CampaignPanelProps = CommonProps & {
  kind: "campaign";
  draft: CampaignDraft;
  onChange: (next: CampaignDraft) => void;
  accounts: readonly AccountOption[];
  quests: readonly QuestOption[];
};

type MissionPanelProps = CommonProps & {
  kind: "mission";
  draft: MissionDraft;
  onChange: (next: MissionDraft) => void;
  campaigns: readonly CampaignOption[];
};

export type SponsorsPanelsProps =
  SponsorPanelProps | CampaignPanelProps | MissionPanelProps;

function panelTitle(kind: SponsorsPanelKind): string {
  switch (kind) {
    case "sponsor":
      return "Add a sponsor";
    case "campaign":
      return "Add a campaign";
    case "mission":
      return "Add a mission";
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

/**
 * Roomy 440px create panel for sponsors, campaigns, or missions.
 */
export default function SponsorsPanels(props: SponsorsPanelsProps) {
  const { open, kind, canWrite, saving, saveError, onClose, onSave } = props;
  const readOnly = !canWrite;
  const formId = `sponsors-${kind}-form`;

  return (
    <DetailPanel
      open={open}
      title={panelTitle(kind)}
      density="roomy"
      closeLabel={`Close ${panelTitle(kind).toLowerCase()}`}
      onClose={onClose}
      footer={
        canWrite ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              size="header"
              onClick={onClose}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form={formId}
              variant="primary"
              size="header"
              disabled={saving}
            >
              {saving ? "Saving…" : "Save"}
            </Button>
          </div>
        ) : null
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-5"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          if (!readOnly) onSave();
        }}
      >
        {saveError ? <Notice tone="rule">{saveError}</Notice> : null}

        {kind === "sponsor" ? (
          <SponsorFields
            draft={props.draft}
            onChange={props.onChange}
            readOnly={readOnly}
            busy={saving}
          />
        ) : null}

        {kind === "campaign" ? (
          <CampaignFields
            draft={props.draft}
            onChange={props.onChange}
            accounts={props.accounts}
            quests={props.quests}
            readOnly={readOnly}
            busy={saving}
          />
        ) : null}

        {kind === "mission" ? (
          <MissionFields
            draft={props.draft}
            onChange={props.onChange}
            campaigns={props.campaigns}
            readOnly={readOnly}
            busy={saving}
          />
        ) : null}
      </form>
    </DetailPanel>
  );
}

function SponsorFields({
  draft,
  onChange,
  readOnly,
  busy,
}: {
  draft: SponsorDraft;
  onChange: (next: SponsorDraft) => void;
  readOnly: boolean;
  busy: boolean;
}) {
  return (
    <DetailPanelSection title="Sponsor">
      <div className="flex flex-col gap-3">
        <FormField
          label="Legal name"
          value={draft.legal_name}
          disabled={readOnly || busy}
          onChange={(event) =>
            onChange({ ...draft, legal_name: event.target.value })
          }
        />
        <FormField
          label="Tax ID"
          value={draft.tax_id}
          disabled={readOnly || busy}
          onChange={(event) =>
            onChange({ ...draft, tax_id: event.target.value })
          }
        />
        <FormField
          label="Billing email"
          type="email"
          value={draft.billing_email}
          disabled={readOnly || busy}
          onChange={(event) =>
            onChange({ ...draft, billing_email: event.target.value })
          }
        />
        <FormField
          as="select"
          label="Partner type"
          options={[
            { value: "ecom", label: "E-commerce" },
            { value: "saas", label: "SaaS" },
          ]}
          value={draft.partner_type}
          disabled={readOnly || busy}
          onChange={(event) =>
            onChange({
              ...draft,
              partner_type: event.target.value as "ecom" | "saas",
            })
          }
        />
      </div>
    </DetailPanelSection>
  );
}

function CampaignFields({
  draft,
  onChange,
  accounts,
  quests,
  readOnly,
  busy,
}: {
  draft: CampaignDraft;
  onChange: (next: CampaignDraft) => void;
  accounts: readonly AccountOption[];
  quests: readonly QuestOption[];
  readOnly: boolean;
  busy: boolean;
}) {
  return (
    <DetailPanelSection title="Campaign">
      <div className="flex flex-col gap-3">
        <FormField
          as="select"
          label="Sponsor"
          options={[{ value: "", label: "Select sponsor…" }, ...accounts]}
          value={draft.account_id}
          disabled={readOnly || busy}
          onChange={(event) =>
            onChange({ ...draft, account_id: event.target.value })
          }
        />
        <FormField
          as="select"
          label="Quest"
          options={[{ value: "", label: "Select quest…" }, ...quests]}
          value={draft.quest_id}
          disabled={readOnly || busy}
          onChange={(event) =>
            onChange({ ...draft, quest_id: event.target.value })
          }
        />
        <FormField
          label="Month"
          placeholder="YYYY-MM"
          value={draft.month}
          disabled={readOnly || busy}
          help="Billing month as YYYY-MM."
          onChange={(event) =>
            onChange({ ...draft, month: event.target.value })
          }
        />
        <FormField
          as="select"
          label="Package"
          options={[
            { value: "spark", label: "Spark" },
            { value: "launch", label: "Launch" },
          ]}
          value={draft.sku}
          disabled={readOnly || busy}
          onChange={(event) =>
            onChange({
              ...draft,
              sku: event.target.value as "spark" | "launch",
            })
          }
        />
        <FormField
          label="Slot fee"
          value={draft.slot_fee_thb}
          disabled={readOnly || busy}
          help="THB, cut to 2 decimals."
          onChange={(event) =>
            onChange({ ...draft, slot_fee_thb: event.target.value })
          }
        />
        <FormField
          as="select"
          label="CPA type"
          options={[
            { value: "fixed_thb", label: "Fixed THB" },
            { value: "percent_gmv", label: "Percent of GMV" },
          ]}
          value={draft.cpa_type}
          disabled={readOnly || busy}
          onChange={(event) =>
            onChange({
              ...draft,
              cpa_type: event.target.value as "fixed_thb" | "percent_gmv",
            })
          }
        />
        {draft.cpa_type === "fixed_thb" ? (
          <FormField
            label="CPA value"
            value={draft.cpa_value_thb}
            disabled={readOnly || busy}
            help="THB per confirmed sign-up."
            onChange={(event) =>
              onChange({ ...draft, cpa_value_thb: event.target.value })
            }
          />
        ) : (
          <FormField
            label="CPA percent"
            value={draft.cpa_percent_bps}
            disabled={readOnly || busy}
            help="Whole basis points (100 = 1%)."
            onChange={(event) =>
              onChange({ ...draft, cpa_percent_bps: event.target.value })
            }
          />
        )}
        <FormField
          label="Multiplier cap"
          value={draft.multiplier_cap}
          disabled={readOnly || busy}
          onChange={(event) =>
            onChange({ ...draft, multiplier_cap: event.target.value })
          }
        />
        <FormField
          label="Margin worksheet URL"
          type="url"
          value={draft.margin_worksheet_url}
          disabled={readOnly || busy}
          onChange={(event) =>
            onChange({ ...draft, margin_worksheet_url: event.target.value })
          }
        />
      </div>
    </DetailPanelSection>
  );
}

function MissionFields({
  draft,
  onChange,
  campaigns,
  readOnly,
  busy,
}: {
  draft: MissionDraft;
  onChange: (next: MissionDraft) => void;
  campaigns: readonly CampaignOption[];
  readOnly: boolean;
  busy: boolean;
}) {
  return (
    <DetailPanelSection title="Mission">
      <div className="flex flex-col gap-3">
        <FormField
          as="select"
          label="Campaign"
          options={[{ value: "", label: "Select campaign…" }, ...campaigns]}
          value={draft.campaign_id}
          disabled={readOnly || busy}
          onChange={(event) =>
            onChange({ ...draft, campaign_id: event.target.value })
          }
        />
        <FormField
          label="Title (Thai)"
          value={draft.title_th}
          disabled={readOnly || busy}
          onChange={(event) =>
            onChange({ ...draft, title_th: event.target.value })
          }
        />
        <FormField
          label="Title (English)"
          optional
          value={draft.title_en}
          disabled={readOnly || busy}
          onChange={(event) =>
            onChange({ ...draft, title_en: event.target.value })
          }
        />
        <FormField
          label="CTA label (Thai)"
          value={draft.cta_label_th}
          disabled={readOnly || busy}
          onChange={(event) =>
            onChange({ ...draft, cta_label_th: event.target.value })
          }
        />
        <FormField
          label="Creative URL"
          type="url"
          value={draft.creative_url}
          disabled={readOnly || busy}
          onChange={(event) =>
            onChange({ ...draft, creative_url: event.target.value })
          }
        />
        <FormField
          label="Destination URL"
          type="url"
          value={draft.destination_url}
          disabled={readOnly || busy}
          onChange={(event) =>
            onChange({ ...draft, destination_url: event.target.value })
          }
        />
        <FormField
          label="Multiplier"
          value={draft.multiplier}
          disabled={readOnly || busy}
          onChange={(event) =>
            onChange({ ...draft, multiplier: event.target.value })
          }
        />
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            role="switch"
            aria-checked={draft.sponsored_badge_required}
            aria-label="Sponsored badge required"
            disabled={readOnly || busy}
            onClick={() =>
              onChange({
                ...draft,
                sponsored_badge_required: !draft.sponsored_badge_required,
              })
            }
            className={`rounded-ggc-pill focus-visible:outline-ggc-focus relative inline-flex h-6 w-10 items-center border-0 p-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed ${
              draft.sponsored_badge_required
                ? "bg-ggc-accent"
                : "bg-ggc-line-strong"
            }`}
          >
            <span
              aria-hidden="true"
              className={`bg-ggc-on-accent rounded-ggc-pill h-5 w-5 transition-transform motion-reduce:transition-none ${
                draft.sponsored_badge_required
                  ? "translate-x-4"
                  : "translate-x-0"
              }`}
            />
          </button>
          <span className="text-ggc-body text-ggc-ink">
            Sponsored badge required
          </span>
        </div>
      </div>
    </DetailPanelSection>
  );
}
