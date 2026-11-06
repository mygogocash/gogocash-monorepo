"use client";

import {
  ADMIN_V2_INBOX_NOTE_MAX_LENGTH,
  ADMIN_V2_INBOX_NOTE_MESSAGE,
  type AdminV2InboxNote,
  type AdminV2InboxThreadView,
  type AdminV2MemberLookupHit,
} from "@gogocash/contracts";
import { useMutation } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";

import {
  addInboxNote,
  deleteInboxNote,
} from "@/lib/api/adminV2SettingsInboxStoreApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import { formatDateTimeLine } from "../format";
import { memberLinks } from "../member/memberLinks";
import Button, { ButtonLink, IconButton } from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import FormField from "../ui/FormField";
import IdCopy from "../ui/IdCopy";
import MemberLookupField from "../ui/MemberLookupField";
import { isRefusal } from "../ui/refusal";
import StateBlock from "../ui/StateBlock";
import type { ToastMessage } from "../ui/Toast";
import { linkInboxThread } from "./inboxApi";
import {
  CHANNEL_LABELS,
  countryWords,
  initials,
  isUnlinked,
  lastConversionWords,
  linkedHowWords,
  notesReady,
  writeOutcome,
} from "./inboxModel";
import {
  INBOX_WRITE_KEY,
  useInboxNotes,
  useInboxReread,
  useInboxWriting,
} from "./useInboxData";

type Props = {
  view: AdminV2InboxThreadView;
  name: string;
  mayWrite: boolean;
  /** The member lookup is Support and up; a custom role links by User ID. */
  mayLookUp: boolean;
  onToast: (message: ToastMessage) => void;
};

const CAPTION_STRONG = "text-ggc-caption text-ggc-ink-muted font-bold";

/** A User ID as the link route takes it (`@IsMongoId`). */
const USER_ID = /^[0-9a-f]{24}$/i;

const USER_ID_HINT =
  "Paste the member’s User ID. Finding a member by email needs the Support role.";

const USER_ID_PROBLEM = "A User ID is 24 characters, 0 to 9 and a to f.";

/** The member card's name, focused after a link replaces the link step. */
function memberNameId(threadId: string): string {
  return `inbox-member-${threadId}`;
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-ggc-caption text-ggc-ink-faint">{label}</dt>
      <dd className="text-ggc-body text-ggc-ink m-0">{value}</dd>
    </div>
  );
}

/** The note box and Save note, as drawn: under the notes, Save on the right. */
function NoteForm({
  id,
  value,
  onChange,
  disabled = false,
  busy = false,
  problem,
  onSubmit,
}: {
  id?: string;
  value: string;
  onChange: (text: string) => void;
  /** Greyed "Waiting on the server": the form cannot be used at all. */
  disabled?: boolean;
  /**
   * Another change runs. Save note stays focusable (a disabled button drops
   * focus to the page) and `save` ignores the press (review r3, L2).
   */
  busy?: boolean;
  problem: string | null;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-1.5">
      <FormField
        as="textarea"
        id={id}
        label="Note for other admins"
        hideLabel
        rows={3}
        placeholder="Add a note for other admins…"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        state={problem ? "invalid" : "default"}
        help={problem ?? undefined}
      />
      <span className="flex justify-end">
        <Button
          type="submit"
          variant="secondary"
          size="sm"
          disabled={disabled || !value.trim()}
          aria-disabled={busy || undefined}
          className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
        >
          Save note
        </Button>
      </span>
    </form>
  );
}

/**
 * Notes for admins (boards 1A to 1E): seen in all the member's chats, newest
 * first, each with a bin to delete it. Notes are #4273's next slice: on the
 * real API they are drawn greyed "Waiting on the server" and never asked for.
 */
