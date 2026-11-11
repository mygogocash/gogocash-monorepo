"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import type {
  AdminV2SavedRejectionNote,
  AdminV2UnmappedRejectionNote,
  AdminV2UnmappedRejectionNotesResponse,
  ConversionRejectionReasonType,
} from "@gogocash/contracts";

import { usePermissions } from "@/hooks/usePermissions";
import {
  getSavedRejectionNotes,
  getUnmappedRejectionNotes,
  mapRejectionNoteType,
} from "@/lib/api/adminV2ConversionsPartnersApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";

import PageHeader from "../PageHeader";
import ConfirmDialog from "../ui/ConfirmDialog";
import DataTable from "../ui/DataTable";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import { useAddressView } from "../ui/useAddressView";
import {
  notesTabCorrection,
  savedNotesHref,
  waitingNotesHref,
} from "./rejectionNotesAddress";
import SavedNotes, { savedNoteColumns } from "./SavedNotes";
import WaitingNotes from "./WaitingNotes";
import {
  REJECTION_NOTES_LIMIT,
  changedMessage,
  isRouteNotLive,
  parseRejectionNotesTab,
  quotedNote,
  savedMessage,
  type RejectionNotesTab,
} from "./rejectionNotesModel";
import PageContainer from "../ui/PageContainer";

const WAITING_KEY = ["conversion", "rejection-notes", "v2", "waiting"] as const;
const SAVED_KEY = ["conversion", "rejection-notes", "v2", "saved"] as const;

const SUBTITLE =
  "Head office sorts a partner's rejection note into one of 6 reason types, so members see a clear reason in the app.";

const RULE =
  "A saved type applies to every rejected order with the same note from now on. It never changes a status, an amount or a payout, and every save is in Platform activity.";

const VIEWER_RULE =
  "Choosing a reason type needs the Admin role or a role with conversion management.";

type MapInput = {
  /** 1A Save or 1D Change. */
  mode: "save" | "change";
  /** The row's note key: the API keys a type by it. */
  note: string;
  type: ConversionRejectionReasonType;
  /** The note as the page shows it, for the Could not save pop-up. */
  noteText: string;
  /** Rejected orders with the note, for the 1B message. */
  sightings: number;
};

type Failure = { input: MapInput; reason: string | null };

/**
 * Page 19 · Conversions › Rejection notes (#4204). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=rejection-notes on `/conversion/rejection-notes`.
 *
 * Boards: 1A notes waiting for a type; 1B saved (the message names the type,
 * says it applies from now on and that the orders already seen keep Other,
 * and the row leaves); 1C could not save (pop-up,
 * nothing changed, Try again); 1D Saved notes with Change; 1E nothing
 * waiting; 1F loading; 1G could not load.
 *
 * Head office only, as the API. The lists are `viewer`; Save and Change
 * mirror the API's approver + conversion:manage floor, and the API stays the
 * enforcement. A saved type never changes a status, an amount or a payout.
 */
