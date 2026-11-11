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

import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DataTable, { type DataTableColumn } from "../ui/DataTable";
import DateTimeCell from "../ui/DateTimeCell";
import ErrorLine from "../ui/ErrorLine";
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
const LIST_HREF = "/product-access";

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
  const [removing, setRemoving] = useState<ProductAccessGrantRow | null>(null);

  const boxRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const addBoxRef = useRef<HTMLDivElement>(null);
  const pendingAdd = useRef<AdminV2MemberLookupHit | null>(null);
  const pendingRemove = useRef<ProductAccessGrantRow | null>(null);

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

  function reloadList() {
    void listQuery.refetch();
  }

  const addMutation = useMutation({
    mutationFn: (hit: AdminV2MemberLookupHit) =>
      apiClient.addProductAccessGrant(product, hit.userId),
    onSuccess: async (_reply, hit) => {
      setText("");
      setMember(null);
      pendingAdd.current = null;
      onDone({
        title: `Added to ${name}`,
        text: hit.name.displayName ?? hit.userId,
      });
      await readAgain();
    },
  });

  function retryAdd() {
    const hit = pendingAdd.current;
    if (!hit || addMutation.isPending) return;
    addMutation.mutate(hit);
  }

  const removeMutation = useMutation({
    mutationFn: (grant: ProductAccessGrantRow) =>
      apiClient.removeProductAccessGrant(product, grant.user_id),
    onSuccess: async (_reply, grant) => {
      setRemoving(null);
      pendingRemove.current = null;
      seat.release();
      onDone({
        title: `Removed from ${name}`,
        text: grantLabel(grant) ?? grant.user_id,
      });
      await readAgain();
    },
  });

  function retryRemove() {
    const grant = pendingRemove.current;
    if (!grant || removeMutation.isPending) return;
    removeMutation.mutate(grant);
  }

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
            removeMutation.reset();
            pendingRemove.current = null;
            setRemoving(grant);
          }}
        >
          Remove
        </Button>
      ),
    });
  }

  const listLoading =
    !listQuery.isError && (listQuery.isPending || !listLanded);
  const listReady = listLanded && listQuery.isSuccess;
  let rows;
  if (listLoading) {
    rows = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={3}
        label={`Loading the ${name} list`}
      />
    );
  } else if (listReady && grants.length === 0) {
    rows = (
      <StateBlock
        variant="empty"
        title="Nobody is on the list yet"
        text={`An empty list means nobody can use ${name}.`}
      />
    );
  } else if (listReady) {
    rows = (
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
  } else {
    rows = null;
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
                  if (addMutation.isError) addMutation.reset();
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
                if (!member || alreadyListed) return;
                pendingAdd.current = member;
                addMutation.mutate(member);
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
          <ErrorLine
            error={addMutation.error}
            op="write"
            about="Could not add this member."
            onRetry={retryAdd}
            onReload={reloadList}
            onCheck={reloadList}
            listHref={LIST_HREF}
          />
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

      {rows}
      <ErrorLine
        error={listQuery.isError ? listQuery.error : null}
        op="read"
        about={`Could not load the ${name} list.`}
        onRetry={reloadList}
        onReload={reloadList}
        listHref={LIST_HREF}
      />

      <ConfirmDialog
        open={removing !== null}
        title={`Remove ${
          removingLabel ?? `member ${removing?.user_id ?? ""}`
        } from ${name}?`}
        consequence={`They can no longer use ${name} from their next app open.`}
        confirmLabel="Remove"
        tone="danger"
        busy={removeMutation.isPending}
        failure={
          <ErrorLine
            error={removeMutation.error}
            op="write"
            about="Could not remove this member."
            onRetry={retryRemove}
            onReload={reloadList}
            onCheck={reloadList}
            listHref={LIST_HREF}
          />
        }
        onConfirm={() => {
          if (!removing || !canEdit || removeMutation.isPending) return;
          pendingRemove.current = removing;
          removeMutation.mutate(removing);
        }}
        onCancel={() => {
          setRemoving(null);
          pendingRemove.current = null;
          removeMutation.reset();
          seat.release();
        }}
      />
    </div>
  );
}