function Notes({
  userId,
  mayWrite,
  onToast,
}: {
  userId: string;
  mayWrite: boolean;
  onToast: (message: ToastMessage) => void;
}) {
  const ready = notesReady();
  const notesQ = useInboxNotes(userId);
  const reread = useInboxReread();
  const writing = useInboxWriting();
  const boxId = useId();
  const headingId = useId();
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<AdminV2InboxNote | null>(null);
  const [deleteProblem, setDeleteProblem] = useState<string | null>(null);

  const add = useMutation({
    mutationKey: INBOX_WRITE_KEY,
    mutationFn: async (text: string) => {
      await addInboxNote(userId, { text });
      await reread({ userId });
    },
  });
  const remove = useMutation({
    mutationKey: INBOX_WRITE_KEY,
    mutationFn: async (noteId: string) => {
      await deleteInboxNote(userId, noteId);
      await reread({ userId });
    },
  });

  const heading = (
    <span className="flex flex-wrap items-baseline gap-1.5">
      <h3
        id={headingId}
        tabIndex={-1}
        className={`${CAPTION_STRONG} m-0 outline-none`}
      >
        Notes for admins
      </h3>
      <span className="text-ggc-caption text-ggc-ink-faint">
        Seen in all their chats
      </span>
    </span>
  );

  if (!ready) {
    // A viewer never gets the note box, greyed or not (review r1, L2).
    return (
      <section aria-labelledby={headingId} className="flex flex-col gap-2.5">
        {heading}
        {mayWrite ? (
          <StateBlock variant="waiting">
            <NoteForm
              value=""
              onChange={() => undefined}
              disabled
              problem={null}
              onSubmit={(event) => event.preventDefault()}
            />
          </StateBlock>
        ) : (
          <p className="text-ggc-caption text-ggc-ink-muted m-0">
            Waiting on the server
          </p>
        )}
      </section>
    );
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || writing) return;
    if (text.length > ADMIN_V2_INBOX_NOTE_MAX_LENGTH) {
      setProblem(ADMIN_V2_INBOX_NOTE_MESSAGE);
      return;
    }
    setProblem(null);
    try {
      await add.mutateAsync(text);
      setDraft("");
      onToast({ title: "Note saved" });
    } catch (error) {
      const outcome = writeOutcome(error);
      if (outcome.kind === "unknown") await reread({ userId });
      setProblem(outcome.words);
    }
    document.getElementById(boxId)?.focus();
  }

  async function confirmDelete() {
    if (!deleting) return;
    setDeleteProblem(null);
    try {
      await remove.mutateAsync(deleting.id);
      setDeleting(null);
      onToast({ title: "Note deleted" });
      // The note and its bin are gone, so the dialog cannot hand focus back
      // to the bin: after it closes, focus goes to the notes heading.
      window.setTimeout(() => document.getElementById(headingId)?.focus(), 0);
    } catch (error) {
      const outcome = writeOutcome(error);
      if (outcome.kind === "unknown") await reread({ userId });
      setDeleteProblem(outcome.words);
    }
  }

  let list = null;
  if (notesQ.isPending) {
    list = (
      <StateBlock
        variant="loading"
        shape="lines"
        count={2}
        label="Loading notes"
      />
    );
  } else if (notesQ.isError) {
    list = isRefusal(notesQ.error) ? (
      <p role="alert" className="text-ggc-body text-ggc-danger m-0">
        {getApiErrorMessage(notesQ.error)}
      </p>
    ) : (
      <StateBlock
        variant="error"
        what="the notes"
        reason={getApiErrorMessage(notesQ.error)}
        onRetry={() => void notesQ.refetch()}
      />
    );
  } else if (notesQ.data.items.length > 0) {
    list = (
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {notesQ.data.items.map((note) => (
          <li
            key={note.id}
            className="rounded-ggc-lg border-ggc-notice-line bg-ggc-notice flex flex-col gap-0.5 border py-2.5 pr-1.5 pb-1.5 pl-3"
          >
            <span className="text-ggc-body text-ggc-ink pr-1.5 [overflow-wrap:anywhere] whitespace-pre-wrap">
              {note.text}
            </span>
            <span className="flex items-center gap-1.5">
              <span className="text-ggc-caption text-ggc-ink-faint flex-auto">
                {`${note.authorLabel} · ${formatDateTimeLine(note.createdAt)}`}
              </span>
              {mayWrite ? (
                <IconButton
                  label="Delete note"
                  icon="close"
                  size={36}
                  // Not `disabled`: focus stays on the bin while another
                  // change runs, and the press is ignored (review r3, L2).
                  aria-disabled={writing || undefined}
                  className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
                  onClick={() => {
                    if (writing) return;
                    setDeleteProblem(null);
                    setDeleting(note);
                  }}
                />
              ) : null}
            </span>
          </li>
        ))}
      </ul>
    );
  } else if (!mayWrite) {
    list = (
      <p className="text-ggc-body text-ggc-ink-muted m-0">No notes yet.</p>
    );
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2.5">
      {heading}
      {list}
      {mayWrite ? (
        <NoteForm
          id={boxId}
          value={draft}
          onChange={setDraft}
          busy={writing}
          problem={problem}
          onSubmit={(event) => void save(event)}
        />
      ) : null}
      <ConfirmDialog
        open={deleting !== null}
        title="Delete this note?"
        consequence="Other admins stop seeing it in this member’s chats. This can’t be undone."
        confirmLabel="Delete note"
        tone="danger"
        busy={remove.isPending}
        error={deleteProblem}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleting(null)}
      />
    </section>
  );
}

