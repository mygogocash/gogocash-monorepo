import {
  resolveMobileSessionAccountScope,
  type MobileSessionIdentity,
} from "@mobile/auth/session";

/**
 * Map GET /user/balance/me/mycashback onto profile "linked account" rows (#957).
 *
 * The money path already settles against `User.mycashback_linked_ids`; this
 * endpoint is the customer-readable projection of those ids. Never invent a
 * row from the caller's own phone/email — only docs returned under the link.
 */

export type LinkedMyCashbackAccountRow = {
  id: string;
  masked: string;
};

export function resolveLinkedMyCashbackAccountsQueryKey(
  apiUrl: string,
  requestIdentity: MobileSessionIdentity | null,
) {
  const sessionScope = resolveMobileSessionAccountScope(requestIdentity) ?? "anon";
  return ["linkedMyCashbackAccounts", apiUrl, sessionScope] as const;
}

export function maskMyCashbackContact(input: {
  phoneNumber?: string | null;
  email?: string | null;
}): string {
  const phone = typeof input.phoneNumber === "string" ? input.phoneNumber.trim() : "";
  if (phone) {
    const digits = phone.replace(/\D/g, "");
    const last4 = digits.slice(-4);
    return last4.length > 0 ? `***${last4}` : "***";
  }

  const email = typeof input.email === "string" ? input.email.trim() : "";
  const at = email.indexOf("@");
  if (at > 0) {
    const local = email.slice(0, at);
    const domain = email.slice(at + 1);
    const visible = local.slice(0, 1);
    return `${visible}***@${domain}`;
  }

  return "***";
}

function readAccountId(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) {
    return value.trim();
  }
  if (
    typeof value === "object" &&
    value !== null &&
    "toString" in value &&
    typeof value.toString === "function"
  ) {
    const asString = String(value.toString());
    if (asString && asString !== "[object Object]") {
      return asString;
    }
  }
  return null;
}

/**
 * Fail-closed normalizer for GET /user/balance/me/mycashback.
 * Unlinked subjects return `{ userMyCashback: null }` — that is [].
 */
export function normalizeLinkedMyCashbackAccounts(
  payload: unknown,
): LinkedMyCashbackAccountRow[] {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return [];
  }

  const list = (payload as { userMyCashback?: unknown }).userMyCashback;
  if (!Array.isArray(list)) {
    return [];
  }

  const rows: LinkedMyCashbackAccountRow[] = [];
  for (const item of list) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      continue;
    }
    const record = item as Record<string, unknown>;
    const id = readAccountId(record._id) ?? readAccountId(record.id);
    if (!id) {
      continue;
    }
    rows.push({
      id,
      masked: maskMyCashbackContact({
        phoneNumber:
          typeof record.phoneNumber === "string" ? record.phoneNumber : null,
        email: typeof record.email === "string" ? record.email : null,
      }),
    });
  }
  return rows;
}
