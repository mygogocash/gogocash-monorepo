"use client";

import Button, { ButtonLink } from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import { CopyButton } from "../ui/IdCopy";
import KeyValueList from "../ui/KeyValueList";

import {
  linkedRecordsHref,
  type TrackingLinkListRow,
} from "./trackingLinksModel";

export type TrackingLinkPanelProps = {
  open: boolean;
  row: TrackingLinkListRow | null;
  onClose: () => void;
};

/**
 * Board 1B — one link opened. Roomy 440px. Read-only: no edit for any role.
 */
export default function TrackingLinkPanel({
  open,
  row,
  onClose,
}: TrackingLinkPanelProps) {
  return (
    <DetailPanel
      open={open && row !== null}
      onClose={onClose}
      title={row?.shop ?? "Tracking link"}
      density="roomy"
      footer={
        row ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <ButtonLink
              href={linkedRecordsHref(row.userId)}
              variant="secondary"
            >
              Find linked records
            </ButtonLink>
            <Button type="button" variant="secondary" onClick={onClose}>
              Close
            </Button>
          </div>
        ) : null
      }
    >
      {row ? (
        <div className="flex flex-col gap-4">
          <DetailPanelSection title="Member">
            <KeyValueList
              parts={[
                {
                  items: [
                    {
                      label: "Email",
                      value: row.email,
                      copy: { text: row.email, label: "Copy email" },
                    },
                    {
                      label: "User ID",
                      value: row.userId,
                      mono: true,
                      copy: { text: row.userId, label: "Copy user ID" },
                    },
                  ],
                },
              ]}
            />
          </DetailPanelSection>

          <DetailPanelSection title="Shop and partner">
            <KeyValueList
              parts={[
                {
                  items: [
                    { label: "Shop", value: row.shop },
                    { label: "Partner", value: row.partner },
                    { label: "Clicks", value: String(row.clicks) },
                    { label: "Made", value: row.madeLine },
                    { label: "Last used", value: row.lastUsedLine },
                  ],
                },
              ]}
            />
          </DetailPanelSection>

          <DetailPanelSection title="Full link">
            <div className="flex items-start gap-2">
              <p className="text-ggc-body text-ggc-ink m-0 min-w-0 flex-1 font-mono break-all">
                {row.deeplink}
              </p>
              <CopyButton
                value={row.deeplink}
                label="Copy tracking link"
                withText
              />
            </div>
          </DetailPanelSection>
        </div>
      ) : null}
    </DetailPanel>
  );
}
