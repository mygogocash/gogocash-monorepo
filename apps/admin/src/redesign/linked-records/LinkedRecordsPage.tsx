"use client";

import { useQuery } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useId, useState, type FormEvent } from "react";

import {
  universalSearch,
  type UniversalSearchChain,
  type UniversalSearchResult,
} from "@/lib/api/universalSearchApi";
import { useLinkedSearch } from "@/hooks/useHandedSearch";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { memberSearchHref, opsSearchHref } from "@/lib/globalDashboardSearch";
import { LINKED_SEARCH_NOT_KEPT } from "@/lib/linkedSearchHandoff";

import PageHeader from "../PageHeader";
import Button, { ButtonLink } from "../ui/Button";
import FormField from "../ui/FormField";
import IdCopy, { CopyButton } from "../ui/IdCopy";
import KeyValueList from "../ui/KeyValueList";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import {
  KINDS_LINE,
  RESULTS_LIMIT,
  SEARCH_FAILED,
  SEARCH_MAX_LENGTH,
  SEARCH_TOO_LONG,
  SHORTCUT_LINE,
  chainEntries,
  chainMemberName,
  chainTitle,
  emptyChainText,
  foundLine,
  memberFacts,
  nothingFoundText,
  orderNumberLine,
  partialFailure,
  resultNotes,
  type ChainEntry,
} from "./linkedRecordsModel";

const SEARCH_LABEL = "ID, email, phone or order number";

/** The route's redesigned page; `useSearchParams` needs the boundary. */
export default function LinkedRecordsRoute() {
  return (
    <Suspense
      fallback={
        <p role="status" className="text-ggc-body text-ggc-ink-muted m-0">
          Loading…
        </p>
      }
    >
      <LinkedRecordsPage />
    </Suspense>
  );
}

/**
 * Page 23, Find linked records (#4208), behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=linked-records on `/ops-search`.
 *
 * Boards: 1A Find linked records, 1B Before a search, 1C Searching, 1D
 * Nothing found, 1E Could not search (a part of the chain could not be
 * read). Read only for every role: no edit or decision control.
 *
 * The address names the search. The command palette, which the top search
 * box and Cmd+K open, sends `/ops-search` (CommandPalette.tsx), and Find
 * writes the same kind of address,
 * so a page opened with a search runs it at once. An exact ID sits in the
 * address as `?q=`; anything else (an email, a phone number, a name) is
 * handed over in memory under `?ref=` and never sits in the address bar
 * (#5796 L4). After a reload that memory is gone, and the page says so.
 */
function LinkedRecordsPage() {
  const searchParams = useSearchParams();
  const router = useRouter();
  // Read once per address, so a search the tab later drops from memory stays
  // on screen (#5862 review L2).
  const { q, lost } = useLinkedSearch(searchParams);
  // The server answers a longer search with a 400 and still counts it against
  // the admin's 60 searches a minute, so one is never sent (#5214).
  const tooLong = q.length > SEARCH_MAX_LENGTH;

  const searchQ = useQuery({
    queryKey: ["admin", "linked-records", q],
    queryFn: () => universalSearch(q, { limit: RESULTS_LIMIT }),
    enabled: q !== "" && !tooLong,
    retry: false,
  });

  const find = (text: string) => {
    const next = text.trim();
    if (!next || next.length > SEARCH_MAX_LENGTH) return;
    // The same search again: the address does not change, so ask again.
    if (next === q) {
      void searchQ.refetch();
      return;
    }
    router.push(opsSearchHref(next));
  };

  return (
    <div className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5">
      <PageHeader
        title="Find linked records"
        icon="search"
        subtitle="Search one number to see the member and everything linked to it, oldest first. Nothing here changes a record."
      />
      <SearchForm q={q} onFind={find} />
      {q === "" ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          {lost ? LINKED_SEARCH_NOT_KEPT : SHORTCUT_LINE}
        </p>
      ) : tooLong ? (
        <StateBlock
          variant="empty"
          title="This search is too long"
          text={SEARCH_TOO_LONG}
        />
      ) : (
        <div
          aria-busy={searchQ.isFetching}
          className="flex min-w-0 flex-col gap-4"
        >
          <SearchResults
            q={q}
            loading={searchQ.isLoading}
            error={searchQ.isError ? searchQ.error : null}
            data={searchQ.data}
            onRetry={() => void searchQ.refetch()}
          />
        </div>
      )}
    </div>
  );
}

function SearchForm({
  q,
  onFind,
}: {
  q: string;
  onFind: (text: string) => void;
}) {
  const [draft, setDraft] = useState(q);
  // A new address (Cmd+K, Back) puts its search in the box. Adjusting during
  // render, as MissingConversionsPage.tsx does, keeps the box mounted and
  // focused; a `key` remount would drop the focus.
  const [shownQ, setShownQ] = useState(q);
  if (shownQ !== q) {
    setShownQ(q);
    setDraft(q);
  }
  const kindsId = useId();
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onFind(draft);
  };
  return (
    <form
      role="search"
      aria-label="Linked records search"
      onSubmit={onSubmit}
      className="flex flex-col gap-1.5"
    >
      <div className="flex flex-wrap items-end gap-3">
        <FormField
          label={SEARCH_LABEL}
          type="search"
          // No `name`: `preventDefault` covers the hydrated submit; without a
          // name a pre-hydration GET cannot put a typed email or phone into
          // `?q=` (#5816 / #5887 address rule).
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          autoComplete="off"
          maxLength={SEARCH_MAX_LENGTH}
          enterKeyHint="search"
          spellCheck={false}
          aria-describedby={kindsId}
          className="min-w-0 flex-[1_1_360px]"
        />
        <Button type="submit">Find</Button>
      </div>
      <p id={kindsId} className="text-ggc-caption text-ggc-ink-muted m-0">
        {KINDS_LINE}
      </p>
    </form>
  );
}

