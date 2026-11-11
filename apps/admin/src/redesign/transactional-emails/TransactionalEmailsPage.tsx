"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type {
  AdminV2EmailCatalogEvent,
  AdminV2EmailSystemEmail,
} from "@gogocash/contracts";

import { getEmailCatalog } from "@/lib/api/adminV2SettingsInboxStoreApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import PageHeader from "../PageHeader";
import { ButtonLink } from "../ui/Button";
import DetailPanelDock from "../ui/DetailPanelDock";
import RefusalLine, { useRefusalFocus } from "../ui/RefusalLine";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import { isRefusal } from "../ui/refusal";
import { useAddressView } from "../ui/useAddressView";
import { messageCorrection, messageHref } from "./catalogAddress";
import {
  ALERT_ROUTING_PATH,
  audienceWord,
  channelLine,
  groupEvents,
  languagesLine,
  notSentYet,
  opsAlertsLine,
  systemEmailsOf,
} from "./catalogModel";
import EmailCountsSection from "./EmailCountsSection";
import MessagePanel from "./MessagePanel";
import PageContainer from "../ui/PageContainer";

/** The row pills: "Always sent" and, from the server's flag, "Not sent yet". */
function RowPills({
  alwaysSend,
  unsent,
}: {
  alwaysSend: boolean;
  unsent: boolean;
}) {
  if (!alwaysSend && !unsent) return null;
  return (
    <div className="flex shrink-0 flex-wrap gap-1.5">
      {unsent ? <StatusPill label="Not sent yet" tone="warning" /> : null}
      {alwaysSend ? <StatusPill label="Always sent" tone="neutral" /> : null}
    </div>
  );
}

const ROW =
  "flex w-full flex-col gap-1 px-4 py-3.5 sm:flex-row sm:items-start sm:justify-between sm:gap-4";

