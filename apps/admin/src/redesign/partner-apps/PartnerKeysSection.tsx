"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import {
  issuePartnerCredential,
  listPartnerCredentials,
  revokePartnerCredential,
  type IssuedPartnerCredential,
  type PartnerCredentialMetadata,
} from "@/lib/api/partnersApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import KeyShownOnce from "../ui/KeyShownOnce";
import { KitPresence } from "../ui/MotionRoot";
import StateBlock from "../ui/StateBlock";
import {
  activeCredentialsForEnv,
  keyEnvTitle,
  keyEnvWord,
  lastUsedLine,
  madeLine,
  makeKeyLabel,
  maskCredentialId,
  newKeyDescription,
  newKeyTitle,
  revokeKeyConsequence,
  revokeKeyTitle,
  type PartnerKeyEnv,
} from "./partnerModel";

type Props = {
  partnerKey: string;
  displayName: string;
  /** When false, hide issue/revoke (viewer / no partner:credentials). */
  canManageKeys: boolean;
};

/**
 * Test and live key lists for a partner: masked ids, make, revoke with a
 * ConfirmDialog, and KeyShownOnce for a freshly issued secret. Secrets never
 * leave this component except into KeyShownOnce, and onDone clears them.
 */
export default function PartnerKeysSection({
  partnerKey,
  displayName,
  canManageKeys,
}: Props) {
  const queryClient = useQueryClient();
  const credentialsQuery = useQuery({
    queryKey: ["partners", "credentials", partnerKey],
    queryFn: () => listPartnerCredentials(partnerKey),
  });

  const [issued, setIssued] = useState<IssuedPartnerCredential | null>(null);
  const [issuingEnv, setIssuingEnv] = useState<PartnerKeyEnv | null>(null);
  const [issueError, setIssueError] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] =
    useState<PartnerCredentialMetadata | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  const issueMutation = useMutation({
    mutationFn: (env: PartnerKeyEnv) => issuePartnerCredential(partnerKey, env),
    onSuccess: (credential) => {
      setIssued(credential);
      setIssuingEnv(null);
      setIssueError(null);
      void queryClient.invalidateQueries({
        queryKey: ["partners", "credentials", partnerKey],
      });
    },
    onError: (error) => {
      setIssuingEnv(null);
      setIssueError(getApiErrorMessage(error, "The key could not be made."));
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (credentialId: string) =>
      revokePartnerCredential(partnerKey, credentialId),
    onSuccess: () => {
      setRevokeTarget(null);
      setRevokeError(null);
      void queryClient.invalidateQueries({
        queryKey: ["partners", "credentials", partnerKey],
      });
    },
    onError: (error) => {
      setRevokeError(
        getApiErrorMessage(error, "The key could not be revoked."),
      );
    },
  });

  function requestIssue(env: PartnerKeyEnv) {
    if (!canManageKeys || issuingEnv || issued) return;
    setIssueError(null);
    setIssuingEnv(env);
    issueMutation.mutate(env);
  }

  let body;
  if (credentialsQuery.isPending) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={2}
        label="Loading keys"
      />
    );
  } else if (credentialsQuery.isError) {
    body = (
      <StateBlock
        variant="error"
        what="keys"
        reason={getApiErrorMessage(
          credentialsQuery.error,
          "the server did not answer.",
        )}
        onRetry={() => void credentialsQuery.refetch()}
      />
    );
  } else {
    const credentials = credentialsQuery.data ?? [];
    body = (
      <div className="flex flex-col gap-5">
        {issueError ? (
          <p role="alert" className="text-ggc-body text-ggc-danger m-0">
            {issueError}
          </p>
        ) : null}
        <KeyEnvBlock
          env="sandbox"
          credentials={activeCredentialsForEnv(credentials, "sandbox")}
          canManageKeys={canManageKeys}
          issuing={issuingEnv === "sandbox"}
          issueBlocked={Boolean(issuingEnv || issued)}
          onMake={() => requestIssue("sandbox")}
          onRevoke={setRevokeTarget}
        />
        <KeyEnvBlock
          env="live"
          credentials={activeCredentialsForEnv(credentials, "live")}
          canManageKeys={canManageKeys}
          issuing={issuingEnv === "live"}
          issueBlocked={Boolean(issuingEnv || issued)}
          onMake={() => requestIssue("live")}
          onRevoke={setRevokeTarget}
        />
      </div>
    );
  }

  return (
    <section aria-label="Keys" className="flex flex-col gap-3">
      {body}
      {/* Leaves with the kit's motion inside the frame (#5709 M2). */}
      <KitPresence>
        {issued ? (
          <KeyShownOnce
            key={issued.credential_id}
            title={newKeyTitle(displayName, issued.env)}
            description={newKeyDescription(issued.env, issued.created_at)}
            secret={issued.plaintext_secret}
            onDone={() => setIssued(null)}
          />
        ) : null}
      </KitPresence>
      <ConfirmDialog
        open={revokeTarget != null}
        title={
          revokeTarget
            ? revokeKeyTitle(revokeTarget.env)
            : revokeKeyTitle("sandbox")
        }
        consequence={revokeKeyConsequence()}
        confirmLabel="Revoke key"
        tone="danger"
        busy={revokeMutation.isPending}
        error={revokeError}
        onCancel={() => {
          if (revokeMutation.isPending) return;
          setRevokeTarget(null);
          setRevokeError(null);
        }}
        onConfirm={() => {
          if (!revokeTarget) return;
          revokeMutation.mutate(revokeTarget.credential_id);
        }}
      />
    </section>
  );
}

