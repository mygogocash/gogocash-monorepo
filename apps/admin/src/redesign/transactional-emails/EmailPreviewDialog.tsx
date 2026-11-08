"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type {
  AdminV2EmailCatalogEvent,
  AdminV2EmailPreviewFormat,
  AdminV2EmailWordLocale,
} from "@gogocash/contracts";

import { getEmailPreview } from "@/lib/api/adminV2SettingsInboxStoreApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import Dialog from "../ui/Dialog";
import RangeToggle from "../ui/RangeToggle";
import RefusalLine from "../ui/RefusalLine";
import StateBlock from "../ui/StateBlock";
import { isRefusal } from "../ui/refusal";

const LANGUAGES = ["English", "Thai", "Vietnamese"] as const;
type Language = (typeof LANGUAGES)[number];
const LOCALE_OF: Record<Language, AdminV2EmailWordLocale> = {
  English: "en",
  Thai: "th",
  Vietnamese: "vi",
};
const LANGUAGE_OF: Record<string, Language> = {
  en: "English",
  th: "Thai",
  vi: "Vietnamese",
};

const VIEWS = ["Email", "Plain text"] as const;
type View = (typeof VIEWS)[number];
const FORMAT_OF: Record<View, AdminV2EmailPreviewFormat> = {
  Email: "html",
  "Plain text": "text",
};

/** The two widths the card asks for: a phone, and a desktop mail reader. */
const WIDTHS = ["375 px", "600 px"] as const;
type Width = (typeof WIDTHS)[number];
const PX_OF: Record<Width, number> = { "375 px": 375, "600 px": 600 };

/**
 * `sandbox=""` turns on every restriction: the email's HTML runs no script,
 * has an opaque origin (no cookies, storage or admin session), and cannot
 * submit a form, open a pop-up or move the admin's page. `srcDoc` keeps it off
 * the network as a page of its own; only its images load.
 */
const NO_PERMISSIONS = "";

function Toggle({
  caption,
  children,
}: {
  caption: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span aria-hidden className="text-ggc-caption text-ggc-ink-muted">
        {caption}
      </span>
      {children}
    </div>
  );
}

type Props = {
  event: AdminV2EmailCatalogEvent;
  onClose: () => void;
};

/**
 * #5723 slice 2.2 · A message's real preview: the email the server renders
 * for a send, from fixed sample values (never a member's data). English,
 * Thai or Vietnamese; the HTML email at 375 px or 600 px, or its plain-text
 * part. The HTML sits in a frame that runs nothing and shares nothing with
 * the admin. Each language and shape is read once, when it is first shown.
 */
export default function EmailPreviewDialog({ event, onClose }: Props) {
  const [language, setLanguage] = useState<Language>("English");
  const [view, setView] = useState<View>("Email");
  const [width, setWidth] = useState<Width>("375 px");
  const locale = LOCALE_OF[language];
  const format = FORMAT_OF[view];

  const preview = useQuery({
    queryKey: ["admin", "emails", "preview", event.key, locale, format],
    queryFn: () => getEmailPreview(event.key, { locale, format }),
  });
  const data = preview.data;

  // Try again goes away when its read answers (the email, or a refusal), so
  // focus moves to what took its place instead of falling to the page body
  // (rule 8). Focus the admin has moved since stays where it is.
  const retried = useRef(false);
  const outcomeRef = useRef<HTMLDivElement>(null);
  // The read can start and answer within one render, so the effect follows
  // the answer's time as well as the fetching flag.
  const fetching = preview.isFetching;
  const answeredAt = Math.max(preview.dataUpdatedAt, preview.errorUpdatedAt);
  useEffect(() => {
    if (fetching || !retried.current) return;
    retried.current = false;
    const active = document.activeElement;
    if (active === null || active === document.body) {
      outcomeRef.current?.focus();
    }
  }, [fetching, answeredAt]);
  function tryAgain() {
    retried.current = true;
    void preview.refetch();
  }

  let body: ReactNode;
  if (preview.isPending) {
    body = (
      <StateBlock
        variant="loading"
        shape="lines"
        count={6}
        label="Loading the email preview"
      />
    );
  } else if (preview.isError && isRefusal(preview.error)) {
    // A 403: the server's words, and no Try again (rule 11).
    body = <RefusalLine error={preview.error} />;
  } else if (preview.isError) {
    body = (
      <StateBlock
        variant="error"
        what="the email preview"
        reason={getApiErrorMessage(preview.error, "the server did not answer.")}
        onRetry={tryAgain}
      />
    );
  } else if (data) {
    const fellBack = data.rendered_locale !== data.locale;
    body = (
      <div className="flex flex-col gap-3">
        <p className="text-ggc-body text-ggc-ink m-0">
          <span className="text-ggc-ink-muted">Subject: </span>
          <span className="font-medium">{data.subject}</span>
        </p>
        {fellBack ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            {`The ${language} words are not written yet, so members who read ${language} get this email in ${LANGUAGE_OF[data.rendered_locale] ?? "English"}.`}
          </p>
        ) : null}
        {data.format === "html" ? (
          // A 600 px email is wider than a phone: the box scrolls sideways,
          // never the page, and takes focus so the keyboard can scroll it.
          <div
            role="region"
            aria-label={`Email at ${width}`}
            tabIndex={0}
            className="rounded-ggc-lg border-ggc-line bg-ggc-subtle focus-visible:outline-ggc-focus max-w-full overflow-x-auto border p-3 focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            <iframe
              title={`${event.label} email, ${language}, ${width} wide`}
              sandbox={NO_PERMISSIONS}
              referrerPolicy="no-referrer"
              srcDoc={data.body}
              style={{ width: `${PX_OF[width]}px` }}
              className="rounded-ggc-md mx-auto block h-[640px] max-w-none border-0"
            />
          </div>
        ) : (
          <pre
            lang={data.rendered_locale}
            className="rounded-ggc-lg border-ggc-line bg-ggc-subtle font-ggc text-ggc-body text-ggc-ink m-0 border p-4 break-words whitespace-pre-wrap"
          >
            {data.body}
          </pre>
        )}
      </div>
    );
  }

  return (
    <Dialog
      title={`Preview: ${event.label}`}
      subtitle="The email a send renders, with sample values, never a member's data."
      closeLabel="Close preview"
      width={760}
      onClose={onClose}
    >
      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <Toggle caption="Language">
          <RangeToggle
            label="Language"
            options={LANGUAGES}
            value={language}
            onChange={setLanguage}
          />
        </Toggle>
        <Toggle caption="Show">
          <RangeToggle
            label="Show"
            options={VIEWS}
            value={view}
            onChange={setView}
          />
        </Toggle>
        {view === "Email" ? (
          <Toggle caption="Width">
            <RangeToggle
              label="Width"
              options={WIDTHS}
              value={width}
              onChange={setWidth}
            />
          </Toggle>
        ) : null}
      </div>
      <div ref={outcomeRef} tabIndex={-1} className="outline-none">
        {body}
      </div>
    </Dialog>
  );
}
