import client from "@/lib/axios/client";

/**
 * Client wrapper around the partner admin API (#1060 Phase 3).
 *
 * Types mirror the shapes returned by `PartnerRegistryService.toSummary` and
 * `PartnerCredentialService.toMetadata` on the API. Kept as flat structural
 * types here rather than imported from a shared contracts package because
 * the admin UI is intentionally decoupled from `apps/api`'s Nest types —
 * a schema tightening on the API side is expected to break `.tsc` here and
 * force a matching update, which is exactly the review signal we want.
 */

export type PartnerActionSummary = {
  action_key: string;
  verification_mode: "first_party" | "partner_attested" | "chain_receipt";
  rank_bearing: boolean;
  value_kind: "count" | "amount_minor";
  settlement_hold_hours: number;
  per_user_cap: number | null;
  enabled: boolean;
};

export type PartnerAppSummary = {
  partner_key: string;
  display_name: string;
  status: "draft" | "sandbox" | "live" | "suspended";
  identity: { primary: "wallet_address" | "partner_user_id" | "phone_hash" };
  auth_mode: string;
  actions: PartnerActionSummary[];
  deeplink_key: string;
  daily_point_cap: number | null;
  config_revision: number;
  chain_config: {
    chain_id: number;
    confirmations: number;
    token_allowlist: string[];
  } | null;
  ingest_limits: {
    max_batch: number;
    max_body_bytes: number;
    replay_window_hours: number;
  };
  created_at?: string;
  updated_at?: string;
};

export type PartnerCredentialMetadata = {
  partner_key: string;
  credential_id: string;
  env: "sandbox" | "live";
  status: "active" | "revoked";
  created_at: string;
  last_used_at: string | null;
};

export type IssuedPartnerCredential = PartnerCredentialMetadata & {
  plaintext_secret: string;
};

export async function listPartners(): Promise<PartnerAppSummary[]> {
  const { data } = await client.get<PartnerAppSummary[]>("/admin/partners");
  return data;
}

export async function getPartner(key: string): Promise<PartnerAppSummary> {
  const { data } = await client.get<PartnerAppSummary>(
    `/admin/partners/${encodeURIComponent(key)}`,
  );
  return data;
}

export async function seedMiniPay(): Promise<{
  partner: PartnerAppSummary;
  created: boolean;
}> {
  const { data } = await client.post<{
    partner: PartnerAppSummary;
    created: boolean;
  }>("/admin/partners/seed/minipay");
  return data;
}

export async function updatePartner(
  key: string,
  patch: Partial<
    Pick<
      PartnerAppSummary,
      | "display_name"
      | "status"
      | "identity"
      | "auth_mode"
      | "actions"
      | "chain_config"
      | "ingest_limits"
      | "daily_point_cap"
      | "deeplink_key"
    >
  >,
): Promise<PartnerAppSummary> {
  const { data } = await client.patch<PartnerAppSummary>(
    `/admin/partners/${encodeURIComponent(key)}`,
    patch,
  );
  return data;
}

export async function listPartnerCredentials(
  key: string,
  env?: "sandbox" | "live",
): Promise<PartnerCredentialMetadata[]> {
  const { data } = await client.get<PartnerCredentialMetadata[]>(
    `/admin/partners/${encodeURIComponent(key)}/credentials`,
    { params: env ? { env } : undefined },
  );
  return data;
}

export async function issuePartnerCredential(
  key: string,
  env: "sandbox" | "live",
): Promise<IssuedPartnerCredential> {
  const { data } = await client.post<IssuedPartnerCredential>(
    `/admin/partners/${encodeURIComponent(key)}/credentials`,
    { env },
  );
  return data;
}

export async function revokePartnerCredential(
  key: string,
  credentialId: string,
): Promise<PartnerCredentialMetadata> {
  const { data } = await client.post<PartnerCredentialMetadata>(
    `/admin/partners/${encodeURIComponent(
      key,
    )}/credentials/${encodeURIComponent(credentialId)}/revoke`,
  );
  return data;
}
