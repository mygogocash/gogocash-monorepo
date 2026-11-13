"use client";

import { useState } from "react";
import type { AdminV2EmailCatalogEvent } from "@gogocash/contracts";

import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import KeyValueList from "../ui/KeyValueList";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import {
  channelLine,
  englishWords,
  notSentYet,
  sendRule,
  sentByServerLine,
  WORD_LANGUAGES,
  wordsMissing,
  wordsNotWritten,
} from "./catalogModel";
import EmailPreviewDialog from "./EmailPreviewDialog";

type Props = {
  event: AdminV2EmailCatalogEvent | null;
  onClose: () => void;
  /**
   * Where focus goes on close when the panel has no opener of its own (a
   * Safari tap never focuses the row it presses; a copied link has no row):
   * the message's row (DetailPanel's `returnFocus`).
   */
  returnFocus?: () => HTMLElement | null;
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

function MissingWords({ text }: { text: string }) {
  return <p className="text-ggc-body text-ggc-ink-muted m-0">{text}</p>;
}

/**
 * Board 1B · A message opened: when it sends, channels, whether the server
 * sends it at all (#5723), and its English, Thai and Vietnamese words (read
 * only). Words wait on #4262; a slot still in English says so, and a slot the
 * server did not send says it is not available yet. Preview email (#5723
 * slice 2.2) opens the email the server renders for a send.
 */
export default function MessagePanel({ event, onClose, returnFocus }: Props) {
  // The message whose preview is open. It is forgotten when the open message
  // changes or closes: a Back closes the message under its preview without
  // touching this, and opening that message again would draw the preview.
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const eventKey = event?.key ?? null;
  const [shownKey, setShownKey] = useState(eventKey);
  if (eventKey !== shownKey) {
    setShownKey(eventKey);
    setPreviewKey(null);
  }
  const open = Boolean(event);
  const waiting = event ? wordsMissing(event) : false;
  const en = event ? englishWords(event.words) : null;
  const unsent = event ? notSentYet(event) : false;
  const sentLine = event ? sentByServerLine(event.sent_by_code) : null;
  const pills =
    event && (unsent || event.always_send) ? (
      <span className="flex flex-wrap gap-1.5">
        {unsent ? <StatusPill label="Not sent yet" tone="warning" /> : null}
        {event.always_send ? (
          <StatusPill label="Always sent" tone="neutral" />
        ) : null}
      </span>
    ) : undefined;

  return (
    <DetailPanel
      open={open}
      title={event?.label ?? "Message"}
      density="roomy"
      closeLabel="Close message"
      recordId={event?.key}
      onClose={onClose}
      returnFocus={returnFocus}
      status={pills}
    >
      {event ? (
        <>
          <DetailPanelSection title="Sending">
            <KeyValueList
              parts={[
                {
                  items: [
                    ...(sentLine === null
                      ? []
                      : [{ label: "Sent by the server", value: sentLine }]),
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
          <DetailPanelSection title="Preview">
            <div className="flex flex-col items-start gap-2">
              <p className="text-ggc-body text-ggc-ink-muted m-0">
                The email as a send renders it, in English, Thai or Vietnamese,
                at 375 px or 600 px wide, with sample values.
              </p>
              <Button
                variant="secondary"
                icon="eye"
                onClick={() => setPreviewKey(event.key)}
              >
                Preview email
              </Button>
            </div>
            {previewKey === event.key ? (
              <EmailPreviewDialog
                event={event}
                onClose={() => setPreviewKey(null)}
              />
            ) : null}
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
                  <WordsBlock
                    heading="Vietnamese"
                    subject="Tiêu đề mẫu"
                    lines={["Dòng mẫu 1,290.00 THB"]}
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
                  <MissingWords text="English words are not available yet." />
                )}
                {WORD_LANGUAGES.filter(
                  (language) => language.locale !== "en",
                ).map(({ locale, heading }) => {
                  const slot = event.words?.[locale];
                  if (!slot) {
                    return (
                      <MissingWords
                        key={locale}
                        text={`${heading} words are not available yet.`}
                      />
                    );
                  }
                  if (wordsNotWritten(event.words, locale)) {
                    return (
                      <MissingWords
                        key={locale}
                        text={`${heading} words are not written yet.`}
                      />
                    );
                  }
                  return (
                    <WordsBlock
                      key={locale}
                      heading={heading}
                      subject={slot.subject}
                      lines={slot.lines}
                    />
                  );
                })}
              </div>
            )}
          </DetailPanelSection>
        </>
      ) : null}
    </DetailPanel>
  );
}
