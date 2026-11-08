"use client";

import type { AdminV2MemberLookupHit } from "@gogocash/contracts";
import {
  useIsFetching,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import {
  apiClient,
  type ProductAccessGrantRow,
  type ProductAccessProduct,
} from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DataTable, { type DataTableColumn } from "../ui/DataTable";
import DateTimeCell from "../ui/DateTimeCell";
import IdCopy from "../ui/IdCopy";
import MemberLookupField from "../ui/MemberLookupField";
import StateBlock from "../ui/StateBlock";
import type { ToastMessage } from "../ui/Toast";
import {
  PRODUCT_ACCESS_KEY,
  PRODUCT_NAME,
  formatCount,
  grantLabel,
  grantsKey,
  listCutNote,
} from "./productAccessModel";
import { useGateSeat, type QuestionGate } from "./questionGate";

type Props = {
  product: ProductAccessProduct;
  /** The server's count of members on the list. */
  listCount: number;
  canEdit: boolean;
  /** The page's one-question-at-a-time gate. */
  gate: QuestionGate;
  onDone: (message: ToastMessage) => void;
};

const FROZEN_NOTE = "A frozen wallet does not stop product access.";

/**
 * True when focus is still in `box` or was lost (on the page body, or on a
 * row that has gone), and not when the admin has moved it somewhere else.
 */
function focusStaysIn(box: HTMLElement | null): boolean {
  const focused = document.activeElement;
  return (
    !focused ||
    focused === document.body ||
    !focused.isConnected ||
    Boolean(box?.contains(focused))
  );
}

/**
 * "Members on the list" (board 1A): the count, the Add box (one member by
 * email, phone or member ID; 1D draws the red line when none matches), and
 * the list with Added and Remove (1C asks first). Super Admin only for Add
 * and Remove, as the API.
 */
export default function ProductAccessList({
  product,
  listCount,
  canEdit,
  gate,
  onDone,
}: Props) {
  const queryClient = useQueryClient();
  const name = PRODUCT_NAME[product];
  const seat = useGateSeat(gate, name);
  const [text, setText] = useState("");
  const [member, setMember] = useState<AdminV2MemberLookupHit | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ProductAccessGrantRow | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const boxRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const addBoxRef = useRef<HTMLDivElement>(null);

  const listQuery = useQuery({
    queryKey: grantsKey(product),
    queryFn: () => apiClient.getProductAccessGrants(product),
    retry: false,
    // Another admin may have changed the list since the last visit.
    refetchOnMount: "always",
  });
  // The heading counts from this visit's page read, so rows kept from an
  // earlier visit are not drawn, or checked against, until this read lands.
  const listLanded = listQuery.isFetchedAfterMount;
  const grants = (listLanded ? listQuery.data?.grants : undefined) ?? [];
  // The count comes from the page's read and the rows from this one. After a
  // write they land apart, so the note waits until no read is running.
  const reading = useIsFetching({ queryKey: PRODUCT_ACCESS_KEY }) > 0;
  const cutNote =
    listLanded && listQuery.isSuccess && !reading
      ? listCutNote(grants.length, listCount)
      : null;
  const alreadyListed =
    member !== null &&
    grants.some(
      (grant) => grant.user_id.toLowerCase() === member.userId.toLowerCase(),
    );

  // After an Add or a Remove: the page's read (for the count) and this list.
  // The other product's list, whose reads are access-log rows, and the reach
  // did not change.
  async function readAgain() {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: PRODUCT_ACCESS_KEY,
        exact: true,
      }),
      queryClient.invalidateQueries({
        queryKey: grantsKey(product),
        exact: true,
      }),
    ]);
  }

  const addMutation = useMutation({
    mutationFn: (hit: AdminV2MemberLookupHit) =>
      apiClient.addProductAccessGrant(product, hit.userId),
    onSuccess: async (_reply, hit) => {
      setText("");
      setMember(null);
      setAddError(null);
      onDone({
        title: `Added to ${name}`,
        text: hit.name.displayName ?? hit.userId,
      });
      await readAgain();
    },
    onError: (error) => {
      setAddError(getApiErrorMessage(error, "The member could not be added."));
    },
  });

  const removeMutation = useMutation({
    mutationFn: (grant: ProductAccessGrantRow) =>
      apiClient.removeProductAccessGrant(product, grant.user_id),
    onSuccess: async (_reply, grant) => {
      setRemoving(null);
      setRemoveError(null);
      seat.release();
      onDone({
        title: `Removed from ${name}`,
        text: grantLabel(grant) ?? grant.user_id,
      });
      await readAgain();
    },
    onError: (error) => {
      setRemoveError(
        getApiErrorMessage(error, "The member could not be removed."),
      );
    },
  });

  // A write is done once the list has been read again. Then focus moves to a
  // part that stays: the removed row's button is gone, and the Add button is
  // off until the next member is found. This runs after the dialog's own
  // close, which hands focus back to the row it was opened from. Focus that
  // the admin has since moved elsewhere, such as the other product's Add
  // box, stays where it is.
  const addedAt = addMutation.isSuccess ? addMutation.submittedAt : 0;
  useEffect(() => {
    if (addedAt && focusStaysIn(boxRef.current)) {
      addBoxRef.current?.querySelector("input")?.focus();
    }
  }, [addedAt]);
  const removedAt = removeMutation.isSuccess ? removeMutation.submittedAt : 0;
  useEffect(() => {
    if (removedAt && focusStaysIn(boxRef.current)) {
      headingRef.current?.focus();
    }
  }, [removedAt]);

  const columns: DataTableColumn<ProductAccessGrantRow>[] = [
    {
      key: "member",
      header: "Member",
      width: "minmax(0, 1fr)",
      cell: (grant) => {
        const label = grantLabel(grant);
        return (
          <>
            {label ? (
              <span className="text-ggc-body text-ggc-ink font-medium [overflow-wrap:anywhere]">
                {label}
              </span>
            ) : null}
            <IdCopy
              id={grant.user_id}
              copyLabel={`Copy user ID of ${label ?? grant.user_id}`}
            />
          </>
        );
      },
    },
    {
      key: "added",
      header: "Added",
      width: "120px",
      cell: (grant) => <DateTimeCell value={grant.granted_at} />,
    },
  ];
  if (canEdit) {
    columns.push({
      key: "remove",
      header: "Action",
      hideHeader: true,
      width: "96px",
      align: "end",
      cell: (grant) => (
        <Button
          variant="secondary"
          size="sm"
          aria-label={`Remove ${grantLabel(grant) ?? grant.user_id} from ${name}`}
          disabled={removeMutation.isPending}
          onClick={() => {
            // One question at a time on the page (review r4 L1); the status
            // line above the list says which one comes first (review r5 L3).
            if (!seat.claim()) return;
            setRemoveError(null);
            setRemoving(grant);
          }}
        >
          Remove
        </Button>
      ),
    });
  }

  let list;
  if (listQuery.isPending || !listLanded) {
    list = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={3}
        label={`Loading the ${name} list`}
      />
    );
  } else if (listQuery.isError) {
    list = (
      <StateBlock
        variant="error"
        what={`the ${name} list`}
        reason={getApiErrorMessage(listQuery.error)}
        onRetry={() => void listQuery.refetch()}
      />
    );
  } else if (grants.length === 0) {
    list = (
      <StateBlock
        variant="empty"
        title="Nobody is on the list yet"
        text={`An empty list means nobody can use ${name}.`}
      />
    );
  } else {
    list = (
      <DataTable
        title={`${name} list`}
        columns={columns}
        rows={grants}
        rowKey={(grant) => grant.user_id}
        minWidth={canEdit ? 520 : 420}
        stacked={{
          title: (grant) => `Member ${grantLabel(grant) ?? grant.user_id}`,
          // Two accounts can share an email or a phone; the ID is their own.
          tieBreak: (grant) => `ID ${grant.user_id}`,
          // Under the list's h3 ("Members on the list").
          headingLevel: 4,
          facts: ["member", "added"],
          // The column is only there for an admin who may edit the list.
          action: canEdit ? "remove" : undefined,
        }}
      />
    );
  }

  const removingLabel = removing ? grantLabel(removing) : null;

  return (
    <div ref={boxRef} className="flex flex-col gap-3">
      <h3
        ref={headingRef}
        tabIndex={-1}
        className="text-ggc-body text-ggc-ink m-0 font-bold"
      >
        Members on the list{" "}
        <span className="text-ggc-ink-muted font-normal tabular-nums">
          {formatCount(listCount)}
        </span>
      </h3>

      {canEdit ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-start gap-2">
            <div ref={addBoxRef} className="min-w-[220px] flex-auto">
              <MemberLookupField
                label="Add a member"
                value={text}
                onValueChange={(next) => {
                  setText(next);
                  setAddError(null);
                }}
                onMemberChange={setMember}
                frozenNote={FROZEN_NOTE}
                disabled={addMutation.isPending}
              />
            </div>
            <Button
              variant="secondary"
              className="mt-6.5"
              aria-label={`Add to ${name}`}
              disabled={
                member === null ||
                !listLanded ||
                alreadyListed ||
                addMutation.isPending
              }
              onClick={() => {
                if (member && !alreadyListed) addMutation.mutate(member);
              }}
            >
              Add
            </Button>
          </div>
          {alreadyListed ? (
            <p className="text-ggc-caption text-ggc-ink-muted m-0">
              {`Already on the ${name} list.`}
            </p>
          ) : null}
          {addError ? (
            <p role="alert" className="text-ggc-body text-ggc-danger m-0">
              {addError}
            </p>
          ) : null}
        </div>
      ) : null}

      {cutNote ? (
        <p className="text-ggc-caption text-ggc-ink-muted m-0">{cutNote}</p>
      ) : null}

      {/* Always in the page, so a screen reader hears the words arrive; out
          of the flow while it has none. */}
      {canEdit ? (
        <p
          role="status"
          className={
            seat.waiting ? "text-ggc-caption text-ggc-ink-muted m-0" : "sr-only"
          }
        >
          {seat.waiting}
        </p>
      ) : null}

      {list}

      <ConfirmDialog
        open={removing !== null}
        title={`Remove ${
          removingLabel ?? `member ${removing?.user_id ?? ""}`
        } from ${name}?`}
        consequence={`They can no longer use ${name} from their next app open.`}
        confirmLabel="Remove"
        tone="danger"
        busy={removeMutation.isPending}
        error={removeError}
        onConfirm={() => {
          if (removing && canEdit) removeMutation.mutate(removing);
        }}
        onCancel={() => {
          setRemoving(null);
          setRemoveError(null);
          seat.release();
        }}
      />
    </div>
  );
}
