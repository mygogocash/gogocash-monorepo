"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import {
  LAUNCH_COUNTRY_CODES,
  LAUNCH_COUNTRY_LABEL,
  type AdminGeoScope,
  type LaunchCountryCode,
} from "@/lib/rbac/geoScope";

import Button from "../ui/Button";
import DateTimeCell from "../ui/DateTimeCell";
import Dialog from "../ui/Dialog";
import ErrorLine from "../ui/ErrorLine";
import { describeError } from "../ui/errorCases";
import FormField, { type FormFieldOption } from "../ui/FormField";
import StatusPill from "../ui/StatusPill";
import type { ToastMessage } from "../ui/Toast";
import {
  approveAdminAccessRequest,
  listAdminAccessRequests,
  rejectAdminAccessRequest,
  type AdminAccessRequestItem,
  type AdminAccessRequestStatus,
} from "./adminUsersApi";

const ACCESS_REQUESTS_KEY = ["admin", "access-requests"] as const;

const ROLE_OPTIONS: readonly FormFieldOption[] = [
  { value: "viewer", label: "Viewer" },
  { value: "editor", label: "Editor" },
  { value: "admin", label: "Admin" },
  { value: "accountant", label: "Accountant" },
  { value: "super_admin", label: "Super Admin" },
];

const SCOPE_OPTIONS: readonly FormFieldOption[] = [
  { value: "hq", label: "Head office (all countries)" },
  ...LAUNCH_COUNTRY_CODES.map((code) => ({
    value: `country:${code}`,
    label: `${LAUNCH_COUNTRY_LABEL[code as LaunchCountryCode] ?? code} only`,
  })),
];

function scopeFromOption(pick: string): AdminGeoScope {
  if (pick.startsWith("country:")) {
    return { kind: "country", countryCodes: [pick.slice("country:".length)] };
  }
  return { kind: "hq" };
}

type Props = {
  usersQueryKey: readonly string[];
  onToast: (message: ToastMessage) => void;
};

