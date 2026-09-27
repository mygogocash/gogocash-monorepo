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

/**
 * Non-PII description of an acceptance-status payload, attached to every parse
 * failure. Production web ships without sourcemaps, so a residual parse defect
 * would otherwise surface as a minified frame naming nothing. Booleans only —
 * no raw version, hash, or timestamp ever leaves the device here.
 */
export type TermsAcceptanceShape = {
  accepted_present: boolean;
  accepted_version_valid: boolean;
  accepted_sha_present: boolean;
  accepted_sha_valid: boolean;
  accepted_at_present: boolean;
  accepted_at_valid: boolean;
  current_present: boolean;
  current_version_valid: boolean;
  grandfathered: boolean | null;
  required: boolean | null;
};

export class TermsAcceptanceParseError extends Error {
  readonly shape: TermsAcceptanceShape;

  constructor(message: string, shape: TermsAcceptanceShape) {
    super(message);
    this.name = "TermsAcceptanceParseError";
    this.shape = shape;
  }
}

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isVersion(value: unknown): boolean {
  return typeof value === "string" && VERSION_RE.test(value);
}

function isSha256(value: unknown): boolean {
  return typeof value === "string" && SHA256_RE.test(value);
}

function isTimestamp(value: unknown): boolean {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

function describeTermsAcceptanceShape(value: unknown): TermsAcceptanceShape {
  const source = object(value);
  const accepted = object(source?.accepted);
  const current = object(source?.current);
  return {
    accepted_present: accepted !== null,
    accepted_version_valid: isVersion(accepted?.version),
    accepted_sha_present:
      accepted !== null &&
      accepted.contentSha256 !== null &&
      accepted.contentSha256 !== undefined,
    accepted_sha_valid: isSha256(accepted?.contentSha256),
    accepted_at_present:
      accepted !== null &&
      accepted.acceptedAt !== null &&
      accepted.acceptedAt !== undefined,
    accepted_at_valid: isTimestamp(accepted?.acceptedAt),
    current_present: current !== null,
    current_version_valid: isVersion(current?.version),
    grandfathered:
      typeof source?.grandfathered === "boolean" ? source.grandfathered : null,
    required: typeof source?.required === "boolean" ? source.required : null,
  };
}

/**
 * Flattened diagnostic properties for `captureHandledException`. Returns an
 * empty object for anything that is not a parse failure so call sites can
 * spread it unconditionally.
 */
export function termsAcceptanceParseContext(
  error: unknown,
): Partial<TermsAcceptanceShape> {
  return error instanceof TermsAcceptanceParseError ? { ...error.shape } : {};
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
  try {
    return readTermsAcceptanceStatus(value);
  } catch (error) {
    // #1373 / #1390 — every parse failure carries the payload's shape so a
    // residual defect names its cause even in a minified web bundle.
    throw new TermsAcceptanceParseError(
      error instanceof Error ? error.message : String(error),
      describeTermsAcceptanceShape(value),
    );
  }
}

function readTermsAcceptanceStatus(value: unknown): TermsAcceptanceStatus {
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
    // #1373 — `accepted` is a HISTORICAL record frozen at whenever the user
    // last accepted; `grandfathered` is a LIVE verdict about today's revision.
    // Validating one against the other was a category error: the API emits
    // `accepted` whenever `terms_version_accepted` is set, with a null hash and
    // null timestamp for any acceptance predating hash capture, while it only
    // reports `grandfathered: true` for the exact `2.2 -> 2.2` case. A legacy
    // 2.1 acceptance therefore satisfied neither branch and threw. Validate
    // each field's own shape instead — nullable hash, nullable timestamp.
    const shaOk =
      contentSha256 === null ||
      (typeof contentSha256 === "string" && SHA256_RE.test(contentSha256));
    const acceptedAtOk =
      acceptedAt === null ||
      (typeof acceptedAt === "string" && !Number.isNaN(Date.parse(acceptedAt)));
    if (
      typeof version !== "string" ||
      !VERSION_RE.test(version) ||
      !shaOk ||
      !acceptedAtOk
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
    // The re-acceptance gate keys off `required` alone, and `required` is
    // computed server-side and passed straight through here. Loosening the
    // `accepted` shape cannot let a user past the gate.
    grandfathered: source.grandfathered,
    required: source.required,
  };
}

export async function fetchTermsAcceptanceStatus(
  api: LegalAcceptanceApi,
  expectedSessionIdentity?: MobileSessionIdentity,
  signal?: AbortSignal,
): Promise<TermsAcceptanceStatus> {
  const requestOptions: MobileApiRequestOptions | undefined =
    expectedSessionIdentity || signal
      ? {
          ...(expectedSessionIdentity ? { expectedSessionIdentity } : {}),
          ...(signal ? { signal } : {}),
        }
      : undefined;
  return parseTermsAcceptanceStatus(
    await api.get("/legal-documents/terms/acceptance-status", requestOptions),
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