export default function RejectionNotesPage() {
  const address = useAddressView();
  const tab = parseRejectionNotesTab(address.params.get("tab"));
  const { replace } = address;
  useEffect(() => {
    const patch = notesTabCorrection(address.params);
    if (Object.keys(patch).length > 0) replace(patch);
  }, [address.params, replace]);
  const { apiRole, can, isHq } = usePermissions();
  const canMap =
    isHq &&
    meetsApiRoleFloor(apiRole, "approver", () => can("conversion:manage"));
  const queryClient = useQueryClient();

  // The last save's message, on the tab it was made from.
  const [done, setDone] = useState<{
    tab: RejectionNotesTab;
    text: string;
  } | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);

  // A Save leaves with its row, and the Could not save pop-up hands focus
  // back to that gone button, so either way focus would fall to the page
  // body. Move it to the message instead, which also reads it out.
  const doneRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);

  const waitingQ = useQuery({
    queryKey: WAITING_KEY,
    queryFn: () => getUnmappedRejectionNotes({ limit: REJECTION_NOTES_LIMIT }),
    enabled: isHq && tab === "waiting",
    retry: false,
  });
  const savedQ = useQuery({
    queryKey: SAVED_KEY,
    queryFn: () => getSavedRejectionNotes({ limit: REJECTION_NOTES_LIMIT }),
    enabled: isHq && tab === "saved",
    retry: false,
  });

  const save = useMutation({
    mutationFn: (input: MapInput) =>
      mapRejectionNoteType({ note: input.note, type: input.type }),
    onMutate: () => setDone(null),
    onSuccess: async (answer, input) => {
      setFailure(null);
      setDone(
        input.mode === "save"
          ? {
              tab: "waiting",
              text: savedMessage({
                type: answer.type,
                // Set when another admin saved this note first.
                previous_type: answer.previous_type,
                sightings: input.sightings,
              }),
            }
          : { tab: "saved", text: changedMessage(answer) },
      );
      // 1B: the row leaves the list at once; the refetch confirms it.
      queryClient.setQueryData<AdminV2UnmappedRejectionNotesResponse>(
        WAITING_KEY,
        (prev) =>
          prev
            ? {
                items: prev.items.filter(
                  (row) =>
                    row.note_key !== input.note &&
                    row.note_key !== answer.note_key,
                ),
              }
            : prev,
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: WAITING_KEY }),
        queryClient.invalidateQueries({ queryKey: SAVED_KEY }),
      ]);
    },
    onError: (error, input) => {
      setFailure({
        input,
        reason: getApiErrorMessage(error, "The server did not answer."),
      });
    },
  });

  const savingKey = save.isPending ? (save.variables?.note ?? null) : null;

  function saveWaiting(
    row: AdminV2UnmappedRejectionNote,
    type: ConversionRejectionReasonType,
  ) {
    save.mutate({
      mode: "save",
      note: row.note_key,
      type,
      noteText: row.sample_note,
      sightings: row.sightings,
    });
  }

  function changeSaved(
    row: AdminV2SavedRejectionNote,
    type: ConversionRejectionReasonType,
  ) {
    save.mutate({
      mode: "change",
      note: row.note_key,
      type,
      noteText: row.sample_note?.trim() || row.note_key,
      sightings: row.sightings,
    });
  }

  const header = (
    <PageHeader
      title="Rejection notes"
      icon="doc"
      subtitle={SUBTITLE}
      tabs={
        isHq
          ? [
              {
                label: "Waiting",
                href: waitingNotesHref(address.params.get("partner") ?? ""),
                current: tab === "waiting",
              },
              {
                label: "Saved notes",
                href: savedNotesHref(),
                current: tab === "saved",
              },
            ]
          : undefined
      }
      tabsLabel="Rejection notes views"
    />
  );

  if (!isHq) {
    return (
      <PageContainer width="wide">
        {header}
        <Notice tone="rule">
          Rejection notes are for head-office admins only.
        </Notice>
      </PageContainer>
    );
  }

  let body;
  if (tab === "waiting") {
    if (waitingQ.isPending) {
      body = (
        <>
          <StateBlock
            variant="loading"
            shape="frames"
            count={2}
            label="Loading the totals"
          />
          <StateBlock
            variant="loading"
            shape="rows"
            count={5}
            label="Loading rejection notes"
          />
        </>
      );
    } else if (waitingQ.isError) {
      body = (
        <StateBlock
          variant="error"
          what="rejection notes"
          reason={getApiErrorMessage(
            waitingQ.error,
            "The server did not answer.",
          )}
          onRetry={() => void waitingQ.refetch()}
        />
      );
    } else {
      body = (
        <WaitingNotes
          rows={waitingQ.data.items}
          canMap={canMap}
          savingKey={savingKey}
          onSave={saveWaiting}
        />
      );
    }
  } else if (savedQ.isPending) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={4}
        label="Loading saved notes"
      />
    );
  } else if (savedQ.isError && isRouteNotLive(savedQ.error)) {
    body = (
      <StateBlock variant="waiting">
        <DataTable
          title="Saved notes"
          columns={savedNoteColumns({
            canMap,
            savingKey: null,
            choices: {},
            onChoose: () => undefined,
            onChange: () => undefined,
          })}
          rows={[]}
          rowKey={(row) => row.note_key}
          minWidth={canMap ? 960 : 720}
        />
      </StateBlock>
    );
  } else if (savedQ.isError) {
    body = (
      <StateBlock
        variant="error"
        what="saved notes"
        reason={getApiErrorMessage(savedQ.error, "The server did not answer.")}
        onRetry={() => void savedQ.refetch()}
      />
    );
  } else if (savedQ.data.items.length === 0) {
    body = (
      <StateBlock
        variant="empty"
        title="No saved notes yet"
        text="A note shows here once someone saves a reason type for it."
      />
    );
  } else {
    body = (
      <SavedNotes
        rows={savedQ.data.items}
        canMap={canMap}
        savingKey={savingKey}
        onChange={changeSaved}
      />
    );
  }

  return (
    <PageContainer width="wide">
      {header}
      <Notice tone="rule">{canMap ? RULE : `${RULE} ${VIEWER_RULE}`}</Notice>
      {done && done.tab === tab ? (
        <Notice ref={doneRef} tabIndex={-1} tone="confirmation">
          {done.text}
        </Notice>
      ) : null}
      {body}
      <ConfirmDialog
        open={failure !== null}
        title="Could not save"
        consequence={
          failure
            ? `Nothing changed. ${quotedNote(failure.input.noteText)} ${
                failure.input.mode === "save"
                  ? "is still waiting for a reason type."
                  : "keeps the type it had."
              }`
            : ""
        }
        confirmLabel="Try again"
        busy={save.isPending}
        error={failure?.reason ?? null}
        onConfirm={() => {
          if (!failure || save.isPending) return;
          setFailure({ input: failure.input, reason: null });
          save.mutate(failure.input);
        }}
        onCancel={() => {
          if (save.isPending) return;
          setFailure(null);
        }}
      />
    </PageContainer>
  );
}
