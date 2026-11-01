/**
 * Legal redesign helpers (tab 73, #4265). Status words, country column, D4
 * publisher labels, and list-row derivation from the legal library response.
 */
import type {
  AdminV2LegalDocumentDefinition,
  AdminV2LegalDocumentsResponse,
  AdminV2LegalRevision,
  AdminV2LegalRevisionStatus,
} from "@gogocash/contracts";
import { countryLabel } from "@gogocash/contracts";

import { personRoleLabel } from "../ui/statusTones";

/** Board 1A status words (not the raw API status). */
export type LegalListStatus = "Live" | "Starts later" | "Draft" | "Cancelled";

export type LegalListRow = {
  slug: string;
  title: string;
  href: string;
  where: string;
  version: string;
  effectiveAt: string;
  status: LegalListStatus;
  apiStatus: AdminV2LegalRevisionStatus;
  country: string;
  market: string | null;
  revisionId: string;
  documentRevision: number;
  archived: boolean;
};

const STATUS_PRIORITY: Record<AdminV2LegalRevisionStatus, number> = {
  draft: 4,
  scheduled: 3,
  published: 2,
  cancelled: 1,
};

/** Map API publication status to the board's list words. */
export function listStatusWord(
  status: AdminV2LegalRevisionStatus,
): LegalListStatus {
  switch (status) {
    case "published":
      return "Live";
    case "scheduled":
      return "Starts later";
    case "draft":
      return "Draft";
    case "cancelled":
      return "Cancelled";
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

/** Public path members open for this document type / slug. */
export function documentHref(
  type: AdminV2LegalRevision["type"],
  slug: string,
): string {
  if (type === "terms_of_service") return "/terms-of-service";
  if (type === "privacy_notice") return "/privacy-notice";
  return `/legal/${slug}`;
}

/** Where members see it: profile menu, footer, or neither. */
export function whereMembersSeeIt(
  navigation: AdminV2LegalRevision["navigation"],
): string {
  const places: string[] = [];
  if (navigation.profile) places.push("Profile menu");
  if (navigation.footer) places.push("Footer");
  return places.length > 0 ? places.join(" · ") : "Not shown";
}

/**
 * Country column: base documents (market null) read "All countries"; a
 * country-own version shows the country name (decision 1 / #4694).
 */
export function documentCountryLabel(market: string | null): string {
  if (!market) return "All countries";
  return countryLabel(market) || market;
}

/**
 * D4 publisher line from `updatedBy` (often an email). Role defaults to Admin
 * when the API only sends a name or email.
 */
export function publisherLabel(updatedBy: string): string {
  const raw = updatedBy.trim();
  if (!raw) return personRoleLabel("admin", "unknown");
  if (raw.includes(" · ")) return raw;
  const name = raw.includes("@") ? (raw.split("@")[0] ?? raw) : raw;
  return personRoleLabel("admin", name);
}

/** Pick the revision each slug should show on the list (draft > scheduled > live). */
export function preferredRevision(
  revisions: readonly AdminV2LegalRevision[],
  slug: string,
): AdminV2LegalRevision | null {
  let best: AdminV2LegalRevision | null = null;
  for (const revision of revisions) {
    if (revision.slug !== slug) continue;
    if (
      !best ||
      STATUS_PRIORITY[revision.status] > STATUS_PRIORITY[best.status] ||
      (STATUS_PRIORITY[revision.status] === STATUS_PRIORITY[best.status] &&
        revision.revision > best.revision)
    ) {
      best = revision;
    }
  }
  return best;
}

/** Build 1A rows from the library response, skipping fully archived docs. */
export function buildListRows(
  library: AdminV2LegalDocumentsResponse,
): LegalListRow[] {
  return library.documents
    .map((document) => {
      const revision = preferredRevision(library.revisions, document.slug);
      if (!revision) return null;
      return rowFrom(document, revision);
    })
    .filter((row): row is LegalListRow => row !== null);
}

function rowFrom(
  document: AdminV2LegalDocumentDefinition,
  revision: AdminV2LegalRevision,
): LegalListRow {
  return {
    slug: document.slug,
    title: revision.title,
    href: documentHref(revision.type, document.slug),
    where: whereMembersSeeIt(revision.navigation),
    version: revision.version,
    effectiveAt: revision.effectiveAt,
    status: listStatusWord(revision.status),
    apiStatus: revision.status,
    country: documentCountryLabel(document.market),
    market: document.market,
    revisionId: revision.id,
    documentRevision: document.revision,
    archived: Boolean(document.archivedAt),
  };
}

/** Revisions for one slug, newest first (by revision number, then updatedAt). */
export function revisionsForSlug(
  revisions: readonly AdminV2LegalRevision[],
  slug: string,
): AdminV2LegalRevision[] {
  return revisions
    .filter((revision) => revision.slug === slug)
    .slice()
    .sort((a, b) => {
      if (b.revision !== a.revision) return b.revision - a.revision;
      return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    });
}

export function findDocument(
  library: AdminV2LegalDocumentsResponse,
  slug: string,
): AdminV2LegalDocumentDefinition | null {
  return library.documents.find((document) => document.slug === slug) ?? null;
}

export function findRevision(
  library: AdminV2LegalDocumentsResponse,
  id: string,
): AdminV2LegalRevision | null {
  return library.revisions.find((revision) => revision.id === id) ?? null;
}

/** Reason field max length the server already requires (cancel / archive). */
export const LEGAL_REASON_MAX = 500;
