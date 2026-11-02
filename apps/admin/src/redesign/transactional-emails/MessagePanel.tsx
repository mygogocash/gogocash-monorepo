"use client";

import type { AdminV2EmailCatalogEvent } from "@gogocash/contracts";

import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import KeyValueList from "../ui/KeyValueList";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import {
  channelLine,
  englishWords,
  sendRule,
  thaiNotWritten,
  wordsMissing,
} from "./catalogModel";

type Props = {
  event: AdminV2EmailCatalogEvent | null;
  onClose: () => void;
};

function WordsBlock({
  heading,
  subject,
  lines,
}: {
  heading: string;
  subject: string;
  lines: readonly string[];
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-ggc-caption text-ggc-ink-muted m-0 font-medium">
        {heading}
      </p>
      <p className="text-ggc-body text-ggc-ink m-0 font-medium">{subject}</p>
      {lines.map((line) => (
        <p key={line} className="text-ggc-body text-ggc-ink-muted m-0">
          {line}
        </p>
      ))}
    </div>
  );
}

/**
 * Board 1B · A message opened: when it sends, channels, and Thai + English
 * words (read only). Words wait on #4262; a Thai slot still in English says so.
 */
export default function MessagePanel({ event, onClose }: Props) {
  const open = Boolean(event);
  const waiting = event ? wordsMissing(event) : false;
  const en = event ? englishWords(event.words) : null;
  const thMissing = event ? thaiNotWritten(event.words) : true;
  const th = !thMissing && event?.words?.th ? event.words.th : null;

  return (
    <DetailPanel
      open={open}
      title={event?.label ?? "Message"}
      density="roomy"
      closeLabel="Close message"
      recordId={event?.key}
      onClose={onClose}
      status={
        event?.always_send ? (
          <StatusPill label="Always sent" tone="neutral" />
        ) : undefined
      }
    >
      {event ? (
        <>
          <DetailPanelSection title="Sending">
            <KeyValueList
              parts={[
                {
                  items: [
                    { label: "When", value: sendRule(event.always_send) },
                    {
                      label: "Channels",
                      value: channelLine(event.channels),
                    },
                  ],
                },
              ]}
            />
          </DetailPanelSection>
          <DetailPanelSection title="Words">
            {waiting ? (
              <StateBlock variant="waiting">
                <div className="flex flex-col gap-3">
                  <WordsBlock
                    heading="English"
                    subject="Sample subject"
                    lines={["Sample body line with 1,290.00 THB."]}
                  />
                  <WordsBlock
                    heading="Thai"
                    subject="ข้อความตัวอย่าง"
                    lines={["บรรทัดตัวอย่าง 1,290.00 THB"]}
                  />
                </div>
              </StateBlock>
            ) : (
              <div className="flex flex-col gap-4">
                {en ? (
                  <WordsBlock
                    heading="English"
                    subject={en.subject}
                    lines={en.lines}
                  />
                ) : (
                  <p className="text-ggc-body text-ggc-ink-muted m-0">
                    English words are not available yet.
                  </p>
                )}
                {th ? (
                  <WordsBlock
                    heading="Thai"
                    subject={th.subject}
                    lines={th.lines}
                  />
                ) : (
                  <p className="text-ggc-body text-ggc-ink-muted m-0">
                    Thai words are not written yet.
                  </p>
                )}
              </div>
            )}
          </DetailPanelSection>
        </>
      ) : null}
    </DetailPanel>
  );
}