/**
 * Link a LINE or Messenger chat to a member (board 1F): a User ID or an email,
 * the match as the member card, then Link. The lookup is BE-05's exact match
 * (#4710), so it never lists partial matches.
 *
 * The lookup route admits Support and up only, and the link route admits a
 * custom role with "Reply in customer inbox". That role pastes a User ID and
 * links it as the classic page does; the server checks the member exists
 * (review r1, M2).
 */
function LinkStep({
  threadId,
  mayLookUp,
  onToast,
}: {
  threadId: string;
  mayLookUp: boolean;
  onToast: (message: ToastMessage) => void;
}) {
  const reread = useInboxReread();
  const writing = useInboxWriting();
  const [text, setText] = useState("");
  const [member, setMember] = useState<AdminV2MemberLookupHit | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const typed = text.trim();
  const typedId = !mayLookUp && USER_ID.test(typed) ? typed : null;
  const target = mayLookUp ? (member?.userId ?? null) : typedId;
  const link = useMutation({
    mutationKey: INBOX_WRITE_KEY,
    mutationFn: async (userId: string) => {
      await linkInboxThread(threadId, { userId });
      await reread({ threadId });
    },
  });

  // Link is never `disabled`: a disabled button drops focus to the page, and
  // after a refusal focus must still be here, by the server's words. A press
  // while any change runs is ignored. The fields lock only while this link
  // runs, so a chat marked read meanwhile never pulls focus out of them
  // (review r2, L5).
  const linking = link.isPending;
  async function onLink() {
    if (!target || writing) return;
    setProblem(null);
    const label = member?.name.displayName ?? target;
    try {
      await link.mutateAsync(target);
      onToast({ title: `Linked to ${label}` });
      // The link step gives way to the member card: focus its name.
      window.setTimeout(
        () => document.getElementById(memberNameId(threadId))?.focus(),
        0,
      );
    } catch (error) {
      const outcome = writeOutcome(error);
      if (outcome.kind === "unknown") await reread({ threadId });
      setProblem(outcome.words);
    }
  }

  return (
    <section className="flex flex-col gap-2.5">
      <h3 className={`${CAPTION_STRONG} m-0`}>Link to a member</h3>
      {mayLookUp ? (
        <MemberLookupField
          label="User ID or email"
          hint="A User ID or an email. It is checked when you stop typing."
          value={text}
          onValueChange={setText}
          onMemberChange={setMember}
          disabled={linking}
        />
      ) : (
        <FormField
          label="User ID"
          mono
          value={text}
          onChange={(event) => setText(event.target.value)}
          disabled={linking}
          state={typed && !typedId ? "invalid" : "default"}
          help={typed && !typedId ? USER_ID_PROBLEM : USER_ID_HINT}
        />
      )}
      {target ? (
        <span className="flex justify-end">
          <Button
            variant="secondary"
            size="sm"
            aria-disabled={writing || undefined}
            onClick={() => void onLink()}
          >
            {linking ? "Linking…" : "Link"}
          </Button>
        </span>
      ) : null}
      {problem ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {problem}
        </p>
      ) : null}
    </section>
  );
}

