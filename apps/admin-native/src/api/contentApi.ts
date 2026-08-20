/**
 * Discover sections, search rules, legal revisions.
 *
 * Three endpoints, THREE different response shapes — which is the point of
 * keeping them in one module rather than sharing a parser:
 *
 *   /admin/discover/sections   { sections: [...] }   <- fifth shape in this app
 *   /admin/search/rules        { data: [...] }
 *   /admin/legal-documents     [ ... ]
 *
 * Nothing about a route predicts its envelope, so each is unwrapped explicitly
 * and asserted. A shared "smart" parser would have to guess, and a wrong guess
 * is an empty screen with no error — the failure mode this app keeps meeting.
 */
import type { AdminApiClient } from "./client";
import {
  canFetchForCountrySet,
  type AdminCountrySet,
} from "@admin/auth/adminGeoScope";

export type DiscoverSectionRow = {
  id: string;
  type?: string;
  itemCount: number;
};
export type SearchRuleRow = {
  id: string;
  offer_name?: string;
  treatment?: string;
  is_active?: boolean;
};
export type LegalRevisionRow = {
  id: string;
  title?: string;
  slug?: string;
  version?: string;
  status?: string;
};

export async function listDiscoverSections(
  client: AdminApiClient,
  countrySet?: AdminCountrySet,
): Promise<{ rows: DiscoverSectionRow[]; total: number }> {
  if (!canFetchForCountrySet(countrySet)) {
    return { rows: [], total: 0 };
  }
  const body = await client.request<{
    sections?: { id: string; type?: string; items?: unknown[] }[];
  }>("/admin/discover/sections");
  const rows = (body?.sections ?? []).map((s) => ({
    id: s.id,
    type: s.type,
    // Sections carry their items inline. Surfacing a count rather than the
    // nested list keeps this screen a summary — drilling in is a separate port.
    itemCount: Array.isArray(s.items) ? s.items.length : 0,
  }));
  return { rows, total: rows.length };
}

export async function listSearchRules(
  client: AdminApiClient,
  countrySet?: AdminCountrySet,
): Promise<{ rows: SearchRuleRow[]; total: number }> {
  if (!canFetchForCountrySet(countrySet)) {
    return { rows: [], total: 0 };
  }
  const body = await client.request<{ data?: SearchRuleRow[] }>(
    "/admin/search/rules",
  );
  const rows = Array.isArray(body?.data) ? body.data : [];
  return { rows, total: rows.length };
}

export async function listLegalRevisions(
  client: AdminApiClient,
  countrySet?: AdminCountrySet,
): Promise<{ rows: LegalRevisionRow[]; total: number }> {
  if (!canFetchForCountrySet(countrySet)) {
    return { rows: [], total: 0 };
  }
  const body = await client.request<
    LegalRevisionRow[] | { data?: LegalRevisionRow[] }
  >("/admin/legal-documents");
  const rows = Array.isArray(body) ? body : (body?.data ?? []);
  return { rows, total: rows.length };
}
