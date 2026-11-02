"use client";

import type { AdminV2MemberLookupHit } from "@gogocash/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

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
  grantLabel,
} from "./productAccessModel";

type Props = {
  product: ProductAccessProduct;
  /** The server's count of members on the list. */
  listCount: number;
  canEdit: boolean;
  onDone: (message: ToastMessage) => void;
};

const FROZEN_NOTE = "A frozen wallet does not stop product access.";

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
  onDone,
}: Props) {
  const queryClient = useQueryClient();
  const name = PRODUCT_NAME[product];
  const [text, setText] = useState("");
  const [member, setMember] = useState<AdminV2MemberLookupHit | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ProductAccessGrantRow | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const listQuery = useQuery({
    queryKey: [...PRODUCT_ACCESS_KEY, "grants", product],
    queryFn: () => apiClient.getProductAccessGrants(product),
    retry: false,
  });
  const grants = listQuery.data?.grants ?? [];
  const alreadyListed =
    member !== null &&
    grants.some(
      (grant) => grant.user_id.toLowerCase() === member.userId.toLowerCase(),
    );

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
      await queryClient.invalidateQueries({ queryKey: PRODUCT_ACCESS_KEY });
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
      onDone({
        title: `Removed from ${name}`,
        text: grantLabel(grant) ?? grant.user_id,
      });
      await queryClient.invalidateQueries({ queryKey: PRODUCT_ACCESS_KEY });
    },
    onError: (error) => {
      setRemoveError(
        getApiErrorMessage(error, "The member could not be removed."),
      );
    },
  });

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
  if (listQuery.isPending) {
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
      />
    );
  }

  const removingLabel = removing ? grantLabel(removing) : null;

  return (
    <div className="flex flex-col gap-3">
      <h3 className="text-ggc-body text-ggc-ink m-0 font-bold">
        Members on the list{" "}
        <span className="text-ggc-ink-muted font-normal tabular-nums">
          {listCount}
        </span>
      </h3>

      {canEdit ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-start gap-2">
            <div className="min-w-[220px] flex-auto">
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
                member === null || alreadyListed || addMutation.isPending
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

      {list}

      <ConfirmDialog
        open={removing !== null}
        title={`Remove ${removingLabel ?? "this member"} from ${name}?`}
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
        }}
      />
    </div>
  );
}