export default function AccessRequestsSection({
  usersQueryKey,
  onToast,
}: Props) {
  const queryClient = useQueryClient();
  const activeFilterRef = useRef<HTMLButtonElement | null>(null);
  const dialogGenRef = useRef(0);
  const [statusFilter, setStatusFilter] =
    useState<AdminAccessRequestStatus>("pending");
  const [approveTarget, setApproveTarget] =
    useState<AdminAccessRequestItem | null>(null);
  const [approveRole, setApproveRole] = useState("viewer");
  const [approveScope, setApproveScope] = useState("hq");
  const [approveNote, setApproveNote] = useState("");
  const [approveNeedsReconcile, setApproveNeedsReconcile] = useState(false);
  const [rejectTarget, setRejectTarget] =
    useState<AdminAccessRequestItem | null>(null);
  const [rejectNote, setRejectNote] = useState("");
  const [rejectNeedsReconcile, setRejectNeedsReconcile] = useState(false);

  const listQuery = useQuery({
    queryKey: [...ACCESS_REQUESTS_KEY, statusFilter],
    queryFn: () => listAdminAccessRequests(statusFilter),
    refetchOnWindowFocus: false,
    refetchOnMount: "always",
    staleTime: 0,
  });

  function restoreSectionFocus() {
    activeFilterRef.current?.focus();
  }

  function needsReconcile(error: unknown): boolean {
    const kind = describeError(error, { op: "write" }).kind;
    return kind === "noAnswer" || kind === "conflict" || kind === "server";
  }

  function openApproveDialog(item: AdminAccessRequestItem) {
    dialogGenRef.current += 1;
    approveMutation.reset();
    setApproveNeedsReconcile(false);
    setApproveTarget(item);
    setApproveRole(item.requestedRole || "viewer");
    setApproveScope("hq");
    setApproveNote("");
  }

  function closeApproveDialog() {
    dialogGenRef.current += 1;
    setApproveNeedsReconcile(false);
    setApproveTarget(null);
  }

  function openRejectDialog(item: AdminAccessRequestItem) {
    dialogGenRef.current += 1;
    rejectMutation.reset();
    setRejectNeedsReconcile(false);
    setRejectTarget(item);
    setRejectNote("");
  }

  function closeRejectDialog() {
    dialogGenRef.current += 1;
    setRejectNeedsReconcile(false);
    setRejectTarget(null);
  }

  async function reconcileDecision(kind: "approve" | "reject") {
    const gen = dialogGenRef.current;
    const targetId = kind === "approve" ? approveTarget?.id : rejectTarget?.id;
    const res = await listQuery.refetch();
    if (res.isError || gen !== dialogGenRef.current) return;
    const stillPending = (res.data?.items ?? []).some(
      (item) => item.id === targetId && item.status === "pending",
    );
    if (!stillPending) {
      if (kind === "approve") {
        await queryClient.invalidateQueries({ queryKey: usersQueryKey });
        if (gen !== dialogGenRef.current) return;
        approveMutation.reset();
        closeApproveDialog();
      } else {
        rejectMutation.reset();
        closeRejectDialog();
      }
      restoreSectionFocus();
      return;
    }
    if (kind === "approve") {
      approveMutation.reset();
      setApproveNeedsReconcile(false);
    } else {
      rejectMutation.reset();
      setRejectNeedsReconcile(false);
    }
  }

  const approveMutation = useMutation({
    mutationFn: async () => {
      if (!approveTarget) throw new Error("No access request selected");
      return approveAdminAccessRequest(approveTarget.id, {
        role: approveRole,
        scope: scopeFromOption(approveScope),
        note: approveNote.trim() || undefined,
      });
    },
    onError: (error) => {
      if (needsReconcile(error)) {
        setApproveNeedsReconcile(true);
      }
    },
    onSuccess: async () => {
      const targetEmail = approveTarget?.email ?? "Admin";
      setApproveTarget(null);
      setApproveNote("");
      setApproveNeedsReconcile(false);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ACCESS_REQUESTS_KEY }),
        queryClient.invalidateQueries({ queryKey: usersQueryKey }),
      ]);
      restoreSectionFocus();
      onToast({
        title: `Approved ${targetEmail}`,
        text: "Added to the admin whitelist. They can now sign in with Google or Passkey.",
      });
    },
  });

  const rejectMutation = useMutation({
    mutationFn: async () => {
      if (!rejectTarget) throw new Error("No access request selected");
      return rejectAdminAccessRequest(rejectTarget.id, {
        note: rejectNote.trim() || undefined,
      });
    },
    onError: (error) => {
      if (needsReconcile(error)) {
        setRejectNeedsReconcile(true);
      }
    },
    onSuccess: async () => {
      const targetEmail = rejectTarget?.email ?? "Request";
      setRejectTarget(null);
      setRejectNote("");
      setRejectNeedsReconcile(false);
      await queryClient.invalidateQueries({ queryKey: ACCESS_REQUESTS_KEY });
      restoreSectionFocus();
      onToast({
        title: `Rejected ${targetEmail}`,
        text: "Request marked as rejected.",
      });
    },
  });

  const items = listQuery.data?.items ?? [];

  return (
    <section
      aria-label="Google access requests"
      className="rounded-ggc-xl border-ggc-line bg-ggc-surface flex flex-col gap-3 border p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-ggc-body text-ggc-ink m-0 font-bold">
            Google access requests
          </h2>
          <p className="text-ggc-caption text-ggc-ink-muted m-0">
            Review Google accounts asking to join the admin whitelist.
          </p>
        </div>
        <div className="flex gap-1.5">
          {(["pending", "approved", "rejected"] as const).map((status) => (
            <Button
              key={status}
              ref={statusFilter === status ? activeFilterRef : undefined}
              type="button"
              size="sm"
              variant={statusFilter === status ? "primary" : "secondary"}
              onClick={() => setStatusFilter(status)}
            >
              {status.charAt(0).toUpperCase() + status.slice(1)}
            </Button>
          ))}
        </div>
      </div>

      <ErrorLine
        error={listQuery.isError ? listQuery.error : null}
        op="read"
        about="Could not load Google access requests."
        onRetry={() => void listQuery.refetch()}
      />

      {items.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
          {items.map((item) => (
            <li
              key={item.id}
              className="rounded-ggc-lg border-ggc-line bg-ggc-surface-subtle flex flex-col justify-between gap-3 border p-3.5 sm:flex-row sm:items-center"
            >
              <div className="flex min-w-0 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-ggc-body text-ggc-ink font-semibold">
                    {item.displayName ? `${item.displayName} · ` : ""}
                    {item.email}
                  </span>
                  <StatusPill
                    label={
                      item.status === "pending"
                        ? `Asks: ${item.requestedRole}`
                        : item.status === "approved"
                          ? `Granted: ${item.grantedRole ?? item.requestedRole}`
                          : "Rejected"
                    }
                    tone={
                      item.status === "approved"
                        ? "positive"
                        : item.status === "rejected"
                          ? "danger"
                          : "neutral"
                    }
                    sub={<DateTimeCell value={item.createdAt} variant="line" />}
                  />
                </div>
                <p className="text-ggc-body text-ggc-ink m-0">{item.purpose}</p>
                {item.reviewNote ? (
                  <p className="text-ggc-caption text-ggc-ink-muted m-0">
                    Note: {item.reviewNote}
                  </p>
                ) : null}
              </div>

              {item.status === "pending" ? (
                <div className="flex shrink-0 gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    onClick={() => openApproveDialog(item)}
                  >
                    Approve
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => openRejectDialog(item)}
                  >
                    Reject
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-ggc-caption text-ggc-ink-muted m-0">
          No {statusFilter} requests.
        </p>
      )}

      {approveTarget ? (
        <Dialog
          title={`Approve ${approveTarget.email}`}
          subtitle="Assign their role and country scope to add them to the admin whitelist."
          busy={approveMutation.isPending}
          closeFocus={() => activeFilterRef.current}
          returnFocus={() => activeFilterRef.current}
          onClose={() => {
            if (!approveMutation.isPending) closeApproveDialog();
          }}
          footer={
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={approveMutation.isPending}
                onClick={closeApproveDialog}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={approveMutation.isPending || approveNeedsReconcile}
                onClick={() => approveMutation.mutate()}
              >
                {approveMutation.isPending ? "Approving…" : "Grant access"}
              </Button>
            </div>
          }
        >
          <div className="flex flex-col gap-3">
            <ErrorLine
              error={approveMutation.isError ? approveMutation.error : null}
              op="write"
              about="Approval could not be saved."
              onCheck={() => void reconcileDecision("approve")}
              onReload={() => void reconcileDecision("approve")}
            />
            <FormField
              as="select"
              id="approve-access-role"
              label="Role"
              value={approveRole}
              onChange={(e) => setApproveRole(e.target.value)}
              options={ROLE_OPTIONS}
            />
            <FormField
              as="select"
              id="approve-access-scope"
              label="Countries"
              value={approveScope}
              onChange={(e) => setApproveScope(e.target.value)}
              options={SCOPE_OPTIONS}
            />
            <FormField
              id="approve-access-note"
              label="Note"
              optional
              value={approveNote}
              onChange={(e) => setApproveNote(e.target.value)}
              maxLength={500}
            />
          </div>
        </Dialog>
      ) : null}

      {rejectTarget ? (
        <Dialog
          title={`Reject ${rejectTarget.email}`}
          subtitle="They will see your note if they check their request status."
          busy={rejectMutation.isPending}
          closeFocus={() => activeFilterRef.current}
          returnFocus={() => activeFilterRef.current}
          onClose={() => {
            if (!rejectMutation.isPending) closeRejectDialog();
          }}
          footer={
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={rejectMutation.isPending}
                onClick={closeRejectDialog}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="danger"
                disabled={rejectMutation.isPending || rejectNeedsReconcile}
                onClick={() => rejectMutation.mutate()}
              >
                {rejectMutation.isPending ? "Rejecting…" : "Reject request"}
              </Button>
            </div>
          }
        >
          <div className="flex flex-col gap-3">
            <ErrorLine
              error={rejectMutation.isError ? rejectMutation.error : null}
              op="write"
              about="Rejection could not be saved."
              onCheck={() => void reconcileDecision("reject")}
              onReload={() => void reconcileDecision("reject")}
            />
            <FormField
              as="textarea"
              id="reject-access-note"
              label="Reason"
              optional
              rows={3}
              value={rejectNote}
              onChange={(e) => setRejectNote(e.target.value)}
              maxLength={500}
            />
          </div>
        </Dialog>
      ) : null}
    </section>
  );
}
