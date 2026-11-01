"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { AdminV2EmailCatalogEvent } from "@gogocash/contracts";

import { getEmailCatalog } from "@/lib/api/adminV2SettingsInboxStoreApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import PageHeader from "../PageHeader";
import DetailPanelDock from "../ui/DetailPanelDock";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import { channelLine, groupEvents } from "./catalogModel";
import MessagePanel from "./MessagePanel";

/**
 * Page 79, Transactional emails (#4271): every message GoGoCash sends members
 * by itself, how it is sent, and whether members can turn it off. Read only.
 * Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=transactional-emails on
 * `/notifications?tab=catalog`.
 */
export default function TransactionalEmailsPage() {
  const catalog = useQuery({
    queryKey: ["admin", "emails", "catalog"],
    queryFn: getEmailCatalog,
  });
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  const events = catalog.data?.events ?? [];
  const selected =
    events.find((event) => event.key === selectedKey) ??
    (null as AdminV2EmailCatalogEvent | null);
  const groups = groupEvents(events);

  let body;
  if (catalog.isPending) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={6}
        label="Loading transactional emails"
      />
    );
  } else if (catalog.isError) {
    body = (
      <StateBlock
        variant="error"
        what="transactional emails"
        reason={getApiErrorMessage(catalog.error, "the server did not answer.")}
        onRetry={() => void catalog.refetch()}
      />
    );
  } else if (events.length === 0) {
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
                    onClick={() => setSelectedKey(event.key)}
                    aria-pressed={selectedKey === event.key}
                  >
                    <div className="min-w-0">
                      <p className="text-ggc-body text-ggc-ink m-0 font-medium">
                        {event.label}
                      </p>
                      <p className="text-ggc-body text-ggc-ink-muted m-0 mt-0.5">
                        {channelLine(event.channels)}
                      </p>
                    </div>
                    {event.always_send ? (
                      <StatusPill label="Always sent" tone="neutral" />
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    );
  }

  return (
    <div className="relative mx-auto flex w-full max-w-[1040px] flex-col gap-6">
      <PageHeader
        title="Transactional emails"
        icon="chat"
        subtitle="Every message GoGoCash sends members by itself, how it is sent, and whether members can turn it off. Words and sending are set in the server."
      />
      {body}
      <DetailPanelDock>
        <MessagePanel event={selected} onClose={() => setSelectedKey(null)} />
      </DetailPanelDock>
    </div>
  );
}