function SearchResults({
  q,
  loading,
  error,
  data,
  onRetry,
}: {
  q: string;
  loading: boolean;
  error: unknown;
  data: UniversalSearchResult | undefined;
  onRetry: () => void;
}) {
  if (loading) {
    return (
      <StateBlock
        variant="loading"
        shape="rows"
        count={3}
        label={`Searching for "${q}"`}
      />
    );
  }
  if (error) {
    return (
      <StateBlock
        variant="error"
        what="linked records"
        reason={getApiErrorMessage(error, SEARCH_FAILED)}
        onRetry={onRetry}
      />
    );
  }
  if (!data) return null;
  const partial = partialFailure(data);
  const orderLine = orderNumberLine(data);
  const emptyText = emptyChainText(data);
  if (data.chains.length === 0 && !partial) {
    return (
      <StateBlock
        variant="empty"
        title={`Nothing found for "${q}"`}
        text={nothingFoundText(data)}
      />
    );
  }
  return (
    <>
      {partial ? (
        <StateBlock
          variant="error"
          what={partial.what}
          reason={partial.reason}
          onRetry={onRetry}
        />
      ) : null}
      {data.chains.length > 0 ? (
        <p className="text-ggc-body text-ggc-ink m-0">
          <span className="font-bold">{foundLine(data.chains)}</span>
          {orderLine ? (
            <span className="text-ggc-ink-muted">{` · ${orderLine}`}</span>
          ) : null}
        </p>
      ) : null}
      {resultNotes(data).map((note) => (
        <p key={note} className="text-ggc-caption text-ggc-ink-muted m-0">
          {note}
        </p>
      ))}
      {data.chains.map((chain, index) => (
        <ChainCard
          key={chain.member?._id ?? `chain-${index}`}
          chain={chain}
          emptyText={emptyText}
        />
      ))}
    </>
  );
}

function ChainCard({
  chain,
  emptyText,
}: {
  chain: UniversalSearchChain;
  emptyText: string;
}) {
  const headingId = useId();
  const title = chainTitle(chain);
  const entries = chainEntries(chain);
  const member = chain.member;
  const name = chainMemberName(chain);
  return (
    <section
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        {member && !name ? (
          // D3: no username, so the user ID alone, once, with "Copy user
          // ID" (the kit MemberCell's words). The ID is the heading itself.
          <div className="flex max-w-full items-center gap-0.5">
            <h2
              id={headingId}
              className="font-ggc-mono text-ggc-id-body text-ggc-ink m-0 [overflow-wrap:anywhere]"
            >
              {title}
            </h2>
            <CopyButton value={member._id} label="Copy user ID" size={28} />
          </div>
        ) : (
          <div className="flex min-w-0 flex-col gap-0.5">
            <h2
              id={headingId}
              className="text-ggc-card-title text-ggc-ink m-0 font-bold [overflow-wrap:anywhere]"
            >
              {title}
            </h2>
            {member ? (
              <IdCopy id={member._id} copyLabel={`Copy user ID of ${title}`} />
            ) : null}
          </div>
        )}
        {member ? (
          <ButtonLink
            href={memberSearchHref(member)}
            size="sm"
            aria-label={`Open member ${title}`}
          >
            Open member
          </ButtonLink>
        ) : null}
      </div>
      <KeyValueList parts={[{ items: memberFacts(chain) }]} />
      {entries.length > 0 ? (
        <ol
          aria-label={`Linked records of ${title}, oldest first`}
          className="rounded-ggc-xl border-ggc-line bg-ggc-surface m-0 flex list-none flex-col border p-0"
        >
          {entries.map((entry) => (
            <ChainRow key={entry.key} entry={entry} />
          ))}
        </ol>
      ) : (
        <p className="text-ggc-body text-ggc-ink-muted m-0">{emptyText}</p>
      )}
    </section>
  );
}

function ChainRow({ entry }: { entry: ChainEntry }) {
  return (
    <li className="border-ggc-line flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-t px-4 py-3 first:border-t-0">
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-ggc-body text-ggc-ink font-bold">
            {entry.label}
          </span>
          {entry.pill ? <StatusPill {...entry.pill} /> : null}
        </div>
        <IdCopy id={entry.id} copyLabel={entry.copyLabel} />
        {entry.facts ? (
          <p className="text-ggc-caption text-ggc-ink-muted m-0">
            {entry.facts}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <span className="text-ggc-caption text-ggc-ink-muted tabular-nums">
          {entry.when}
        </span>
        {entry.href ? (
          <ButtonLink
            href={entry.href}
            variant="text"
            aria-label={entry.openLabel}
          >
            Open
          </ButtonLink>
        ) : null}
      </div>
    </li>
  );
}