/** Greyed sample rows drawn while an older server sends no system list. */
function WaitingSystemRows() {
  return (
    <StateBlock variant="waiting">
      <ul className="rounded-ggc-xl border-ggc-line m-0 list-none border p-0">
        {["Sample code email", "Sample invite email"].map((label, index) => (
          <li
            key={label}
            className={index > 0 ? "border-ggc-line border-t" : ""}
          >
            <div className={ROW}>
              <div className="min-w-0">
                <p className="text-ggc-body text-ggc-ink m-0 font-medium">
                  {label}
                </p>
                <p className="text-ggc-body text-ggc-ink-muted m-0 mt-0.5">
                  When the server sends it.
                </p>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </StateBlock>
  );
}

/**
 * #5723: every email the server sends that is not a message above, then one
 * line for the ops alerts, which Alert routing lists. Rows are read only.
 * `emails` is null when the server sent no list (an older API): that part
 * waits on the server instead of reading as "there are none".
 */
function SystemEmails({
  emails,
  opsAlertCount,
}: {
  emails: readonly AdminV2EmailSystemEmail[] | null;
  opsAlertCount: number | undefined;
}) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-ggc-section-title text-ggc-ink m-0 font-bold">
        System emails
      </h2>
      <p className="text-ggc-body text-ggc-ink-muted m-0">
        Codes, invites and other emails the server sends by itself. Their words
        are set in the server.
      </p>
      {emails === null ? <WaitingSystemRows /> : null}
      <ul className="rounded-ggc-xl border-ggc-line m-0 list-none border p-0">
        {(emails ?? []).map((email, index) => (
          <li
            key={email.key}
            className={index > 0 ? "border-ggc-line border-t" : ""}
          >
            <div className={ROW}>
              <div className="min-w-0">
                <p className="text-ggc-body text-ggc-ink m-0 font-medium">
                  {email.label}
                </p>
                <p className="text-ggc-body text-ggc-ink-muted m-0 mt-0.5">
                  {email.when}
                </p>
                <p className="text-ggc-body text-ggc-ink-muted m-0 mt-0.5">
                  {`${audienceWord(email.audience)} · ${languagesLine(email.languages ?? [])}`}
                </p>
              </div>
              <RowPills alwaysSend={false} unsent={notSentYet(email)} />
            </div>
          </li>
        ))}
        <li
          className={
            emails && emails.length > 0 ? "border-ggc-line border-t" : ""
          }
        >
          <div className={ROW}>
            <div className="min-w-0">
              <p className="text-ggc-body text-ggc-ink m-0 font-medium">
                Ops alerts
              </p>
              <p className="text-ggc-body text-ggc-ink-muted m-0 mt-0.5">
                {`${opsAlertsLine(opsAlertCount)} Who gets each one is set on Alert routing.`}
              </p>
            </div>
            <ButtonLink
              href={ALERT_ROUTING_PATH}
              variant="text"
              trailingIcon="chevronRight"
            >
              Open Alert routing
            </ButtonLink>
          </div>
        </li>
      </ul>
    </section>
  );
}

/**
 * Page 79, Transactional emails (#4271): every message GoGoCash sends by
 * itself, how it is sent, and whether members can turn it off. Read only.
 * #5723 marks a message no code sends as "Not sent yet" and lists the system
 * emails and the ops alerts, so every email the server sends appears once,
 * and (slice 2.3) shows each message's sends over the last 30 days.
 * Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=transactional-emails on
 * `/notifications?tab=catalog`.
 */
export default function TransactionalEmailsPage() {
  const catalog = useQuery({
    queryKey: ["admin", "emails", "catalog"],
    queryFn: getEmailCatalog,
  });
  // Catalog keys contain dots, so they are not legal `open` ids. The open
  // message is `message` on the current address, and the route keeps `tab`.
  const address = useAddressView();
  const rawMessage = address.params.get("message");
  const openedHere = useRef<string | null>(null);
  const closing = useRef<string | null>(null);
  const [closingKey, setClosingKey] = useState<string | null>(null);
  const [seenMessage, setSeenMessage] = useState(rawMessage);
  if (rawMessage !== seenMessage) {
    setSeenMessage(rawMessage);
    if (closingKey !== null && rawMessage !== closingKey) setClosingKey(null);
  }
  const messageKey =
    rawMessage !== null && rawMessage !== "" && rawMessage !== closingKey
      ? rawMessage
      : null;
  const refused = catalog.isError && isRefusal(catalog.error);
  // A Try again that comes back refused takes the button away with it, so
  // focus goes to the refusal's words, never the page body (rule 8).
  const { ref: refusalRef, retried } = useRefusalFocus(refused);

  const events = catalog.data?.events ?? [];
  const systemEmails = systemEmailsOf(catalog.data);
  const selected =
    events.find((event) => event.key === messageKey) ??
    (null as AdminV2EmailCatalogEvent | null);
  const groups = groupEvents(events);

  useEffect(() => {
    if (openedHere.current !== null && openedHere.current !== rawMessage) {
      openedHere.current = null;
    }
    if (closing.current !== rawMessage) closing.current = null;
  }, [rawMessage]);

  useEffect(() => {
    const known = catalog.data
      ? catalog.data.events.map((event) => event.key)
      : null;
    const patch = messageCorrection(address.params, known);
    if (Object.keys(patch).length > 0) address.replace(patch);
  }, [address, catalog.data]);

  function openMessage(key: string) {
    const current = new URLSearchParams(window.location.search).get("message");
    if (current === key) return;
    const href = messageHref(key);
    if (current === null || current === "") {
      openedHere.current = key;
      address.push(href);
      return;
    }
    // One entry per open panel. A deep link has no mark, so it stays a rewrite.
    if (openedHere.current !== null) openedHere.current = key;
    address.replace(href);
  }

  function closeMessage() {
    const current = new URLSearchParams(window.location.search).get("message");
    if (current === null || current === "" || closing.current === current) {
      return;
    }
    setClosingKey(current);
    if (openedHere.current === current) {
      closing.current = current;
      openedHere.current = null;
      window.history.back();
      return;
    }
    address.replace({ message: null });
  }

  let body: ReactNode;
  if (catalog.isPending) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={6}
        label="Loading transactional emails"
      />
    );
  } else if (refused) {
    // A 403: the server's words and no Try again, since trying again cannot
    // change a refusal (rule 11).
    body = <RefusalLine ref={refusalRef} error={catalog.error} />;
  } else if (catalog.isError) {
    body = (
      <StateBlock
        variant="error"
        what="transactional emails"
        reason={getApiErrorMessage(catalog.error, "the server did not answer.")}
        onRetry={() => {
          retried();
          void catalog.refetch();
        }}
      />
    );
  } else if (events.length === 0 && (systemEmails ?? []).length === 0) {
    body = (
      <StateBlock
        variant="empty"
        title="No transactional messages"
        text="The server returned an empty catalog."
      />
    );
  } else {
    body = (
      <div className="flex flex-col gap-6">
        {groups.map((group) => (
          <section key={group.title} className="flex flex-col gap-2">
            <h2 className="text-ggc-section-title text-ggc-ink m-0 font-bold">
              {group.title}
            </h2>
            <ul className="rounded-ggc-xl border-ggc-line m-0 list-none border p-0">
              {group.events.map((event, index) => (
                <li
                  key={event.key}
                  className={index > 0 ? "border-ggc-line border-t" : ""}
                >
                  <button
                    type="button"
                    className="font-ggc hover:bg-ggc-subtle focus-visible:outline-ggc-focus flex w-full flex-col gap-1 px-4 py-3.5 text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px] sm:flex-row sm:items-start sm:justify-between sm:gap-4"
                    onClick={() => openMessage(event.key)}
                    aria-pressed={messageKey === event.key}
                  >
                    <div className="min-w-0">
                      <p className="text-ggc-body text-ggc-ink m-0 font-medium">
                        {event.label}
                      </p>
                      <p className="text-ggc-body text-ggc-ink-muted m-0 mt-0.5">
                        {channelLine(event.channels)}
                      </p>
                    </div>
                    <RowPills
                      alwaysSend={event.always_send}
                      unsent={notSentYet(event)}
                    />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {/* #5723 slice 2.3: each message's last 30 days, its own read. */}
        <EmailCountsSection events={events} />
        <SystemEmails
          emails={systemEmails}
          opsAlertCount={catalog.data?.ops_alert_count}
        />
      </div>
    );
  }

  return (
    <PageContainer width="wide" className="relative">
      <PageHeader
        title="Transactional emails"
        icon="chat"
        subtitle="Every message and email GoGoCash sends by itself, how it is sent, and whether members can turn it off. Words and sending are set in the server."
      />
      {body}
      <DetailPanelDock>
        <MessagePanel event={selected} onClose={closeMessage} />
      </DetailPanelDock>
    </PageContainer>
  );
}