/**
 * The member column on the right of an open chat (boards 1A to 1H): the
 * member card with the User ID and Copy, what the server knows about them,
 * Open member profile and the notes; for a chat with no member, the link step.
 */
export default function MemberColumn({
  view,
  name,
  mayWrite,
  mayLookUp,
  onToast,
}: Props) {
  const { thread, snapshot } = view;
  const userId = thread.gogocashUserId;

  if (isUnlinked(thread) || !userId) {
    return (
      <aside
        aria-label="Member"
        className="bg-ggc-surface box-border flex w-[270px] flex-none flex-col gap-4 overflow-y-auto px-5 py-6"
      >
        <div className="border-ggc-line flex flex-col gap-0.5 border-b pb-4">
          <span className="text-ggc-card-title text-ggc-ink font-bold">
            {name}
          </span>
          <span className="text-ggc-caption text-ggc-ink-faint">
            {`${CHANNEL_LABELS[thread.channel] ?? thread.channel} · not linked`}
          </span>
        </div>
        {mayWrite ? (
          <LinkStep
            threadId={thread.id}
            mayLookUp={mayLookUp}
            onToast={onToast}
          />
        ) : (
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            Not linked to a member yet.
          </p>
        )}
      </aside>
    );
  }

  const facts = [
    { label: "Country", value: countryWords(snapshot?.country ?? null) },
    { label: "Last conversion", value: lastConversionWords(snapshot) },
    {
      label: "Open missing orders",
      value:
        typeof snapshot?.openMissingOrders === "number"
          ? String(snapshot.openMissingOrders)
          : null,
    },
    { label: "Linked by", value: linkedHowWords(thread.linkedHow) },
  ].filter((fact): fact is { label: string; value: string } =>
    Boolean(fact.value),
  );

  return (
    <aside
      aria-label="Member"
      // The card and its notes scroll on their own in the page's fixed box
      // (review r2, M1).
      className="bg-ggc-surface box-border flex w-[270px] flex-none flex-col gap-[18px] overflow-y-auto px-5 py-6"
    >
      <div className="border-ggc-line flex flex-col items-center gap-1.5 border-b pb-[18px] text-center">
        <span
          aria-hidden="true"
          className="rounded-ggc-pill bg-ggc-subtle text-ggc-card-title text-ggc-ink flex size-14 items-center justify-center font-bold"
        >
          {initials(name)}
        </span>
        <h3
          id={memberNameId(thread.id)}
          tabIndex={-1}
          className="text-ggc-card-title text-ggc-ink m-0 font-bold [overflow-wrap:anywhere] outline-none"
        >
          {name}
        </h3>
        <IdCopy id={userId} copyLabel="Copy User ID" />
      </div>
      {facts.length > 0 ? (
        <dl className="m-0 flex flex-col gap-3.5">
          {facts.map((fact) => (
            <Fact key={fact.label} label={fact.label} value={fact.value} />
          ))}
        </dl>
      ) : null}
      <ButtonLink
        variant="text"
        trailingIcon="chevronRight"
        href={memberLinks(userId, null, false).hub}
      >
        Open member profile
      </ButtonLink>
      <div className="bg-ggc-line h-px" />
      <Notes userId={userId} mayWrite={mayWrite} onToast={onToast} />
    </aside>
  );
}