function KeyEnvBlock({
  env,
  credentials,
  canManageKeys,
  issuing,
  issueBlocked,
  onMake,
  onRevoke,
}: {
  env: PartnerKeyEnv;
  credentials: PartnerCredentialMetadata[];
  canManageKeys: boolean;
  issuing: boolean;
  issueBlocked: boolean;
  onMake: () => void;
  onRevoke: (credential: PartnerCredentialMetadata) => void;
}) {
  const word = keyEnvWord(env);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-ggc-card-title text-ggc-ink m-0 font-bold">
          {keyEnvTitle(env)}
        </h3>
        {canManageKeys ? (
          <Button
            variant="secondary"
            size="sm"
            // Keep focusable while the issue call is in flight so KeyShownOnce
            // can return focus; a second press is ignored via issueBlocked.
            aria-disabled={issueBlocked || undefined}
            onClick={() => {
              if (issueBlocked) return;
              onMake();
            }}
          >
            {issuing ? `Making ${word} key…` : makeKeyLabel(env)}
          </Button>
        ) : null}
      </div>
      {credentials.length === 0 ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          No {word} keys yet.
        </p>
      ) : (
        <ul className="border-ggc-line rounded-ggc-xl m-0 flex list-none flex-col overflow-hidden border p-0">
          {credentials.map((credential, index) => (
            <li
              key={credential.credential_id}
              className={`flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4 ${
                index > 0 ? "border-ggc-line border-t" : ""
              }`}
            >
              <div className="min-w-0">
                <code className="font-ggc-mono text-ggc-id-body text-ggc-ink">
                  {maskCredentialId(credential.credential_id)}
                </code>
                <p className="text-ggc-caption text-ggc-ink-muted m-0 mt-0.5">
                  {madeLine(credential.created_at)}
                  {" · "}
                  {lastUsedLine(credential.last_used_at)}
                </p>
              </div>
              {canManageKeys ? (
                <Button
                  variant="textDanger"
                  size="sm"
                  onClick={() => onRevoke(credential)}
                >
                  Revoke
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Re-export the permission helper so pages share one gate. */
export function useCanManagePartnerKeys(): boolean {
  const { can } = usePermissions();
  return can("partner:credentials");
}
