import type {
  PartnerActionSummary,
  PartnerAppSummary,
  PartnerCredentialMetadata,
} from "@/lib/api/partnersApi";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import type { StatusName, StatusTone } from "../ui/statusTones";

/** API `sandbox` keys are "test keys" on the boards. */
export type PartnerKeyEnv = PartnerCredentialMetadata["env"];

export function authModeLabel(mode: string): string {
  if (mode === "hmac") return "Signed requests";
  const trimmed = mode.trim();
  if (!trimmed) return EMPTY_VALUE;
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

export function identityPrimaryLabel(
  primary: PartnerAppSummary["identity"]["primary"],
): string {
  switch (primary) {
    case "wallet_address":
      return "Wallet address";
    case "partner_user_id":
      return "Partner user id";
    case "phone_hash":
      return "Phone hash";
    default: {
      const _exhaustive: never = primary;
      return _exhaustive;
    }
  }
}

export function partnerStatusWords(
  status: PartnerAppSummary["status"],
):
  | { status: StatusName; tone?: never; label?: never }
  | { label: string; tone: StatusTone; status?: never } {
  switch (status) {
    case "draft":
      return { status: "Draft" };
    case "live":
      return { status: "Live" };
    case "sandbox":
      return { label: "Sandbox", tone: "warning" };
    case "suspended":
      return { label: "Suspended", tone: "danger" };
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

export function keyEnvWord(env: PartnerKeyEnv): "test" | "live" {
  return env === "sandbox" ? "test" : "live";
}

export function keyEnvTitle(env: PartnerKeyEnv): string {
  return env === "sandbox" ? "Test keys" : "Live keys";
}

export function makeKeyLabel(env: PartnerKeyEnv): string {
  return env === "sandbox" ? "Make a test key" : "Make a live key";
}

export function newKeyTitle(displayName: string, env: PartnerKeyEnv): string {
  return env === "sandbox"
    ? `New test key for ${displayName}`
    : `New live key for ${displayName}`;
}

export function newKeyDescription(
  env: PartnerKeyEnv,
  createdAt: string,
): string {
  const when = formatDateTimeLine(createdAt);
  const kind = env === "sandbox" ? "Test key" : "Live key";
  return when === EMPTY_VALUE ? kind : `${kind} · made ${when}`;
}

export function revokeKeyTitle(env: PartnerKeyEnv): string {
  return env === "sandbox" ? "Revoke this test key?" : "Revoke this live key?";
}

export function revokeKeyConsequence(): string {
  return "Anything still using it will stop working. Make a new key first if you need to replace it.";
}

/**
 * Mask a credential id for the key list. The API never returns the secret
 * again; the id is what operators recognise. Keep a short head and the last
 * four characters so two keys stay distinguishable.
 */
export function maskCredentialId(credentialId: string): string {
  const id = credentialId.trim();
  if (id.length <= 10) return id;
  return `${id.slice(0, 6)}••••${id.slice(-4)}`;
}

export function madeLine(createdAt: string): string {
  const when = formatDateTimeLine(createdAt);
  return when === EMPTY_VALUE ? EMPTY_VALUE : `Made ${when}`;
}

export function lastUsedLine(lastUsedAt: string | null): string {
  if (!lastUsedAt) return "Never used";
  const when = formatDateTimeLine(lastUsedAt);
  return when === EMPTY_VALUE ? EMPTY_VALUE : `Last used ${when}`;
}

export function verificationLabel(
  mode: PartnerActionSummary["verification_mode"],
): string {
  switch (mode) {
    case "first_party":
      return "We check";
    case "partner_attested":
      return "Partner attested";
    case "chain_receipt":
      return "Chain receipt";
    default: {
      const _exhaustive: never = mode;
      return _exhaustive;
    }
  }
}

export function valueKindLabel(
  kind: PartnerActionSummary["value_kind"],
): string {
  switch (kind) {
    case "count":
      return "Count";
    case "amount_minor":
      return "Amount";
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

export function rankLabel(rankBearing: boolean): string {
  return rankBearing ? "Yes" : "No";
}

export function capLabel(cap: number | null): string {
  return cap == null ? EMPTY_VALUE : String(cap);
}

export function actionsSummary(count: number): string {
  return count === 1 ? "1 action" : `${count} actions`;
}

export function settingsVersionLabel(revision: number): string {
  return `Settings version ${revision}`;
}

export function activeCredentialsForEnv(
  credentials: readonly PartnerCredentialMetadata[],
  env: PartnerKeyEnv,
): PartnerCredentialMetadata[] {
  return credentials.filter(
    (credential) =>
      credential.env === env && credential.status === "active",
  );
}
