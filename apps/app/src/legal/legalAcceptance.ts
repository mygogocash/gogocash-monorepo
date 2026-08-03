import { normalizePathname } from "@mobile/auth/routeGuard";
import type { MobileApiRequestOptions } from "@mobile/api/client";
import type { MobileSessionIdentity } from "@mobile/auth/session";
import {
  canonicalizeLegalTimestamp,
  type RuntimeLegalDocument,
} from "./runtimeLegalDocuments";

type TermsRevision = {
  contentSha256: string;
  effectiveAt: string;
  version: string;
};

export type TermsAcceptanceStatus = {
  accepted: {
    version: string;
    contentSha256: string | null;
    acceptedAt: string | null;
  } | null;
  current: TermsRevision | null;
  grandfathered: boolean;
  required: boolean;
};

export type LegalAcceptanceApi = {
  get<T = unknown>(
    path: string,
    requestOptions?: MobileApiRequestOptions,
  ): Promise<T>;
  post<T = unknown>(
    path: string,
    body: unknown,
    headers?: Record<string, string>,
    requestOptions?: MobileApiRequestOptions,
  ): Promise<T>;
};

const VERSION_RE = /^\d+\.\d+(?:\.\d+)?$/;
const SHA256_RE = /^[a-f0-9]{64}$/;

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function revision(value: unknown): TermsRevision | null {
  if (value === null) return null;
  const source = object(value);
  if (!source) throw new Error("Terms revision is invalid.");
  const { version, contentSha256, effectiveAt } = source;
  if (
    typeof version !== "string" ||
    !VERSION_RE.test(version) ||
    typeof contentSha256 !== "string" ||
    !SHA256_RE.test(contentSha256) ||
    typeof effectiveAt !== "string"
  ) {
    throw new Error("Terms revision is invalid.");
  }
  try {
    return {
      version,
      contentSha256,
      effectiveAt: canonicalizeLegalTimestamp(effectiveAt),
    };
  } catch {
    throw new Error("Terms revision is invalid.");
  }
}

export function parseTermsAcceptanceStatus(
  value: unknown,
): TermsAcceptanceStatus {
  const source = object(value);
  if (
    !source ||
    typeof source.required !== "boolean" ||
    typeof source.grandfathered !== "boolean"
  ) {
    throw new Error("Terms acceptance status is invalid.");
  }
  const current = revision(source.current);
  if (source.required && !current)
    throw new Error("Required terms revision is missing.");
  let accepted: TermsAcceptanceStatus["accepted"] = null;
  if (source.accepted !== null) {
    const acceptedSource = object(source.accepted);
    if (!acceptedSource) throw new Error("Accepted terms revision is invalid.");
    const version = acceptedSource.version;
    const contentSha256 = acceptedSource.contentSha256;
    const acceptedAt = acceptedSource.acceptedAt;
    const completeEvidence =
      typeof contentSha256 === "string" &&
      SHA256_RE.test(contentSha256) &&
      typeof acceptedAt === "string" &&
      !Number.isNaN(Date.parse(acceptedAt));
    const grandfatheredEvidence =
      source.grandfathered === true &&
      source.required === false &&
      contentSha256 === null &&
      acceptedAt === null;
    if (
      typeof version !== "string" ||
      !VERSION_RE.test(version) ||
      (!completeEvidence && !grandfatheredEvidence)
    ) {
      throw new Error("Accepted terms revision is invalid.");
    }
    accepted = {
      version,
      contentSha256: contentSha256 as string | null,
      acceptedAt: acceptedAt as string | null,
    };
  }
  return {
    accepted,
    current,
    grandfathered: source.grandfathered,
    required: source.required,
  };
}

export async function fetchTermsAcceptanceStatus(
  api: LegalAcceptanceApi,
  expectedSessionIdentity?: MobileSessionIdentity,
): Promise<TermsAcceptanceStatus> {
  return parseTermsAcceptanceStatus(
    await api.get(
      "/legal-documents/terms/acceptance-status",
      expectedSessionIdentity ? { expectedSessionIdentity } : undefined,
    ),
  );
}

export async function acceptCurrentTerms(
  api: LegalAcceptanceApi,
  input: { contentSha256: string; version: string },
  expectedSessionIdentity?: MobileSessionIdentity,
): Promise<TermsAcceptanceStatus> {
  assertTermsDecisionInput(input);
  return parseTermsAcceptanceStatus(
    await api.post(
      "/legal-documents/terms/acceptances",
      input,
      undefined,
      expectedSessionIdentity ? { expectedSessionIdentity } : undefined,
    ),
  );
}

export async function recordCurrentTermsDecline(
  api: LegalAcceptanceApi,
  input: { contentSha256: string; version: string },
  expectedSessionIdentity?: MobileSessionIdentity,
): Promise<{ recorded: true }> {
  assertTermsDecisionInput(input);
  const response = object(
    await api.post(
      "/legal-documents/terms/declines",
      input,
      undefined,
      expectedSessionIdentity ? { expectedSessionIdentity } : undefined,
    ),
  );
  if (response?.recorded !== true) {
    throw new Error("Terms decline receipt is invalid.");
  }
  return { recorded: true };
}

function assertTermsDecisionInput(input: {
  contentSha256: string;
  version: string;
}): void {
  if (!VERSION_RE.test(input.version) || !SHA256_RE.test(input.contentSha256)) {
    throw new Error("Terms decision payload is invalid.");
  }
}

export function isLegalReacceptanceAllowedPath(pathname: string): boolean {
  const path = normalizePathname(pathname);
  const exactAllowedPaths = new Set([
    "/account-deletion",
    "/legal",
    "/missing-orders",
    "/privacy-center",
    "/privacy-notice",
    "/profile",
    "/term-of-use",
    "/terms-of-service",
    "/wallet",
    "/withdraw",
  ]);
  return (
    exactAllowedPaths.has(path) ||
    path.startsWith("/legal/") ||
    path.startsWith("/profile/") ||
    path.startsWith("/withdraw/")
  );
}

export function canAcceptTermsRevision(
  status: TermsAcceptanceStatus,
  document: RuntimeLegalDocument | null,
): boolean {
  const current = status.current;
  return Boolean(
    status.required &&
    current &&
    document?.slug === "terms-of-service" &&
    document.version === current.version &&
    document.contentSha256 === current.contentSha256 &&
    document.effectiveAt === current.effectiveAt,
  );
}
